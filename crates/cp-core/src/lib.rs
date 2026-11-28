//! Domain model and pure logic for Craft Pilot. No I/O lives here, so everything is unit-testable.

pub mod model;
pub mod queue;
pub mod rules;

pub use model::*;

/// Unix epoch milliseconds. Used everywhere for timestamps (cheap to store, trivial timeline math).
pub type Millis = i64;

pub fn now_ms() -> Millis {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as Millis)
        .unwrap_or(0)
}

/// Turn free text into a short, git-safe slug (`Fix login crash!` -> `fix-login-crash`).
pub fn slugify(text: &str, max_len: usize) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= max_len {
            break;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() { "task".into() } else { out }
}

/// Truncate to at most `max` chars on a char boundary, appending an ellipsis when cut.
pub fn truncate(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((idx, _)) => format!("{}…", &text[..idx]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_basic() {
        assert_eq!(slugify("Fix login crash!", 40), "fix-login-crash");
        assert_eq!(slugify("  ##  ", 40), "task");
        assert_eq!(slugify("Über große Änderung", 40), "ber-gro-e-nderung");
        assert_eq!(slugify("abcdefghij", 4), "abcd");
    }

    #[test]
    fn truncate_respects_chars() {
        assert_eq!(truncate("héllo", 2), "hé…");
        assert_eq!(truncate("hi", 5), "hi");
    }
}

/// Platform helpers shared by every crate that spawns child processes.
pub mod sys {
    #[cfg(windows)]
    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// Keep child processes (git, gh, claude) from flashing console windows.
    pub fn hide_window(cmd: &mut std::process::Command) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(not(windows))]
        let _ = cmd;
    }
}
