#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Craft Pilot: a native command center for Claude Code sessions, tasks, repositories and PRs.

mod app;
mod dialogs;
mod forms;
mod icons;
mod pages;
mod palette;
mod theme;
mod util;
mod widgets;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

fn data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("CRAFT_PILOT_DATA") {
        return PathBuf::from(dir);
    }
    directories::ProjectDirs::from("dev", "CraftPilot", "Craft Pilot")
        .map(|d| d.data_local_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from(".craft-pilot"))
}

/// Window/taskbar icon: the brand mark rendered at 64 px.
fn icon() -> egui::IconData {
    const N: u32 = 64;
    let (accent, light) = ([201u8, 115, 82], [255u8, 250, 245]);
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    let c = N as f32 / 2.0;
    for y in 0..N {
        for x in 0..N {
            let (fx, fy) = (x as f32 + 0.5 - c, y as f32 + 0.5 - c);
            // Rounded square mask.
            let r = 14.0;
            let qx = (fx.abs() - (c - r)).max(0.0);
            let qy = (fy.abs() - (c - r)).max(0.0);
            let inside = (qx * qx + qy * qy).sqrt() <= r;
            // Four-point star: |x|/a + |y|/b <= 1 for two orthogonal thin diamonds.
            let star = fx.abs() / 20.0 + fy.abs() / 5.0 <= 1.0 || fx.abs() / 5.0 + fy.abs() / 20.0 <= 1.0;
            let hole = fx * fx + fy * fy <= 16.0;
            let px = if !inside {
                [0, 0, 0, 0]
            } else if star && !hole {
                [light[0], light[1], light[2], 255]
            } else {
                [accent[0], accent[1], accent[2], 255]
            };
            rgba.extend_from_slice(&px);
        }
    }
    egui::IconData {
        rgba,
        width: N,
        height: N,
    }
}

fn fatal(message: &str) {
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Craft Pilot")
        .set_description(message)
        .show();
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn,cp_engine=info".into()),
        )
        .init();

    // The engine needs a repaint callback before the UI context exists; it is filled in on startup.
    let ctx_slot: Arc<OnceLock<egui::Context>> = Arc::new(OnceLock::new());
    let repaint_slot = ctx_slot.clone();
    let engine = match cp_engine::start(
        data_dir(),
        Arc::new(move || {
            if let Some(ctx) = repaint_slot.get() {
                ctx.request_repaint();
            }
        }),
    ) {
        Ok(engine) => engine,
        Err(e) => return fatal(&format!("Craft Pilot could not start:\n\n{e:#}")),
    };

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("Craft Pilot")
            .with_inner_size([1380.0, 880.0])
            .with_min_inner_size([980.0, 620.0])
            .with_icon(icon()),
        ..Default::default()
    };
    let result = eframe::run_native(
        "Craft Pilot",
        options,
        Box::new(move |cc| {
            let _ = ctx_slot.set(cc.egui_ctx.clone());
            Ok(Box::new(app::App::new(cc, engine)))
        }),
    );
    if let Err(e) = result {
        fatal(&format!("Craft Pilot stopped unexpectedly:\n\n{e}"));
    }
}
