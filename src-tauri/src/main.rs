// Fleet Pilot's desktop shell. The engine is Node (src/main/server.ts), started here as a sidecar
// with --desktop. The window loads the page from the engine's own server on this computer and
// talks to it as phones do (src/renderer/src/lib/web-api.ts), with a key only this window gets.
// The shell adds what needs the system: the window itself, notifications, showing a file in its
// folder, the token key in the system's keyring, and one running copy at a time.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{
    AppHandle, Manager, RunEvent, Theme, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

/// Window colours (base-300 in the daisyUI themes), shown before the page paints.
const DARK_BG: Color = Color(0x0c, 0x0d, 0x0f, 0xff);
const LIGHT_BG: Color = Color(0xea, 0xed, 0xf0, 0xff);

/// The engine process. Closing its stdin stops it cleanly: it keeps what is running, to resume on
/// the next start.
#[derive(Default)]
struct Engine {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    /// Set once Fleet Pilot quits: the engine ending is expected then.
    quitting: AtomicBool,
}

impl Engine {
    /// Asks the engine to stop and waits for it, then for at most 10 seconds more.
    fn stop(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        drop(self.stdin.lock().unwrap().take());
        let Some(mut child) = self.child.lock().unwrap().take() else {
            return;
        };
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn main() {
    let app = tauri::Builder::default()
        // First: a second launch only brings this one's window forward, and never starts an engine.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Engine::default())
        .setup(|app| {
            // Off the main thread: it waits for the engine, and may show a dialog.
            let app = app.handle().clone();
            thread::spawn(move || start(app));
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing the window quits Fleet Pilot, once the engine has stopped.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
                let app = window.app_handle().clone();
                thread::spawn(move || {
                    app.state::<Engine>().stop();
                    app.exit(0);
                });
            }
            WindowEvent::ThemeChanged(theme) => {
                let _ = window.set_background_color(Some(background(*theme)));
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Fleet Pilot could not start");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Engine>().stop();
        }
    });
}

/// Starts the engine, opens the window once it is listening, and carries out what it asks for.
fn start(app: AppHandle) {
    let key = random_hex();
    let exe = std::env::current_exe().expect("Fleet Pilot's own path");
    let node = exe.with_file_name(if cfg!(windows) {
        "fleet-pilot-node.exe"
    } else {
        "fleet-pilot-node"
    });
    // Without Windows' `\\?\` prefix, which Node can't start a script from.
    let server = dunce::simplified(&app.path().resource_dir().expect("Fleet Pilot's resources"))
        .join("app")
        .join("main")
        .join("server.js");
    let mut command = Command::new(node);
    command
        .arg(server)
        .arg("--desktop")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match command.spawn() {
        Ok(c) => c,
        Err(e) => {
            return fail(
                &app,
                "Fleet Pilot could not start",
                &format!("Its engine could not be started: {e}"),
            )
        }
    };
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    // The keys go on stdin, never in the environment, which every agent the engine starts inherits.
    let handover = json!({ "key": key, "tokenKey": token_key(), "legacyKey": electron_key() });
    if let Err(e) = writeln!(stdin, "{handover}") {
        let _ = child.kill();
        return fail(
            &app,
            "Fleet Pilot could not start",
            &format!("Its engine did not answer: {e}"),
        );
    }
    let engine = app.state::<Engine>();
    *engine.child.lock().unwrap() = Some(child);
    *engine.stdin.lock().unwrap() = Some(stdin);

    // The engine's last words, for the dialog when it ends unexpectedly.
    let errors = thread::spawn(move || {
        let mut last = VecDeque::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            eprintln!("{line}");
            if last.len() == 40 {
                last.pop_front();
            }
            last.push_back(line);
        }
        Vec::from(last).join("\n")
    });

    let mut opened = false;
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let Ok(m) = serde_json::from_str::<Value>(&line) else {
            println!("{line}");
            continue;
        };
        if let Some(port) = m["ready"].as_u64() {
            opened = true;
            open_window(&app, port, &key, m["theme"].as_str());
        } else if let Some(theme) = m["theme"].as_str() {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_theme(theme_named(theme));
                let _ = w.set_background_color(Some(background(w.theme().unwrap_or(Theme::Dark))));
            }
        } else if let Some(n) = m.get("notify") {
            let _ = app
                .notification()
                .builder()
                .title(n["title"].as_str().unwrap_or(""))
                .body(n["body"].as_str().unwrap_or(""))
                .show();
        } else if let Some(file) = m["reveal"].as_str() {
            let _ = app.opener().reveal_item_in_dir(file);
        }
    }
    let detail = errors.join().unwrap_or_default();
    if !app.state::<Engine>().quitting.load(Ordering::SeqCst) {
        let detail = if detail.is_empty() {
            "Its engine ended without saying why.".to_string()
        } else {
            detail
        };
        fail(
            &app,
            if opened {
                "Fleet Pilot stopped"
            } else {
                "Fleet Pilot could not start"
            },
            &detail,
        );
    }
}

fn open_window(app: &AppHandle, port: u64, key: &str, theme: Option<&str>) {
    // In development the page comes from Vite, for hot reload; it passes the API on to the engine.
    let home: Url = match app.config().build.dev_url.clone() {
        Some(dev) if cfg!(debug_assertions) => dev,
        _ => format!("http://127.0.0.1:{port}/").parse().unwrap(),
    };
    let origin = home.origin();
    let links = app.clone();
    let script = format!("window.__FLEET_DESKTOP__ = {{ key: {} }}", Value::from(key));
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(home))
        .title("Fleet Pilot")
        .inner_size(1440.0, 920.0)
        .min_inner_size(1040.0, 660.0)
        .visible(false)
        .theme(theme.and_then(theme_named))
        .background_color(DARK_BG)
        .initialization_script(&script)
        // The window shows only Fleet Pilot. A link opens in the browser (desktop.ts), never in here.
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = links.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|w, p| {
            if p.event() == PageLoadEvent::Finished {
                let _ = w.show();
            }
        });
    // Frameless: the page draws the title bar and window buttons (TitleBar.tsx). A Mac keeps its
    // own buttons, inset in that title bar.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 13.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    match builder.build() {
        Ok(w) => {
            let _ = w.set_background_color(Some(background(w.theme().unwrap_or(Theme::Dark))));
        }
        Err(e) => fail(
            app,
            "Fleet Pilot could not start",
            &format!("Its window could not be opened: {e}"),
        ),
    }
}

/// Shows what went wrong, then quits.
fn fail(app: &AppHandle, title: &str, detail: &str) {
    app.dialog()
        .message(detail)
        .title(title)
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.state::<Engine>().stop();
    app.exit(1);
}

/// The window's theme for the `theme` setting: `None` follows the system.
fn theme_named(name: &str) -> Option<Theme> {
    match name {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    }
}

fn background(theme: Theme) -> Color {
    if theme == Theme::Light {
        LIGHT_BG
    } else {
        DARK_BG
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn random_hex() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("random bytes from the system");
    hex(&bytes)
}

/// The key account tokens are sealed with, kept in the system's keyring (Windows Credential
/// Manager, the macOS Keychain, the Secret Service on Linux). `None` where there is no keyring:
/// the engine then keeps a key file next to its database, as the server does.
fn token_key() -> Option<String> {
    let entry = keyring::Entry::new("Fleet Pilot", "token key").ok()?;
    match entry.get_password() {
        Ok(key) => Some(key),
        Err(keyring::Error::NoEntry) => {
            let key = random_hex();
            entry.set_password(&key).ok()?;
            Some(key)
        }
        Err(_) => None,
    }
}

/// The key the Electron app (up to 0.9.2) sealed tokens with on Windows: kept in its `Local State`,
/// wrapped by the user's DPAPI key. The engine reads old tokens with it and seals them again.
#[cfg(windows)]
fn electron_key() -> Option<String> {
    use base64::Engine as _;
    let file = std::path::PathBuf::from(std::env::var_os("APPDATA")?)
        .join("Fleet Pilot")
        .join("Local State");
    let state: Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let wrapped = base64::engine::general_purpose::STANDARD
        .decode(state["os_crypt"]["encrypted_key"].as_str()?)
        .ok()?;
    let key = unprotect(wrapped.strip_prefix(b"DPAPI")?)?;
    (key.len() == 32).then(|| hex(&key))
}

#[cfg(not(windows))]
fn electron_key() -> Option<String> {
    None
}

/// DPAPI: decrypts what this Windows user encrypted.
#[cfg(windows)]
fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: both blobs are valid for the call; the output is copied, then freed as DPAPI asks.
    unsafe {
        if CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        ) == 0
        {
            return None;
        }
        let plain = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Some(plain)
    }
}
