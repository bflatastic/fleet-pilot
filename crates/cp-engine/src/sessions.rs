//! Claude Code session lifecycle: launch, stream handling, questions, stop, resume.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use cp_claude::protocol::{self, Block, Incoming, PermissionRequest, TurnResult};
use cp_claude::{ClaudeProcess, ProcessEvent, SessionMode, SpawnConfig};
use cp_core::*;

use crate::{Answer, Engine, Msg, Refs, prompt};

pub(crate) const TRANSCRIPT_CAP: usize = 3000;
const STDERR_TAIL: usize = 30;
const TOOL_RESULT_MAX: usize = 4000;

/// Passed to every session via `--settings`. Merging is the developer's call, and destructive
/// git operations go through the Questions inbox instead of running unattended.
const GIT_GUARD: &str = r#"{
  "permissions": {
    "deny": [
      "Bash(gh pr merge:*)", "PowerShell(gh pr merge:*)",
      "Bash(git push origin main:*)", "Bash(git push origin master:*)",
      "PowerShell(git push origin main:*)", "PowerShell(git push origin master:*)"
    ],
    "ask": [
      "Bash(git push --force:*)", "Bash(git push -f:*)", "Bash(git push --force-with-lease:*)",
      "Bash(git reset --hard:*)", "Bash(git clean:*)", "Bash(git branch -D:*)", "Bash(git branch --delete:*)",
      "Bash(git checkout -- :*)", "Bash(git restore:*)", "Bash(git stash drop:*)", "Bash(git stash clear:*)",
      "Bash(git rebase:*)", "Bash(git merge:*)", "Bash(git worktree remove:*)", "Bash(git checkout main:*)",
      "PowerShell(git push --force:*)", "PowerShell(git push -f:*)", "PowerShell(git reset --hard:*)",
      "PowerShell(git clean:*)", "PowerShell(git branch -D:*)", "PowerShell(git rebase:*)", "PowerShell(git merge:*)"
    ]
  }
}"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StopReason {
    /// Stopped from the Sessions page; the task pauses and can be resumed.
    User,
    Pause,
    Cancel,
    TimeLimit,
}

/// Runtime bookkeeping for a session whose CLI process is running.
pub(crate) struct Live {
    pub proc: ClaudeProcess,
    pub generation: u64,
    /// Control request id -> question id.
    pending: HashMap<String, Id>,
    segment: Option<(Id, String, SegmentState)>,
    base_cost: f64,
    base_in: i64,
    base_out: i64,
    base_turns: i64,
    stop: Option<StopReason>,
    /// `Some(ok)` once a turn result arrived.
    turn_ok: Option<bool>,
    last_result: Option<String>,
    /// User messages written to stdin that have not produced a result yet.
    unanswered: usize,
    started: Millis,
    stderr: VecDeque<String>,
    /// tool_use id -> (tool name, shell command).
    tools: HashMap<String, (String, Option<String>)>,
}

pub(crate) struct LaunchSpec {
    pub session_id: String,
    pub resume: bool,
    pub task_id: Option<Id>,
    pub repo_id: Option<Id>,
    pub cwd: String,
    pub title: String,
    pub message: String,
    pub workflow: Option<String>,
    pub branch: Option<String>,
}

/// Commands whose result is worth a "build result" activity entry.
pub(crate) fn is_build_command(cmd: &str) -> bool {
    const PATTERNS: &[&str] = &[
        "cargo build",
        "cargo test",
        "cargo check",
        "cargo clippy",
        "cargo nextest",
        "npm run build",
        "npm test",
        "npm run test",
        "pnpm build",
        "pnpm test",
        "pnpm run build",
        "pnpm run test",
        "yarn build",
        "yarn test",
        "go build",
        "go test",
        "pytest",
        "dotnet build",
        "dotnet test",
        "gradle",
        "mvn ",
        "make ",
        "nx run",
    ];
    let c = cmd.trim_start();
    PATTERNS.iter().any(|p| c.contains(p))
}

impl Engine {
    fn refs_for(&self, sid: &str) -> Refs {
        let s = self.state.read();
        let session = s.session(sid);
        Refs {
            session: Some(sid.to_string()),
            task: session.and_then(|x| x.task_id),
            repo: session.and_then(|x| x.repo_id),
        }
    }

    pub(crate) fn launch(&mut self, spec: LaunchSpec) -> Result<(), String> {
        let settings = self.settings();
        let (task, repo, rules, existing, data_dir, has_transcript) = {
            let s = self.state.read();
            (
                s.task(spec.task_id).cloned(),
                s.repo(spec.repo_id).cloned(),
                s.rules.clone(),
                s.session(&spec.session_id).cloned(),
                s.data_dir.clone(),
                s.transcripts.contains_key(&spec.session_id),
            )
        };
        if !Path::new(&spec.cwd).is_dir() {
            return Err(format!("working directory {} does not exist", spec.cwd));
        }
        if self.live.contains_key(&spec.session_id) {
            return Err("session is already running".into());
        }

        // On resume Claude Code reuses its recorded system prompt, so keep the original record.
        let (instructions, rules_used) = match (&existing, spec.resume) {
            (Some(e), true) => (e.instructions.clone(), e.rules_used.clone()),
            _ => {
                let vars = prompt::vars(
                    task.as_ref(),
                    repo.as_ref(),
                    spec.branch.as_deref(),
                    &spec.cwd,
                    spec.workflow.as_deref(),
                );
                let applicable = rules::applicable(&rules, spec.repo_id, spec.workflow.as_deref());
                let composed = rules::compose(&applicable, &vars);
                (composed.text, composed.used)
            }
        };
        let dir = data_dir.join("sessions").join(&spec.session_id);
        std::fs::create_dir_all(&dir).map_err(|e| format!("creating {}: {e}", dir.display()))?;
        let settings_file = dir.join("settings.json");
        std::fs::write(&settings_file, GIT_GUARD).map_err(|e| format!("writing session settings: {e}"))?;
        let prompt_file = if instructions.trim().is_empty() {
            None
        } else {
            let f = dir.join("instructions.md");
            std::fs::write(&f, &instructions).map_err(|e| format!("writing session instructions: {e}"))?;
            Some(f)
        };

        let mode = if spec.resume {
            SessionMode::Resume(spec.session_id.clone())
        } else {
            SessionMode::New(spec.session_id.clone())
        };
        let mut cfg = SpawnConfig::new(&spec.cwd, mode);
        cfg.program = self.claude_program();
        cfg.model = Some(settings.model.clone());
        cfg.permission_mode = Some(settings.permission_mode.clone());
        cfg.effort = Some(settings.effort.clone());
        cfg.append_system_prompt_file = prompt_file;
        cfg.settings_file = Some(settings_file);
        cfg.max_budget_usd = Some(settings.max_budget_usd);
        cfg.low_priority = settings.low_priority_agents;
        if settings.build_jobs > 0 {
            cfg.env
                .push(("CARGO_BUILD_JOBS".into(), settings.build_jobs.to_string()));
        }

        self.generation += 1;
        let generation = self.generation;
        let tx = self.tx.clone();
        let sid = spec.session_id.clone();
        let sink: cp_claude::process::EventSink = Arc::new(move |event| {
            let _ = tx.send(Msg::Proc {
                session: sid.clone(),
                generation,
                event,
            });
        });
        let proc = ClaudeProcess::spawn(&cfg, sink).map_err(|e| format!("{e:#}"))?;
        proc.send(protocol::initialize(&format!("init-{generation}")));
        proc.send(protocol::user_message(&spec.message));

        let now = now_ms();
        let session = match existing {
            Some(mut e) => {
                e.status = SessionStatus::Starting;
                e.ended_at = None;
                e.error = None;
                e.pid = proc.pid();
                e.last_activity = now;
                e.task_id = spec.task_id.or(e.task_id);
                e
            }
            None => Session {
                id: spec.session_id.clone(),
                task_id: spec.task_id,
                repo_id: spec.repo_id,
                title: spec.title.clone(),
                cwd: spec.cwd.clone(),
                model: if settings.model.is_empty() {
                    "default".into()
                } else {
                    settings.model.clone()
                },
                status: SessionStatus::Starting,
                started_at: now,
                ended_at: None,
                last_activity: now,
                cost_usd: 0.0,
                input_tokens: 0,
                output_tokens: 0,
                turns: 0,
                instructions,
                rules_used,
                pid: proc.pid(),
                error: None,
            },
        };
        self.live.insert(
            spec.session_id.clone(),
            Live {
                proc,
                generation,
                pending: HashMap::new(),
                segment: None,
                base_cost: session.cost_usd,
                base_in: session.input_tokens,
                base_out: session.output_tokens,
                base_turns: session.turns,
                stop: None,
                turn_ok: None,
                last_result: None,
                unanswered: 1,
                started: now,
                stderr: VecDeque::new(),
                tools: HashMap::new(),
            },
        );
        self.save_session(session);
        // Live sessions keep their transcript in memory; load history first when resuming.
        let history = if has_transcript {
            None
        } else {
            Some(
                self.db(self.store.transcript(&spec.session_id, TRANSCRIPT_CAP))
                    .unwrap_or_default(),
            )
        };
        if let Some(h) = history {
            self.mutate(|s| {
                s.transcripts.insert(spec.session_id.clone(), h);
            });
        }
        self.add_entry(&spec.session_id, EntryKind::User, None, spec.message.clone(), false);
        self.set_segment(&spec.session_id, "Starting", SegmentState::Running);
        let verb = if spec.resume { "resumed" } else { "started" };
        let refs = self.refs_for(&spec.session_id);
        self.log(
            ActivityKind::Session,
            Level::Info,
            format!("Session {verb}: {}", spec.title),
            refs,
        );
        Ok(())
    }

    pub(crate) fn save_session(&mut self, session: Session) {
        self.db(self.store.upsert_session(&session));
        self.mutate(|s| match s.sessions.iter_mut().find(|x| x.id == session.id) {
            Some(existing) => *existing = session,
            None => s.sessions.insert(0, session),
        });
    }

    /// Applies `f` to a session in state and persists the result.
    fn update_session(&mut self, sid: &str, f: impl FnOnce(&mut Session)) -> Option<Session> {
        let updated = self.mutate(|s| {
            let session = s.sessions.iter_mut().find(|x| x.id == sid)?;
            f(session);
            Some(session.clone())
        })?;
        self.db(self.store.upsert_session(&updated));
        Some(updated)
    }

    fn add_entry(&mut self, sid: &str, kind: EntryKind, tool: Option<String>, text: String, is_error: bool) {
        let mut e = TranscriptEntry {
            id: 0,
            session_id: sid.to_string(),
            at: now_ms(),
            kind,
            tool,
            text,
            is_error,
        };
        if let Some(id) = self.db(self.store.add_transcript(&e)) {
            e.id = id;
        }
        self.mutate(|s| {
            if let Some(v) = s.transcripts.get_mut(sid) {
                v.push(e);
                if v.len() > TRANSCRIPT_CAP {
                    v.drain(..v.len() - TRANSCRIPT_CAP);
                }
            }
        });
    }

    /// Switches the session's current timeline segment (no-op when unchanged).
    fn set_segment(&mut self, sid: &str, label: &str, state: SegmentState) {
        let Some(live) = self.live.get_mut(sid) else {
            return;
        };
        if live
            .segment
            .as_ref()
            .is_some_and(|(_, l, st)| l == label && *st == state)
        {
            return;
        }
        let previous = live.segment.take();
        let now = now_ms();
        if let Some((id, _, st)) = previous {
            self.close_segment(id, now, st);
        }
        let task_id = self.state.read().session(sid).and_then(|s| s.task_id);
        let mut seg = Segment {
            id: 0,
            session_id: sid.to_string(),
            task_id,
            label: label.to_string(),
            state,
            start: now,
            end: None,
        };
        let Some(id) = self.db(self.store.insert_segment(&seg)) else {
            return;
        };
        seg.id = id;
        self.mutate(|s| s.segments.push(seg));
        if let Some(live) = self.live.get_mut(sid) {
            live.segment = Some((id, label.to_string(), state));
        }
    }

    fn close_segment(&mut self, id: Id, end: Millis, state: SegmentState) {
        self.db(self.store.close_segment(id, end, state));
        self.mutate(|s| {
            if let Some(seg) = s.segments.iter_mut().rev().find(|x| x.id == id) {
                seg.end = Some(end);
                seg.state = state;
            }
        });
    }

    pub(crate) fn on_process_event(&mut self, sid: &str, generation: u64, event: ProcessEvent) {
        if self.live.get(sid).is_none_or(|l| l.generation != generation) {
            return;
        }
        match event {
            ProcessEvent::Message(msg) => self.on_message(sid, msg),
            ProcessEvent::Unparsed(line) => {
                tracing::debug!(session = sid, "unparsed CLI output: {line}")
            }
            ProcessEvent::Stderr(line) => {
                if let Some(live) = self.live.get_mut(sid) {
                    live.stderr.push_back(line);
                    if live.stderr.len() > STDERR_TAIL {
                        live.stderr.pop_front();
                    }
                }
            }
            ProcessEvent::Exited(code) => self.on_exit(sid, code),
        }
    }

    fn on_message(&mut self, sid: &str, msg: Incoming) {
        let now = now_ms();
        self.mutate(|s| {
            s.stalled.remove(sid);
            if let Some(session) = s.sessions.iter_mut().find(|x| x.id == sid) {
                session.last_activity = now;
                if session.status == SessionStatus::Starting {
                    session.status = SessionStatus::Working;
                }
            }
        });
        match msg {
            Incoming::Init { model, .. } => {
                if !model.is_empty() {
                    self.update_session(sid, |s| s.model = model);
                }
                self.set_segment(sid, "Thinking", SegmentState::Running);
            }
            Incoming::Assistant { blocks, subagent } => {
                for block in blocks {
                    self.on_block(sid, block, subagent);
                }
            }
            Incoming::ToolResults(results) => {
                for r in results {
                    let tool = self.live.get(sid).and_then(|l| l.tools.get(&r.tool_use_id).cloned());
                    if let Some((_, Some(cmd))) = &tool
                        && is_build_command(cmd)
                    {
                        let level = if r.is_error { Level::Error } else { Level::Success };
                        let outcome = if r.is_error { "failed" } else { "passed" };
                        let refs = self.refs_for(sid);
                        self.log(
                            ActivityKind::Build,
                            level,
                            format!("`{}` {outcome}", truncate(cmd, 80)),
                            refs,
                        );
                    }
                    self.add_entry(
                        sid,
                        EntryKind::ToolResult,
                        tool.map(|t| t.0),
                        truncate(&r.content, TOOL_RESULT_MAX),
                        r.is_error,
                    );
                }
            }
            Incoming::Permission(req) => self.on_permission(sid, req),
            Incoming::OtherControlRequest { request_id, subtype } => {
                if let Some(live) = self.live.get(sid) {
                    live.proc.send(protocol::control_error(
                        &request_id,
                        &format!("Craft Pilot does not handle `{subtype}` requests"),
                    ));
                }
            }
            Incoming::Result(r) => self.on_result(sid, r),
            Incoming::Status { subtype, detail } if subtype == "permission_denied" => {
                let text = detail.unwrap_or_else(|| "A tool call was denied by a permission rule".into());
                self.add_entry(sid, EntryKind::Error, None, text, true);
            }
            Incoming::Status { .. } | Incoming::Other { .. } => {}
        }
    }

    fn on_block(&mut self, sid: &str, block: Block, subagent: bool) {
        let prefix = if subagent { "↳ " } else { "" };
        match block {
            Block::Text(t) if !t.trim().is_empty() => {
                self.add_entry(sid, EntryKind::Assistant, None, format!("{prefix}{t}"), false);
                if !subagent {
                    self.set_segment(sid, "Responding", SegmentState::Running);
                }
            }
            Block::Thinking(_) if !subagent => self.set_segment(sid, "Thinking", SegmentState::Running),
            Block::ToolUse { id, name, input } => {
                let summary = protocol::summarize_tool(&name, &input);
                let command = protocol::shell_command(&name, &input);
                if let Some(cmd) = command.as_ref().filter(|c| cp_git::is_git_command(c)) {
                    let (repo_id, cwd) = {
                        let s = self.state.read();
                        let session = s.session(sid);
                        (
                            session.and_then(|x| x.repo_id),
                            session.map(|x| x.cwd.clone()).unwrap_or_default(),
                        )
                    };
                    let entry = GitAudit {
                        id: 0,
                        at: now_ms(),
                        repo_id,
                        actor: format!("agent:{}", &sid[..8.min(sid.len())]),
                        command: cmd.clone(),
                        cwd,
                        exit_code: None,
                        output: String::new(),
                    };
                    self.push_audit(entry);
                }
                if let Some(live) = self.live.get_mut(sid) {
                    live.tools.insert(id, (name.clone(), command));
                }
                self.add_entry(sid, EntryKind::ToolUse, Some(name), format!("{prefix}{summary}"), false);
                if !subagent {
                    self.set_segment(sid, &truncate(&summary, 48), SegmentState::Running);
                }
            }
            _ => {}
        }
    }

    fn on_permission(&mut self, sid: &str, req: PermissionRequest) {
        let (task_id, repo_id, title) = {
            let s = self.state.read();
            let session = s.session(sid);
            (
                session.and_then(|x| x.task_id),
                session.and_then(|x| x.repo_id),
                session.map(|x| x.title.clone()).unwrap_or_default(),
            )
        };
        let kind = match req.tool_name.as_str() {
            "AskUserQuestion" => QuestionKind::Question,
            "ExitPlanMode" => QuestionKind::Plan,
            _ => QuestionKind::Permission,
        };
        let summary = protocol::summarize_tool(&req.tool_name, &req.input);
        let context = match kind {
            QuestionKind::Question => String::new(),
            QuestionKind::Plan => req
                .input
                .get("plan")
                .and_then(|p| p.as_str())
                .unwrap_or_default()
                .to_string(),
            QuestionKind::Permission => {
                let pretty = serde_json::to_string_pretty(&req.input).unwrap_or_default();
                let mut c = req.description.clone().unwrap_or_default();
                if !c.is_empty() {
                    c.push_str("\n\n");
                }
                c.push_str(&truncate(&pretty, 3000));
                c
            }
        };
        let mut q = Question {
            id: 0,
            session_id: sid.to_string(),
            task_id,
            repo_id,
            kind,
            tool_name: req.tool_name.clone(),
            request_id: req.request_id.clone(),
            input: req.input.clone(),
            context,
            created_at: now_ms(),
            status: QuestionStatus::Pending,
            answer: None,
            resolved_at: None,
        };
        let Some(id) = self.db(self.store.insert_question(&q)) else {
            // Without a stored question nobody could answer it; reject so the session is not stuck.
            if let Some(live) = self.live.get(sid) {
                live.proc.send(protocol::deny(
                    &req.request_id,
                    "Craft Pilot could not record this request.",
                ));
            }
            return;
        };
        q.id = id;
        self.mutate(|s| s.questions.insert(0, q));
        if let Some(live) = self.live.get_mut(sid) {
            live.pending.insert(req.request_id, id);
        }
        self.update_session(sid, |s| s.status = SessionStatus::Waiting);
        let label = match kind {
            QuestionKind::Question => "Waiting: question".to_string(),
            QuestionKind::Plan => "Waiting: plan approval".to_string(),
            QuestionKind::Permission => format!("Waiting: {}", req.tool_name),
        };
        self.set_segment(sid, &label, SegmentState::Blocked);
        if let Some(tid) = task_id {
            self.set_task_status(tid, TaskStatus::Blocked, "Waiting for input");
        }
        let what = match kind {
            QuestionKind::Question => "has a question".to_string(),
            QuestionKind::Plan => "wants a plan approved".to_string(),
            QuestionKind::Permission => format!("asks to run {summary}"),
        };
        let refs = self.refs_for(sid);
        self.log(ActivityKind::Question, Level::Warning, format!("{title} {what}"), refs);
        self.notify("Claude needs your input", &format!("{title} {}", truncate(&what, 120)));
    }

    pub(crate) fn answer(&mut self, question_id: Id, answer: Answer) {
        let Some(q) = self
            .state
            .read()
            .questions
            .iter()
            .find(|q| q.id == question_id && q.status == QuestionStatus::Pending)
            .cloned()
        else {
            return;
        };
        let line = match &answer {
            Answer::Allow => protocol::allow(&q.request_id, q.input.clone()),
            Answer::Deny(msg) => {
                let msg = if msg.trim().is_empty() {
                    "The developer declined this action."
                } else {
                    msg.trim()
                };
                protocol::deny(&q.request_id, msg)
            }
            Answer::Choices(pairs) => protocol::allow(&q.request_id, protocol::with_answers(&q.input, pairs)),
        };
        let delivered = self.live.get_mut(&q.session_id).and_then(|live| {
            live.pending.remove(&q.request_id)?;
            live.proc.send(line);
            Some(live.pending.is_empty())
        });
        let now = now_ms();
        let Some(all_answered) = delivered else {
            self.resolve_question(q.id, QuestionStatus::Expired, None, now);
            self.log(
                ActivityKind::Question,
                Level::Warning,
                "That session has ended; the answer could not be delivered",
                Refs::default(),
            );
            return;
        };
        let text = match &answer {
            Answer::Allow => "Allowed".to_string(),
            Answer::Deny(m) if m.trim().is_empty() => "Denied".to_string(),
            Answer::Deny(m) => format!("Denied: {}", m.trim()),
            Answer::Choices(pairs) => pairs
                .iter()
                .map(|(q, a)| format!("{q} → {a}"))
                .collect::<Vec<_>>()
                .join("\n"),
        };
        self.resolve_question(q.id, QuestionStatus::Answered, Some(text.clone()), now);
        if all_answered {
            self.update_session(&q.session_id, |s| s.status = SessionStatus::Working);
            self.set_segment(&q.session_id, "Continuing", SegmentState::Running);
            if let Some(tid) = q.task_id {
                self.set_task_status(tid, TaskStatus::Running, "Input received");
            }
        }
        let refs = self.refs_for(&q.session_id);
        self.log(
            ActivityKind::Decision,
            Level::Info,
            format!("{}: {}", q.kind, truncate(&text, 140)),
            refs,
        );
    }

    fn resolve_question(&mut self, id: Id, status: QuestionStatus, answer: Option<String>, at: Millis) {
        let updated = self.mutate(|s| {
            let q = s.questions.iter_mut().find(|q| q.id == id)?;
            q.status = status;
            q.answer = answer;
            q.resolved_at = Some(at);
            Some(q.clone())
        });
        if let Some(q) = updated {
            self.db(self.store.update_question(&q));
        }
    }

    fn on_result(&mut self, sid: &str, r: TurnResult) {
        let Some(live) = self.live.get_mut(sid) else {
            return;
        };
        live.unanswered = live.unanswered.saturating_sub(1);
        live.turn_ok = Some(!r.is_error);
        live.last_result = r.result.clone();
        let (cost, tin, tout, turns) = (
            live.base_cost + r.total_cost_usd,
            live.base_in + r.input_tokens,
            live.base_out + r.output_tokens,
            live.base_turns + r.num_turns,
        );
        if live.unanswered == 0 && live.pending.is_empty() {
            // One turn per process: EOF lets the CLI exit cleanly; follow-ups resume the session.
            live.proc.close_stdin();
        }
        let session = self.update_session(sid, |s| {
            s.cost_usd = cost;
            s.input_tokens = tin;
            s.output_tokens = tout;
            s.turns = turns;
            s.last_activity = now_ms();
        });
        let text = match (&r.result, r.is_error) {
            (Some(t), _) if !t.trim().is_empty() => t.clone(),
            (_, true) => format!("Turn ended with an error ({})", r.subtype),
            _ => "Turn finished".into(),
        };
        self.add_entry(sid, EntryKind::Result, None, text, r.is_error);
        if let Some(tid) = session.and_then(|s| s.task_id)
            && let Some(result) = r.result.filter(|t| !t.trim().is_empty())
        {
            self.update_task(tid, |t| t.result = Some(result));
        }
    }

    fn on_exit(&mut self, sid: &str, code: Option<i32>) {
        let Some(live) = self.live.remove(sid) else {
            return;
        };
        let now = now_ms();
        let pending: Vec<Id> = live.pending.values().copied().collect();
        for qid in pending {
            self.resolve_question(qid, QuestionStatus::Expired, None, now);
        }
        let stderr = live
            .stderr
            .iter()
            .rev()
            .take(6)
            .rev()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        let (status, seg_state, task_status, error) = match (live.stop, live.turn_ok) {
            (Some(StopReason::Pause | StopReason::User), _) => {
                (SessionStatus::Stopped, SegmentState::Paused, TaskStatus::Paused, None)
            }
            (Some(StopReason::Cancel), _) => (
                SessionStatus::Stopped,
                SegmentState::Paused,
                TaskStatus::Cancelled,
                None,
            ),
            (Some(StopReason::TimeLimit), _) => (
                SessionStatus::Failed,
                SegmentState::Failed,
                TaskStatus::Failed,
                Some("Session exceeded the configured time limit".to_string()),
            ),
            (None, Some(true)) => (
                SessionStatus::Ended,
                SegmentState::Completed,
                TaskStatus::Completed,
                None,
            ),
            (None, Some(false)) => (
                SessionStatus::Failed,
                SegmentState::Failed,
                TaskStatus::Failed,
                Some(
                    live.last_result
                        .clone()
                        .filter(|t| !t.is_empty())
                        .unwrap_or_else(|| "The turn ended with an error".into()),
                ),
            ),
            (None, None) => {
                let mut msg = format!(
                    "Claude Code exited before finishing (exit code {})",
                    code.map_or("unknown".into(), |c| c.to_string())
                );
                if !stderr.is_empty() {
                    msg.push_str(&format!(":\n{stderr}"));
                }
                (
                    SessionStatus::Failed,
                    SegmentState::Failed,
                    TaskStatus::Failed,
                    Some(msg),
                )
            }
        };
        if let Some((id, _, _)) = live.segment {
            self.close_segment(id, now, seg_state);
        }
        if let Some(e) = &error {
            self.add_entry(sid, EntryKind::Error, None, e.clone(), true);
        }
        let session = self.update_session(sid, |s| {
            s.status = status;
            s.ended_at = Some(now);
            s.error = error.clone();
            s.pid = None;
        });
        self.mutate(|s| {
            s.stalled.remove(sid);
            s.resources.per_session.remove(sid);
        });
        let Some(session) = session else { return };
        let refs = self.refs_for(sid);

        // Only a session that currently owns its task decides the task's outcome; follow-up
        // conversations on a finished task leave it alone.
        let owns_task = session
            .task_id
            .and_then(|tid| self.state.read().task(Some(tid)).map(|t| t.status.is_active()))
            .unwrap_or(false);
        if let (true, Some(tid)) = (owns_task, session.task_id) {
            let note = error.clone().unwrap_or_else(|| status.label().to_string());
            self.set_task_status(tid, task_status, &truncate(&note, 300));
            if let Some(e) = &error {
                self.update_task(tid, |t| t.error = Some(e.clone()));
            }
        }
        match status {
            SessionStatus::Ended => {
                self.log(
                    ActivityKind::Session,
                    Level::Success,
                    format!("Session finished: {}", session.title),
                    refs,
                );
                if session.task_id.is_some() {
                    self.notify("Task finished", &session.title);
                }
            }
            SessionStatus::Failed => {
                let e = error.unwrap_or_default();
                self.log(
                    ActivityKind::Session,
                    Level::Error,
                    format!("Session failed: {} — {}", session.title, truncate(&e, 200)),
                    refs,
                );
                self.notify("Session failed", &format!("{}: {}", session.title, truncate(&e, 120)));
            }
            _ => self.log(
                ActivityKind::Session,
                Level::Info,
                format!("Session stopped: {}", session.title),
                refs,
            ),
        }
        self.schedule();
    }

    /// Stops a live session gracefully (interrupt + EOF), killing it if it has not exited after 5 s.
    pub(crate) fn stop_session(&mut self, sid: &str, reason: StopReason) {
        let Some(live) = self.live.get_mut(sid) else {
            return;
        };
        live.stop = Some(reason);
        live.proc
            .send(protocol::interrupt(&format!("stop-{}", live.generation)));
        live.proc.close_stdin();
        let (generation, tx, session) = (live.generation, self.tx.clone(), sid.to_string());
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let _ = tx.send(Msg::KillIfAlive { session, generation });
        });
        if reason == StopReason::User {
            let refs = self.refs_for(sid);
            self.log(ActivityKind::Manual, Level::Info, "Stopped a session", refs);
        }
    }

    /// Sends a follow-up instruction, resuming the Claude conversation if its process has ended.
    pub(crate) fn send_message(&mut self, sid: &str, text: String) {
        if text.trim().is_empty() {
            return;
        }
        if let Some(live) = self.live.get_mut(sid) {
            if live.proc.stdin_open() {
                live.proc.send(protocol::user_message(&text));
                live.unanswered += 1;
                self.add_entry(sid, EntryKind::User, None, text, false);
            } else {
                self.log(
                    ActivityKind::Session,
                    Level::Warning,
                    "That session is finishing its turn; send again in a moment",
                    Refs::default(),
                );
            }
            return;
        }
        let Some(session) = self.state.read().session(sid).cloned() else {
            return;
        };
        let spec = LaunchSpec {
            session_id: session.id.clone(),
            resume: true,
            task_id: session.task_id,
            repo_id: session.repo_id,
            cwd: session.cwd.clone(),
            title: session.title.clone(),
            message: text,
            workflow: None,
            branch: None,
        };
        if let Err(e) = self.launch(spec) {
            self.log(
                ActivityKind::Error,
                Level::Error,
                format!("Could not resume {}: {e}", session.title),
                Refs::default(),
            );
        }
    }

    pub(crate) fn start_adhoc_session(
        &mut self,
        repo_id: Option<Id>,
        title: String,
        prompt_text: String,
        workflow: Option<String>,
        use_worktree: bool,
    ) {
        if prompt_text.trim().is_empty() {
            return;
        }
        let title = if title.trim().is_empty() {
            truncate(prompt_text.lines().next().unwrap_or("Session"), 60)
        } else {
            title
        };
        // A worktree-backed ad-hoc session is just an approved task, so it gets the same isolation.
        if use_worktree && repo_id.is_some() {
            let id = self.create_task(crate::NewTask {
                title,
                description: prompt_text,
                repo_id,
                workflow,
                priority: 2,
                source: TaskSource::Manual,
                source_number: None,
                source_url: None,
                approved: true,
                depends_on: Vec::new(),
            });
            if let Some(id) = id {
                // Explicit "start now": jump the queue even when all slots are busy.
                if self
                    .state
                    .read()
                    .task(Some(id))
                    .is_some_and(|t| t.status == TaskStatus::Queued)
                {
                    self.launch_task(id);
                }
            }
            return;
        }
        let cwd = match self.state.read().repo(repo_id) {
            Some(r) => r.path.clone(),
            None => dirs_home(),
        };
        let spec = LaunchSpec {
            session_id: uuid::Uuid::new_v4().to_string(),
            resume: false,
            task_id: None,
            repo_id,
            cwd,
            title,
            message: prompt_text,
            workflow,
            branch: None,
        };
        if let Err(e) = self.launch(spec) {
            self.log(
                ActivityKind::Error,
                Level::Error,
                format!("Could not start session: {e}"),
                Refs::default(),
            );
        }
    }

    /// Stall detection and time limits; runs every tick.
    pub(crate) fn check_live_sessions(&mut self) {
        let settings = self.settings();
        let now = now_ms();
        let mut newly_stalled = Vec::new();
        let mut over_time = Vec::new();
        {
            let s = self.state.read();
            for (sid, live) in &self.live {
                let Some(session) = s.session(sid) else {
                    continue;
                };
                let stall_ms = settings.stall_minutes as i64 * 60_000;
                if stall_ms > 0
                    && session.status == SessionStatus::Working
                    && now - session.last_activity > stall_ms
                    && !s.stalled.contains(sid)
                {
                    newly_stalled.push((sid.clone(), session.title.clone()));
                }
                let limit_ms = settings.max_session_minutes as i64 * 60_000;
                if limit_ms > 0 && live.stop.is_none() && now - live.started > limit_ms {
                    over_time.push(sid.clone());
                }
            }
        }
        for (sid, title) in newly_stalled {
            self.mutate(|s| s.stalled.insert(sid.clone()));
            let refs = self.refs_for(&sid);
            let msg = format!(
                "{title} has produced no output for {} min — it may be stalled",
                settings.stall_minutes
            );
            self.log(ActivityKind::Session, Level::Warning, msg.clone(), refs);
            self.notify("Session may be stalled", &msg);
        }
        for sid in over_time {
            self.stop_session(&sid, StopReason::TimeLimit);
        }
    }
}

fn dirs_home() -> String {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_commands() {
        assert!(is_build_command("cargo test -p cp-core"));
        assert!(is_build_command("cd x && pnpm run build"));
        assert!(!is_build_command("git status"));
    }

    #[test]
    fn git_guard_is_valid_json() {
        let v: serde_json::Value = serde_json::from_str(GIT_GUARD).unwrap();
        assert!(
            v["permissions"]["deny"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r == "Bash(gh pr merge:*)")
        );
    }
}
