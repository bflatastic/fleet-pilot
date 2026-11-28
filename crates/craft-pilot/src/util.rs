//! Formatting and small helpers shared by pages.

use chrono::{Local, TimeZone};
use cp_core::{Millis, now_ms};
use egui::Color32;

fn local(ms: Millis) -> chrono::DateTime<Local> {
    Local.timestamp_millis_opt(ms).single().unwrap_or_else(Local::now)
}

/// "just now", "4m ago", "3h ago", "Tue", "12 Nov".
pub fn ago(ms: Millis) -> String {
    let secs = (now_ms() - ms).max(0) / 1000;
    match secs {
        0..=44 => "just now".into(),
        45..=3599 => format!("{}m ago", (secs + 30) / 60),
        3600..=86_399 => format!("{}h ago", secs / 3600),
        86_400..=604_799 => local(ms).format("%a %H:%M").to_string(),
        _ => local(ms).format("%d %b").to_string(),
    }
}

/// Compact duration: "42s", "7m 05s", "2h 14m", "3d 4h".
pub fn duration(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    match s {
        0..=59 => format!("{s}s"),
        60..=3599 => format!("{}m {:02}s", s / 60, s % 60),
        3600..=86_399 => format!("{}h {:02}m", s / 3600, (s % 3600) / 60),
        _ => format!("{}d {}h", s / 86_400, (s % 86_400) / 3600),
    }
}

pub fn clock(ms: Millis) -> String {
    local(ms).format("%H:%M").to_string()
}

pub fn clock_secs(ms: Millis) -> String {
    local(ms).format("%H:%M:%S").to_string()
}

pub fn date_time(ms: Millis) -> String {
    local(ms).format("%d %b %Y, %H:%M").to_string()
}

pub fn day_label(ms: Millis) -> String {
    let d = local(ms).date_naive();
    let today = Local::now().date_naive();
    if d == today {
        "Today".into()
    } else if Some(d) == today.pred_opt() {
        "Yesterday".into()
    } else {
        local(ms).format("%A, %d %B").to_string()
    }
}

pub fn start_of_today() -> Millis {
    let today = Local::now().date_naive().and_hms_opt(0, 0, 0).unwrap_or_default();
    Local
        .from_local_datetime(&today)
        .single()
        .map(|d| d.timestamp_millis())
        .unwrap_or_else(now_ms)
}

pub fn bytes(b: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let b = b as f64;
    if b >= GB {
        format!("{:.1} GB", b / GB)
    } else {
        format!("{:.0} MB", b / MB)
    }
}

pub fn money(usd: f64) -> String {
    if usd < 0.01 && usd > 0.0 {
        "<$0.01".into()
    } else {
        format!("${usd:.2}")
    }
}

pub fn tokens(n: i64) -> String {
    match n {
        0..=999 => n.to_string(),
        1000..=999_999 => format!("{:.1}k", n as f64 / 1000.0),
        _ => format!("{:.1}M", n as f64 / 1_000_000.0),
    }
}

/// GitHub label colors are hex strings without '#'.
pub fn hex_color(hex: &str) -> Color32 {
    let h = hex.trim_start_matches('#');
    let p = |i: usize| {
        h.get(i..i + 2)
            .and_then(|s| u8::from_str_radix(s, 16).ok())
            .unwrap_or(128)
    };
    Color32::from_rgb(p(0), p(2), p(4))
}

/// Subsequence fuzzy match; higher is better, `None` when not all query chars appear in order.
pub fn fuzzy_score(query: &str, text: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(0);
    }
    let text_l = text.to_lowercase();
    let mut score = 0;
    let mut last: Option<usize> = None;
    let mut chars = text_l.char_indices();
    for q in query.to_lowercase().chars().filter(|c| !c.is_whitespace()) {
        let (idx, _) = chars.by_ref().find(|(_, c)| *c == q)?;
        score += match last {
            Some(l) if idx == l + 1 => 6,
            _ if idx == 0 => 8,
            _ => 1,
        };
        if text_l[..idx].ends_with([' ', '-', '/', '#']) {
            score += 4;
        }
        last = Some(idx);
    }
    if text_l.contains(&query.to_lowercase()) {
        score += 20;
    }
    Some(score - (text.len() as i32 / 16))
}

/// Opens a folder or file with the shell (Explorer on Windows).
pub fn open_path(path: &str) {
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer")
        .arg(path.replace('/', "\\"))
        .spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations() {
        assert_eq!(duration(5_000), "5s");
        assert_eq!(duration(125_000), "2m 05s");
        assert_eq!(duration(3_660_000), "1h 01m");
    }

    #[test]
    fn fuzzy() {
        assert!(fuzzy_score("tsk", "Tasks").is_some());
        assert!(fuzzy_score("xyz", "Tasks").is_none());
        assert!(fuzzy_score("task", "Go to Tasks").unwrap() > fuzzy_score("task", "the arsk k").unwrap_or(-100));
    }

    #[test]
    fn colors_and_sizes() {
        assert_eq!(hex_color("d73a4a"), Color32::from_rgb(0xd7, 0x3a, 0x4a));
        assert_eq!(bytes(2 * 1024 * 1024 * 1024), "2.0 GB");
        assert_eq!(tokens(15_300), "15.3k");
    }
}
