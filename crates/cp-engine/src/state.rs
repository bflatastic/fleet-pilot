//! The read model the UI renders. The engine is the only writer.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;

use cp_core::*;
pub use cp_git::{RepoInfo, Worktree};
pub use cp_github::{CheckState, CheckSummary, Issue, MergeMethod, PrDetail, PullRequest, WriteOp};
pub use cp_monitor::ProcStat;

#[derive(Debug, Clone)]
pub enum Loadable<T> {
    Loading,
    Ready(T),
    Failed(String),
}

impl<T> Loadable<T> {
    pub fn ready(&self) -> Option<&T> {
        match self {
            Self::Ready(v) => Some(v),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct GithubState {
    pub issues: Vec<Issue>,
    pub prs: Vec<PullRequest>,
    pub loading: bool,
    pub error: Option<String>,
    pub fetched_at: Option<Millis>,
}

#[derive(Debug, Clone, Copy)]
pub struct ResourcePoint {
    pub at: Millis,
    /// 0-100, whole machine.
    pub cpu: f32,
    /// 0-1, whole machine.
    pub mem: f32,
    /// 0-100 of the whole machine, all agent process trees combined.
    pub agents_cpu: f32,
}

#[derive(Debug, Clone, Default)]
pub struct Resources {
    pub available: bool,
    pub cpu: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub cores: usize,
    pub history: VecDeque<ResourcePoint>,
    pub per_session: HashMap<String, ProcStat>,
}

impl Resources {
    pub const HISTORY: usize = 180;

    pub fn mem_fraction(&self) -> f32 {
        if self.mem_total == 0 {
            0.0
        } else {
            self.mem_used as f32 / self.mem_total as f32
        }
    }
}

/// Result of probing the external tools Craft Pilot drives.
#[derive(Debug, Clone, Default)]
pub struct EnvStatus {
    pub claude: Option<Result<String, String>>,
    pub gh: Option<Result<String, String>>,
    pub git: Option<Result<String, String>>,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings: Settings,
    pub env: EnvStatus,
    pub projects: Vec<Project>,
    pub repos: Vec<Repo>,
    pub repo_info: HashMap<Id, Loadable<RepoInfo>>,
    pub tasks: Vec<Task>,
    pub deps: Vec<(Id, Id)>,
    pub task_events: HashMap<Id, Vec<TaskEvent>>,
    /// Most recent first.
    pub sessions: Vec<Session>,
    pub transcripts: HashMap<String, Vec<TranscriptEntry>>,
    pub segments: Vec<Segment>,
    /// Most recent first.
    pub questions: Vec<Question>,
    pub rules: Vec<Rule>,
    pub rule_versions: HashMap<Id, Vec<RuleVersion>>,
    pub workflows: Vec<Workflow>,
    /// Most recent first.
    pub activity: Vec<Activity>,
    /// Most recent first.
    pub git_audit: Vec<GitAudit>,
    pub github: HashMap<Id, GithubState>,
    pub pr_details: HashMap<(Id, i64), Loadable<PrDetail>>,
    pub resources: Resources,
    /// Live sessions with no output for longer than the stall threshold.
    pub stalled: HashSet<String>,
    /// GitHub write operations in flight, by description, so the UI can disable buttons.
    pub github_writes: HashSet<String>,
}

impl AppState {
    pub fn repo(&self, id: Option<Id>) -> Option<&Repo> {
        id.and_then(|id| self.repos.iter().find(|r| r.id == id))
    }
    pub fn task(&self, id: Option<Id>) -> Option<&Task> {
        id.and_then(|id| self.tasks.iter().find(|t| t.id == id))
    }
    pub fn session(&self, id: &str) -> Option<&Session> {
        self.sessions.iter().find(|s| s.id == id)
    }
    pub fn live_sessions(&self) -> impl Iterator<Item = &Session> {
        self.sessions.iter().filter(|s| s.status.is_live())
    }
    pub fn pending_questions(&self) -> impl Iterator<Item = &Question> {
        self.questions.iter().filter(|q| q.status == QuestionStatus::Pending)
    }
    pub fn workflow_name<'a>(&'a self, key: &'a str) -> &'a str {
        self.workflows
            .iter()
            .find(|w| w.key == key)
            .map(|w| w.name.as_str())
            .unwrap_or(key)
    }
    /// Tasks in queue order (priority, then manual position).
    pub fn queue(&self) -> Vec<&Task> {
        let mut v: Vec<&Task> = self.tasks.iter().collect();
        v.sort_by(|a, b| queue::queue_order(a, b));
        v
    }
    pub fn tasks_for_source(&self, repo_id: Id, number: i64) -> impl Iterator<Item = &Task> {
        self.tasks
            .iter()
            .filter(move |t| t.repo_id == Some(repo_id) && t.source_number == Some(number))
    }
}
