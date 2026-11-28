//! Orchestration engine: one actor task owns all mutable state and side effects.
//!
//! The UI sends [`Command`]s through an [`EngineHandle`] and renders [`AppState`] behind a read
//! lock. Slow work (git, gh, sampling) runs on blocking threads and reports back as messages, so
//! the actor and the UI never wait on I/O.
//!
//! Extensibility: everything that touches a machine (spawning Claude Code, git, gh, sampling)
//! goes through the actor's message boundary. A remote worker later becomes another source of
//! the same `Msg::Proc` / result messages, not a rewrite.

mod github;
mod notify;
pub mod prompt;
mod repos;
mod sessions;
pub mod state;
mod tasks;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use cp_claude::ProcessEvent;
use cp_core::*;
use cp_store::Store;
use parking_lot::RwLock;
use tokio::sync::mpsc;

pub use state::*;

pub type Repaint = Arc<dyn Fn() + Send + Sync>;

/// A task to create (from the UI or an import).
#[derive(Debug, Clone)]
pub struct NewTask {
    pub title: String,
    pub description: String,
    pub repo_id: Option<Id>,
    pub workflow: Option<String>,
    pub priority: i32,
    pub source: TaskSource,
    pub source_number: Option<i64>,
    pub source_url: Option<String>,
    /// Skip the approval step (the developer explicitly asked to start it).
    pub approved: bool,
    pub depends_on: Vec<Id>,
}

/// The developer's response to a question or permission prompt.
#[derive(Debug, Clone)]
pub enum Answer {
    Allow,
    /// Reject, with guidance that Claude receives as the reason.
    Deny(String),
    /// AskUserQuestion answers: (question text, answer).
    Choices(Vec<(String, String)>),
}

#[derive(Debug, Clone)]
pub enum Command {
    AddRepo {
        path: PathBuf,
        project_id: Option<Id>,
    },
    RemoveRepo(Id),
    RefreshRepo(Id),
    SetRepoProject {
        repo_id: Id,
        project_id: Option<Id>,
    },
    AddProject(String),
    DeleteProject(Id),
    /// `force` discards uncommitted changes in the worktree; the UI must confirm it first.
    RemoveWorktree {
        repo_id: Id,
        path: String,
        force: bool,
    },

    CreateTask(NewTask),
    UpdateTask {
        id: Id,
        title: String,
        description: String,
        workflow: Option<String>,
        priority: i32,
        repo_id: Option<Id>,
    },
    ApproveTask(Id),
    PauseTask(Id),
    ResumeTask(Id),
    CancelTask(Id),
    RetryTask(Id),
    DeleteTask(Id),
    /// Move within the queue order (index into `AppState::queue()` restricted to waiting tasks).
    MoveTask {
        id: Id,
        to_index: usize,
    },
    SetPriority {
        id: Id,
        priority: i32,
    },
    AddDependency {
        task: Id,
        depends_on: Id,
    },
    RemoveDependency {
        task: Id,
        depends_on: Id,
    },
    AssignTask {
        id: Id,
        session: Option<String>,
    },
    LoadTaskEvents(Id),

    StartSession {
        repo_id: Option<Id>,
        title: String,
        prompt: String,
        workflow: Option<String>,
        use_worktree: bool,
    },
    SendMessage {
        session: String,
        text: String,
    },
    StopSession(String),
    LoadTranscript(String),
    Answer {
        question_id: Id,
        answer: Answer,
    },

    AddRule {
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<String>,
        name: String,
        body: String,
    },
    SaveRule {
        id: Id,
        name: String,
        enabled: bool,
        body: String,
        note: String,
    },
    DeleteRule(Id),
    LoadRuleVersions(Id),
    ImportRepoRules(Id),
    ImportRuleFile {
        path: PathBuf,
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<String>,
    },
    AddWorkflow {
        key: String,
        name: String,
        description: String,
    },

    RefreshGithub(Option<Id>),
    LoadPrDetail {
        repo_id: Id,
        number: i64,
    },
    /// Create a task from an issue/PR. `start_now` counts as approval.
    ImportFromGithub {
        repo_id: Id,
        number: i64,
        is_pr: bool,
        workflow: Option<String>,
        start_now: bool,
    },
    /// Must only be sent after the developer confirmed the operation in the UI.
    GithubWrite {
        repo_id: Id,
        op: WriteOp,
    },

    UpdateSettings(Settings),
    SetSchedulerPaused(bool),
}

#[derive(Clone)]
pub struct EngineHandle {
    pub state: Arc<RwLock<AppState>>,
    tx: mpsc::UnboundedSender<Msg>,
}

impl EngineHandle {
    pub fn send(&self, cmd: Command) {
        let _ = self.tx.send(Msg::Cmd(cmd));
    }
}

pub(crate) enum Msg {
    Cmd(Command),
    Proc {
        session: String,
        generation: u64,
        event: ProcessEvent,
    },
    Tick,
    Env(EnvStatus),
    Resources(cp_monitor::Sample),
    RepoAdded {
        path: PathBuf,
        project_id: Option<Id>,
        result: Result<cp_git::RepoInfo, String>,
    },
    RepoInspected {
        repo_id: Id,
        result: Result<cp_git::RepoInfo, String>,
    },
    WorktreeReady {
        task_id: Id,
        repo_id: Id,
        log: cp_git::GitLog,
        result: Result<(String, String), String>,
    },
    GitDone {
        repo_id: Id,
        what: String,
        log: cp_git::GitLog,
        result: Result<(), String>,
    },
    GithubFetched {
        repo_id: Id,
        issues: Result<Vec<Issue>, String>,
        prs: Result<Vec<PullRequest>, String>,
    },
    PrDetail {
        repo_id: Id,
        number: i64,
        result: Result<PrDetail, String>,
    },
    GithubWriteDone {
        repo_id: Id,
        op: WriteOp,
        result: Result<String, String>,
    },
    KillIfAlive {
        session: String,
        generation: u64,
    },
}

/// Who/what an activity entry refers to.
#[derive(Default, Clone)]
pub(crate) struct Refs {
    pub session: Option<String>,
    pub task: Option<Id>,
    pub repo: Option<Id>,
}

pub(crate) struct Engine {
    store: Arc<Store>,
    state: Arc<RwLock<AppState>>,
    tx: mpsc::UnboundedSender<Msg>,
    repaint: Repaint,
    dirty: bool,
    live: HashMap<String, sessions::Live>,
    generation: u64,
    /// Tasks whose worktree is being prepared (they hold a concurrency slot).
    preparing: HashSet<Id>,
    /// Tasks to continue in their previous Claude session when next launched.
    resume_next: HashSet<Id>,
    /// Error of the previous attempt, handed to the next attempt's prompt.
    prev_errors: HashMap<Id, String>,
    monitor: Option<Arc<parking_lot::Mutex<cp_monitor::Monitor>>>,
    sampling: bool,
    ticks: u64,
    /// Last seen CI/review state per PR, for "GitHub status update" activity entries.
    pr_state: HashMap<(Id, i64), String>,
}

/// Opens the database in `data_dir`, restores state and starts the engine on its own runtime.
pub fn start(data_dir: PathBuf, repaint: Repaint) -> Result<EngineHandle> {
    std::fs::create_dir_all(&data_dir).with_context(|| format!("creating {}", data_dir.display()))?;
    let store = Arc::new(Store::open(&data_dir.join("craft-pilot.db"))?);
    let state = Arc::new(RwLock::new(load_state(&store, &data_dir)?));
    let (tx, rx) = mpsc::unbounded_channel();
    let handle = EngineHandle {
        state: state.clone(),
        tx: tx.clone(),
    };

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(16)
        .thread_name("cp-engine")
        .enable_all()
        .build()?;
    std::thread::Builder::new().name("cp-engine".into()).spawn(move || {
        runtime.block_on(async move {
            let engine = Engine {
                store,
                state,
                tx,
                repaint,
                dirty: true,
                live: HashMap::new(),
                generation: 0,
                preparing: HashSet::new(),
                resume_next: HashSet::new(),
                prev_errors: HashMap::new(),
                monitor: cp_monitor::Monitor::new()
                    .ok()
                    .map(|m| Arc::new(parking_lot::Mutex::new(m))),
                sampling: false,
                ticks: 0,
                pr_state: HashMap::new(),
            };
            engine.run(rx).await;
        });
    })?;
    Ok(handle)
}

fn load_state(store: &Store, data_dir: &Path) -> Result<AppState> {
    let recovered = store.recover_after_restart()?;
    let mut tasks = store.tasks()?;
    // Tasks that were mid-flight when the app closed wait for the developer to resume them.
    for t in tasks.iter_mut().filter(|t| t.status.is_active()) {
        t.status = TaskStatus::Paused;
        t.updated_at = now_ms();
        store.update_task(t)?;
        store.add_task_event(t.id, TaskStatus::Paused, "Interrupted: Craft Pilot was closed")?;
    }
    let mut activity = store.activity(500)?;
    if recovered > 0 {
        let a = Activity {
            id: 0,
            at: now_ms(),
            kind: ActivityKind::System,
            level: Level::Warning,
            message: format!(
                "{recovered} session(s) were interrupted when Craft Pilot last closed; resume them from Tasks"
            ),
            session_id: None,
            task_id: None,
            repo_id: None,
        };
        let id = store.insert_activity(&a)?;
        activity.insert(0, Activity { id, ..a });
    }
    Ok(AppState {
        data_dir: data_dir.to_path_buf(),
        settings: store.settings()?,
        env: EnvStatus::default(),
        projects: store.projects()?,
        repos: store.repos()?,
        repo_info: HashMap::new(),
        tasks,
        deps: store.deps()?,
        task_events: HashMap::new(),
        sessions: store.sessions(300)?,
        transcripts: HashMap::new(),
        segments: store.segments_since(now_ms() - 7 * 24 * 3600 * 1000)?,
        questions: store.questions(500)?,
        rules: store.rules()?,
        rule_versions: HashMap::new(),
        workflows: store.workflows()?,
        activity,
        git_audit: store.git_audit(300)?,
        github: HashMap::new(),
        pr_details: HashMap::new(),
        resources: Resources::default(),
        stalled: HashSet::new(),
        github_writes: HashSet::new(),
    })
}

impl Engine {
    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Msg>) {
        let tick_tx = self.tx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                if tick_tx.send(Msg::Tick).is_err() {
                    break;
                }
            }
        });
        self.check_environment();
        let repo_ids: Vec<Id> = self.state.read().repos.iter().map(|r| r.id).collect();
        for id in repo_ids {
            self.inspect_repo(id);
        }
        self.refresh_github(None);

        while let Some(msg) = rx.recv().await {
            self.handle(msg);
            if self.dirty {
                self.dirty = false;
                (self.repaint)();
            }
        }
    }

    fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Cmd(cmd) => self.command(cmd),
            Msg::Proc {
                session,
                generation,
                event,
            } => self.on_process_event(&session, generation, event),
            Msg::Tick => self.tick(),
            Msg::Env(env) => self.mutate(|s| s.env = env),
            Msg::Resources(sample) => self.on_resources(sample),
            Msg::RepoAdded {
                path,
                project_id,
                result,
            } => self.on_repo_added(path, project_id, result),
            Msg::RepoInspected { repo_id, result } => self.on_repo_inspected(repo_id, result),
            Msg::WorktreeReady {
                task_id,
                repo_id,
                log,
                result,
            } => self.on_worktree_ready(task_id, repo_id, log, result),
            Msg::GitDone {
                repo_id,
                what,
                log,
                result,
            } => self.on_git_done(repo_id, what, log, result),
            Msg::GithubFetched { repo_id, issues, prs } => self.on_github_fetched(repo_id, issues, prs),
            Msg::PrDetail {
                repo_id,
                number,
                result,
            } => self.mutate(|s| {
                s.pr_details.insert(
                    (repo_id, number),
                    match result {
                        Ok(d) => Loadable::Ready(d),
                        Err(e) => Loadable::Failed(e),
                    },
                );
            }),
            Msg::GithubWriteDone { repo_id, op, result } => self.on_github_write_done(repo_id, op, result),
            Msg::KillIfAlive { session, generation } => {
                if let Some(live) = self.live.get_mut(&session).filter(|l| l.generation == generation) {
                    live.proc.kill();
                }
            }
        }
    }

    fn command(&mut self, cmd: Command) {
        match cmd {
            Command::AddRepo { path, project_id } => self.add_repo(path, project_id),
            Command::RemoveRepo(id) => self.remove_repo(id),
            Command::RefreshRepo(id) => {
                self.inspect_repo(id);
                self.refresh_github(Some(id));
            }
            Command::SetRepoProject { repo_id, project_id } => self.set_repo_project(repo_id, project_id),
            Command::AddProject(name) => self.add_project(name),
            Command::DeleteProject(id) => self.delete_project(id),
            Command::RemoveWorktree { repo_id, path, force } => self.remove_worktree(repo_id, path, force),

            Command::CreateTask(t) => {
                self.create_task(t);
            }
            Command::UpdateTask {
                id,
                title,
                description,
                workflow,
                priority,
                repo_id,
            } => self.update_task_fields(id, title, description, workflow, priority, repo_id),
            Command::ApproveTask(id) => self.approve_task(id),
            Command::PauseTask(id) => self.pause_task(id),
            Command::ResumeTask(id) => self.resume_task(id),
            Command::CancelTask(id) => self.cancel_task(id),
            Command::RetryTask(id) => self.retry_task(id),
            Command::DeleteTask(id) => self.delete_task(id),
            Command::MoveTask { id, to_index } => self.move_task(id, to_index),
            Command::SetPriority { id, priority } => self.set_priority(id, priority),
            Command::AddDependency { task, depends_on } => self.add_dependency(task, depends_on),
            Command::RemoveDependency { task, depends_on } => self.remove_dependency(task, depends_on),
            Command::AssignTask { id, session } => self.assign_task(id, session),
            Command::LoadTaskEvents(id) => {
                if let Some(ev) = self.db(self.store.task_events(id)) {
                    self.mutate(|s| {
                        s.task_events.insert(id, ev);
                    });
                }
            }

            Command::StartSession {
                repo_id,
                title,
                prompt,
                workflow,
                use_worktree,
            } => self.start_adhoc_session(repo_id, title, prompt, workflow, use_worktree),
            Command::SendMessage { session, text } => self.send_message(&session, text),
            Command::StopSession(id) => self.stop_session(&id, sessions::StopReason::User),
            Command::LoadTranscript(id) => {
                if let Some(entries) = self.db(self.store.transcript(&id, sessions::TRANSCRIPT_CAP)) {
                    self.mutate(|s| {
                        s.transcripts.insert(id, entries);
                    });
                }
            }
            Command::Answer { question_id, answer } => self.answer(question_id, answer),

            Command::AddRule {
                scope,
                repo_id,
                workflow,
                name,
                body,
            } => {
                if let Some(rule) =
                    self.db(self
                        .store
                        .insert_rule(scope, repo_id, workflow.as_deref(), &name, &body, "Created"))
                {
                    self.mutate(|s| s.rules.push(rule));
                }
            }
            Command::SaveRule {
                id,
                name,
                enabled,
                body,
                note,
            } => self.save_rule(id, name, enabled, body, note),
            Command::DeleteRule(id) => {
                if self.db(self.store.delete_rule(id)).is_some() {
                    self.mutate(|s| s.rules.retain(|r| r.id != id));
                }
            }
            Command::LoadRuleVersions(id) => {
                if let Some(v) = self.db(self.store.rule_versions(id)) {
                    self.mutate(|s| {
                        s.rule_versions.insert(id, v);
                    });
                }
            }
            Command::ImportRepoRules(repo_id) => self.import_repo_rules(repo_id),
            Command::ImportRuleFile {
                path,
                scope,
                repo_id,
                workflow,
            } => self.import_rule_file(&path, scope, repo_id, workflow),
            Command::AddWorkflow { key, name, description } => self.add_workflow(key, name, description),

            Command::RefreshGithub(repo) => self.refresh_github(repo),
            Command::LoadPrDetail { repo_id, number } => self.load_pr_detail(repo_id, number),
            Command::ImportFromGithub {
                repo_id,
                number,
                is_pr,
                workflow,
                start_now,
            } => self.import_from_github(repo_id, number, is_pr, workflow, start_now),
            Command::GithubWrite { repo_id, op } => self.github_write(repo_id, op),

            Command::UpdateSettings(settings) => {
                if self.db(self.store.save_settings(&settings)).is_some() {
                    self.mutate(|s| s.settings = settings);
                    self.schedule();
                }
            }
            Command::SetSchedulerPaused(paused) => {
                let mut settings = self.state.read().settings.clone();
                settings.scheduler_paused = paused;
                if self.db(self.store.save_settings(&settings)).is_some() {
                    self.mutate(|s| s.settings = settings);
                    let msg = if paused {
                        "Queue paused: no new tasks will start"
                    } else {
                        "Queue resumed"
                    };
                    self.log(ActivityKind::Manual, Level::Info, msg, Refs::default());
                    self.schedule();
                }
            }
        }
    }

    fn tick(&mut self) {
        self.ticks += 1;
        self.schedule();
        self.check_live_sessions();
        if self.ticks.is_multiple_of(2) {
            self.sample_resources();
        }
        if self.ticks.is_multiple_of(30) {
            self.auto_refresh_github();
        }
    }

    // ----- shared helpers ---------------------------------------------------------------

    pub(crate) fn mutate<R>(&mut self, f: impl FnOnce(&mut AppState) -> R) -> R {
        self.dirty = true;
        f(&mut self.state.write())
    }

    pub(crate) fn settings(&self) -> Settings {
        self.state.read().settings.clone()
    }

    /// Unwraps a store result; failures are logged (in memory, since the DB just failed).
    pub(crate) fn db<T>(&mut self, r: Result<T>) -> Option<T> {
        match r {
            Ok(v) => Some(v),
            Err(e) => {
                tracing::error!("database error: {e:#}");
                let a = Activity {
                    id: 0,
                    at: now_ms(),
                    kind: ActivityKind::Error,
                    level: Level::Error,
                    message: format!("Database error: {e:#}"),
                    session_id: None,
                    task_id: None,
                    repo_id: None,
                };
                self.mutate(|s| s.activity.insert(0, a));
                None
            }
        }
    }

    pub(crate) fn log(&mut self, kind: ActivityKind, level: Level, message: impl Into<String>, refs: Refs) {
        let mut a = Activity {
            id: 0,
            at: now_ms(),
            kind,
            level,
            message: message.into(),
            session_id: refs.session,
            task_id: refs.task,
            repo_id: refs.repo,
        };
        if let Ok(id) = self.store.insert_activity(&a) {
            a.id = id;
        }
        self.mutate(|s| {
            s.activity.insert(0, a);
            s.activity.truncate(1000);
        });
    }

    /// Native Windows notification, if enabled.
    pub(crate) fn notify(&self, title: &str, body: &str) {
        if self.state.read().settings.notifications {
            notify::show(title.to_string(), body.to_string());
        }
    }

    pub(crate) fn audit(&mut self, repo_id: Option<Id>, actor: &str, log: &[cp_git::GitRun]) {
        for run in log {
            let entry = GitAudit {
                id: 0,
                at: now_ms(),
                repo_id,
                actor: actor.to_string(),
                command: run.command_line(),
                cwd: run.cwd.to_string_lossy().into_owned(),
                exit_code: run.code,
                output: truncate(&run.output(), 4000),
            };
            self.push_audit(entry);
        }
    }

    pub(crate) fn push_audit(&mut self, mut entry: GitAudit) {
        if let Some(id) = self.db(self.store.insert_git_audit(&entry)) {
            entry.id = id;
        }
        self.mutate(|s| {
            s.git_audit.insert(0, entry);
            s.git_audit.truncate(500);
        });
    }

    pub(crate) fn claude_program(&self) -> PathBuf {
        let path = self.state.read().settings.claude_path.trim().to_string();
        if path.is_empty() {
            PathBuf::from("claude")
        } else {
            PathBuf::from(path)
        }
    }

    pub(crate) fn check_environment(&self) {
        let claude = self.claude_program();
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let env = EnvStatus {
                claude: Some(cp_claude::cli_version(&claude)),
                gh: Some(cp_github::auth_status()),
                git: Some(cp_git::version().map_err(|e| e.to_string())),
            };
            let _ = tx.send(Msg::Env(env));
        });
    }

    fn sample_resources(&mut self) {
        let Some(monitor) = self.monitor.clone() else {
            return;
        };
        if self.sampling {
            return;
        }
        self.sampling = true;
        let roots: Vec<u32> = self.live.values().filter_map(|l| l.proc.pid()).collect();
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let sample = monitor.lock().sample(&roots);
            let _ = tx.send(Msg::Resources(sample));
        });
    }

    fn on_resources(&mut self, sample: cp_monitor::Sample) {
        self.sampling = false;
        let pid_to_session: HashMap<u32, String> = self
            .live
            .iter()
            .filter_map(|(id, l)| l.proc.pid().map(|p| (p, id.clone())))
            .collect();
        self.mutate(|s| {
            let r = &mut s.resources;
            r.available = true;
            r.cpu = sample.cpu;
            r.mem_used = sample.mem_used;
            r.mem_total = sample.mem_total;
            r.cores = sample.cores;
            r.per_session = sample
                .per_root
                .iter()
                .filter_map(|(pid, stat)| pid_to_session.get(pid).map(|sid| (sid.clone(), *stat)))
                .collect();
            let agents_cpu = sample.per_root.values().map(|p| p.cpu).sum::<f32>() / sample.cores as f32 + 0.0;
            r.history.push_back(ResourcePoint {
                at: now_ms(),
                cpu: sample.cpu,
                mem: r.mem_fraction(),
                agents_cpu: agents_cpu.min(100.0),
            });
            while r.history.len() > Resources::HISTORY {
                r.history.pop_front();
            }
        });
    }
}
