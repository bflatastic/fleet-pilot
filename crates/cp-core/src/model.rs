use serde::{Deserialize, Serialize};

use crate::Millis;

pub type Id = i64;

/// Declares a fieldless enum that round-trips through a stable string (DB) and has a display label (UI).
macro_rules! str_enum {
    ($(#[$meta:meta])* pub enum $name:ident { $($var:ident => ($key:literal, $label:literal)),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name { $($var),+ }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$var),+];
            pub fn as_str(self) -> &'static str { match self { $($name::$var => $key),+ } }
            pub fn label(self) -> &'static str { match self { $($name::$var => $label),+ } }
            pub fn parse(s: &str) -> Option<Self> { match s { $($key => Some($name::$var),)+ _ => None } }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(self.label()) }
        }
    };
}

str_enum! {
    pub enum TaskStatus {
        Draft => ("draft", "Awaiting approval"),
        Queued => ("queued", "Queued"),
        Running => ("running", "Running"),
        Blocked => ("blocked", "Needs input"),
        Paused => ("paused", "Paused"),
        Completed => ("completed", "Completed"),
        Failed => ("failed", "Failed"),
        Cancelled => ("cancelled", "Cancelled"),
    }
}

impl TaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
    /// A session is (or should be) attached to the task.
    pub fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::Blocked)
    }
}

str_enum! {
    pub enum TaskSource {
        Manual => ("manual", "Manual"),
        Issue => ("issue", "Issue"),
        PullRequest => ("pr", "Pull request"),
    }
}

str_enum! {
    pub enum SessionStatus {
        Starting => ("starting", "Starting"),
        Working => ("working", "Working"),
        Waiting => ("waiting", "Needs input"),
        Ended => ("ended", "Finished"),
        Stopped => ("stopped", "Stopped"),
        Failed => ("failed", "Failed"),
    }
}

impl SessionStatus {
    /// The Claude Code process is (expected to be) alive.
    pub fn is_live(self) -> bool {
        matches!(self, Self::Starting | Self::Working | Self::Waiting)
    }
}

str_enum! {
    pub enum SegmentState {
        Running => ("running", "Running"),
        Blocked => ("blocked", "Blocked"),
        Paused => ("paused", "Paused"),
        Completed => ("completed", "Completed"),
        Failed => ("failed", "Failed"),
    }
}

str_enum! {
    pub enum QuestionKind {
        Question => ("question", "Question"),
        Permission => ("permission", "Permission"),
        Plan => ("plan", "Plan approval"),
    }
}

str_enum! {
    pub enum QuestionStatus {
        Pending => ("pending", "Pending"),
        Answered => ("answered", "Answered"),
        Expired => ("expired", "Expired"),
    }
}

str_enum! {
    pub enum RuleScope {
        Global => ("global", "Global"),
        Repo => ("repo", "Repository"),
        Workflow => ("workflow", "Workflow"),
    }
}

str_enum! {
    pub enum ActivityKind {
        Session => ("session", "Session"),
        Task => ("task", "Task"),
        Question => ("question", "Question"),
        Decision => ("decision", "Decision"),
        Build => ("build", "Build"),
        GitHub => ("github", "GitHub"),
        Git => ("git", "Git"),
        Error => ("error", "Error"),
        Manual => ("manual", "Manual"),
        System => ("system", "System"),
    }
}

str_enum! {
    pub enum Level {
        Info => ("info", "Info"),
        Success => ("success", "Success"),
        Warning => ("warning", "Warning"),
        Error => ("error", "Error"),
    }
}

str_enum! {
    pub enum EntryKind {
        User => ("user", "You"),
        Assistant => ("assistant", "Claude"),
        ToolUse => ("tool_use", "Tool"),
        ToolResult => ("tool_result", "Result"),
        System => ("system", "System"),
        Result => ("result", "Turn result"),
        Error => ("error", "Error"),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: Id,
    pub name: String,
    pub created_at: Millis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Repo {
    pub id: Id,
    pub project_id: Option<Id>,
    pub name: String,
    pub path: String,
    /// `owner/name` on GitHub, when the origin remote points there.
    pub github: Option<String>,
    pub default_branch: String,
    pub created_at: Millis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: Id,
    pub title: String,
    pub description: String,
    pub repo_id: Option<Id>,
    pub workflow: Option<String>,
    pub source: TaskSource,
    pub source_number: Option<i64>,
    pub source_url: Option<String>,
    /// 0 = low, 1 = normal, 2 = high, 3 = urgent.
    pub priority: i32,
    /// Manual order within the queue (lower runs first among equal priority).
    pub position: i64,
    pub status: TaskStatus,
    /// Run the task inside this existing session (resumed) instead of a fresh one.
    pub assigned_session: Option<String>,
    /// The session currently (or most recently) working on the task.
    pub session_id: Option<String>,
    pub branch: Option<String>,
    pub worktree: Option<String>,
    pub attempts: i32,
    pub error: Option<String>,
    pub result: Option<String>,
    pub created_at: Millis,
    pub updated_at: Millis,
    pub started_at: Option<Millis>,
    pub finished_at: Option<Millis>,
}

impl Task {
    pub fn new(title: impl Into<String>, repo_id: Option<Id>) -> Self {
        let now = crate::now_ms();
        Self {
            id: 0,
            title: title.into(),
            description: String::new(),
            repo_id,
            workflow: None,
            source: TaskSource::Manual,
            source_number: None,
            source_url: None,
            priority: 1,
            position: 0,
            status: TaskStatus::Draft,
            assigned_session: None,
            session_id: None,
            branch: None,
            worktree: None,
            attempts: 0,
            error: None,
            result: None,
            created_at: now,
            updated_at: now,
            started_at: None,
            finished_at: None,
        }
    }

    /// `#123` style reference for issue/PR backed tasks.
    pub fn source_ref(&self) -> Option<String> {
        self.source_number.map(|n| format!("#{n}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskEvent {
    pub id: Id,
    pub task_id: Id,
    pub at: Millis,
    pub status: TaskStatus,
    pub note: String,
}

/// Which rule versions were composed into a session's instructions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RuleRef {
    pub rule_id: Id,
    pub version: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    /// Also the Claude Code session id (passed via `--session-id`), so `--resume` works.
    pub id: String,
    pub task_id: Option<Id>,
    pub repo_id: Option<Id>,
    pub title: String,
    pub cwd: String,
    pub model: String,
    pub status: SessionStatus,
    pub started_at: Millis,
    pub ended_at: Option<Millis>,
    pub last_activity: Millis,
    pub cost_usd: f64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub turns: i64,
    pub instructions: String,
    pub rules_used: Vec<RuleRef>,
    pub pid: Option<u32>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Segment {
    pub id: Id,
    pub session_id: String,
    pub task_id: Option<Id>,
    pub label: String,
    pub state: SegmentState,
    pub start: Millis,
    pub end: Option<Millis>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptEntry {
    pub id: Id,
    pub session_id: String,
    pub at: Millis,
    pub kind: EntryKind,
    pub tool: Option<String>,
    pub text: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Question {
    pub id: Id,
    pub session_id: String,
    pub task_id: Option<Id>,
    pub repo_id: Option<Id>,
    pub kind: QuestionKind,
    pub tool_name: String,
    pub request_id: String,
    /// The raw tool input Claude Code sent (needed to answer, and shown as context).
    pub input: serde_json::Value,
    pub context: String,
    pub created_at: Millis,
    pub status: QuestionStatus,
    pub answer: Option<String>,
    pub resolved_at: Option<Millis>,
}

impl Question {
    /// Structured choices for `AskUserQuestion` style prompts: (question, header, options, multi_select).
    pub fn choices(&self) -> Vec<Choice> {
        let Some(list) = self.input.get("questions").and_then(|q| q.as_array()) else {
            return Vec::new();
        };
        list.iter()
            .map(|q| Choice {
                question: q
                    .get("question")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                header: q.get("header").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
                multi_select: q.get("multiSelect").and_then(|v| v.as_bool()).unwrap_or(false),
                options: q
                    .get("options")
                    .and_then(|o| o.as_array())
                    .map(|opts| {
                        opts.iter()
                            .map(|o| ChoiceOption {
                                label: o.get("label").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
                                description: o
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or_default()
                                    .to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    pub question: String,
    pub header: String,
    pub multi_select: bool,
    pub options: Vec<ChoiceOption>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChoiceOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workflow {
    pub key: String,
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rule {
    pub id: Id,
    pub scope: RuleScope,
    pub repo_id: Option<Id>,
    pub workflow: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub position: i64,
    pub version: i64,
    pub body: String,
    pub updated_at: Millis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleVersion {
    pub rule_id: Id,
    pub version: i64,
    pub body: String,
    pub note: String,
    pub created_at: Millis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Activity {
    pub id: Id,
    pub at: Millis,
    pub kind: ActivityKind,
    pub level: Level,
    pub message: String,
    pub session_id: Option<String>,
    pub task_id: Option<Id>,
    pub repo_id: Option<Id>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitAudit {
    pub id: Id,
    pub at: Millis,
    pub repo_id: Option<Id>,
    /// `app` for commands Craft Pilot ran, `agent:<session>` for commands Claude ran.
    pub actor: String,
    pub command: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub output: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Path to the Claude Code executable; empty = `claude` on PATH.
    pub claude_path: String,
    pub max_concurrent: u32,
    /// Passed to agents as CARGO_BUILD_JOBS; 0 = let cargo decide.
    pub build_jobs: u32,
    /// Empty = Claude Code's configured default.
    pub model: String,
    /// Empty = Claude Code's configured default permission mode.
    pub permission_mode: String,
    /// Empty = Claude Code default.
    pub effort: String,
    /// 0 = no limit.
    pub max_budget_usd: f64,
    /// 0 = no limit.
    pub max_session_minutes: u32,
    pub stall_minutes: u32,
    pub require_approval: bool,
    pub low_priority_agents: bool,
    pub notifications: bool,
    pub scheduler_paused: bool,
    /// Empty = `<data dir>/worktrees`.
    pub worktree_root: String,
    pub theme: String,
    pub github_refresh_minutes: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            claude_path: String::new(),
            max_concurrent: 2,
            build_jobs: 0,
            model: String::new(),
            permission_mode: String::new(),
            effort: String::new(),
            max_budget_usd: 0.0,
            max_session_minutes: 0,
            stall_minutes: 10,
            require_approval: true,
            low_priority_agents: true,
            notifications: true,
            scheduler_paused: false,
            worktree_root: String::new(),
            theme: "dark".into(),
            github_refresh_minutes: 5,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn str_enum_roundtrip() {
        for s in TaskStatus::ALL {
            assert_eq!(TaskStatus::parse(s.as_str()), Some(*s));
        }
        assert_eq!(TaskStatus::parse("nope"), None);
        assert_eq!(TaskStatus::Blocked.to_string(), "Needs input");
    }

    #[test]
    fn question_choices_parse() {
        let q = Question {
            id: 1,
            session_id: "s".into(),
            task_id: None,
            repo_id: None,
            kind: QuestionKind::Question,
            tool_name: "AskUserQuestion".into(),
            request_id: "r".into(),
            input: serde_json::json!({"questions":[{"question":"Color?","header":"C","multiSelect":false,
                "options":[{"label":"Red","description":"warm"},{"label":"Blue"}]}]}),
            context: String::new(),
            created_at: 0,
            status: QuestionStatus::Pending,
            answer: None,
            resolved_at: None,
        };
        let c = q.choices();
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].options[1].label, "Blue");
        assert_eq!(c[0].options[0].description, "warm");
    }

    #[test]
    fn settings_default_and_partial_json() {
        let s: Settings = serde_json::from_str(r#"{"max_concurrent":3}"#).unwrap();
        assert_eq!(s.max_concurrent, 3);
        assert_eq!(s.stall_minutes, 10);
        assert_eq!(Settings::default().max_concurrent, 2);
    }
}
