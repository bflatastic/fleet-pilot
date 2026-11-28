//! Claude Code CLI integration: protocol, command line construction and process management.
//!
//! Sessions run as `claude -p --input-format stream-json --output-format stream-json
//! --permission-prompt-tool stdio`, the documented interface SDK hosts use. Permission prompts and
//! `AskUserQuestion` calls arrive as `control_request`s that the host answers, which is how the
//! Questions inbox works without bypassing Claude Code's own permission system.

pub mod process;
pub mod protocol;

use std::ffi::OsString;
use std::path::PathBuf;

pub use process::{ClaudeProcess, ProcessEvent};

#[derive(Debug, Clone, PartialEq)]
pub enum SessionMode {
    /// Start a new conversation with this id (`--session-id`).
    New(String),
    /// Continue an existing conversation (`--resume`).
    Resume(String),
}

#[derive(Debug, Clone)]
pub struct SpawnConfig {
    pub program: PathBuf,
    pub cwd: PathBuf,
    pub mode: SessionMode,
    pub model: Option<String>,
    pub permission_mode: Option<String>,
    pub effort: Option<String>,
    pub append_system_prompt_file: Option<PathBuf>,
    pub settings_file: Option<PathBuf>,
    pub max_budget_usd: Option<f64>,
    pub add_dirs: Vec<PathBuf>,
    pub env: Vec<(String, String)>,
    /// Run the CLI (and everything it spawns, e.g. cargo) at below-normal priority.
    pub low_priority: bool,
}

impl SpawnConfig {
    pub fn new(cwd: impl Into<PathBuf>, mode: SessionMode) -> Self {
        Self {
            program: "claude".into(),
            cwd: cwd.into(),
            mode,
            model: None,
            permission_mode: None,
            effort: None,
            append_system_prompt_file: None,
            settings_file: None,
            max_budget_usd: None,
            add_dirs: Vec::new(),
            env: Vec::new(),
            low_priority: true,
        }
    }

    pub fn args(&self) -> Vec<OsString> {
        let mut a: Vec<OsString> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-prompt-tool",
            "stdio",
        ]
        .into_iter()
        .map(OsString::from)
        .collect();
        let mut push = |flag: &str, value: OsString| {
            a.push(flag.into());
            a.push(value);
        };
        match &self.mode {
            SessionMode::New(id) => push("--session-id", id.into()),
            SessionMode::Resume(id) => push("--resume", id.into()),
        }
        let non_empty = |v: &Option<String>| v.as_ref().filter(|s| !s.trim().is_empty()).cloned();
        if let Some(m) = non_empty(&self.model) {
            push("--model", m.into());
        }
        if let Some(m) = non_empty(&self.permission_mode) {
            push("--permission-mode", m.into());
        }
        if let Some(e) = non_empty(&self.effort) {
            push("--effort", e.into());
        }
        if let Some(f) = &self.append_system_prompt_file {
            push("--append-system-prompt-file", f.into());
        }
        if let Some(f) = &self.settings_file {
            push("--settings", f.into());
        }
        if let Some(b) = self.max_budget_usd.filter(|b| *b > 0.0) {
            push("--max-budget-usd", format!("{b:.2}").into());
        }
        for d in &self.add_dirs {
            push("--add-dir", d.into());
        }
        a
    }
}

/// `claude --version`, used for the environment check on startup.
pub fn cli_version(program: &std::path::Path) -> Result<String, String> {
    let mut cmd = std::process::Command::new(program);
    cmd.arg("--version");
    cp_core::sys::hide_window(&mut cmd);
    match cmd.output() {
        Ok(o) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()),
        Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().to_string()),
        Err(e) => Err(format!(
            "Claude Code CLI not found ({e}). Install it and make sure `claude` is on PATH."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strs(cfg: &SpawnConfig) -> Vec<String> {
        cfg.args()
            .into_iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn new_session_args() {
        let mut cfg = SpawnConfig::new("C:/w", SessionMode::New("id-1".into()));
        cfg.model = Some("opus".into());
        cfg.permission_mode = Some("  ".into());
        cfg.max_budget_usd = Some(2.5);
        let a = strs(&cfg);
        assert!(a.windows(2).any(|w| w == ["--session-id", "id-1"]));
        assert!(a.windows(2).any(|w| w == ["--model", "opus"]));
        assert!(a.windows(2).any(|w| w == ["--max-budget-usd", "2.50"]));
        assert!(a.windows(2).any(|w| w == ["--permission-prompt-tool", "stdio"]));
        assert!(
            !a.contains(&"--permission-mode".to_string()),
            "blank values are omitted"
        );
    }

    #[test]
    fn resume_args() {
        let mut cfg = SpawnConfig::new("C:/w", SessionMode::Resume("id-2".into()));
        cfg.max_budget_usd = Some(0.0);
        let a = strs(&cfg);
        assert!(a.windows(2).any(|w| w == ["--resume", "id-2"]));
        assert!(!a.contains(&"--session-id".to_string()));
        assert!(!a.contains(&"--max-budget-usd".to_string()));
    }
}
