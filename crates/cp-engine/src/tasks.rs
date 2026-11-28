//! Task queue commands and the scheduler.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use cp_core::*;

use crate::sessions::{LaunchSpec, StopReason};
use crate::{Engine, Msg, NewTask, Refs, prompt};

impl Engine {
    fn task_refs(&self, id: Id) -> Refs {
        let s = self.state.read();
        let t = s.task(Some(id));
        Refs {
            session: t.and_then(|t| t.session_id.clone()),
            task: Some(id),
            repo: t.and_then(|t| t.repo_id),
        }
    }

    /// Applies `f` to a task in state and persists it.
    pub(crate) fn update_task(&mut self, id: Id, f: impl FnOnce(&mut Task)) -> Option<Task> {
        let updated = self.mutate(|s| {
            let t = s.tasks.iter_mut().find(|t| t.id == id)?;
            f(t);
            t.updated_at = now_ms();
            Some(t.clone())
        })?;
        self.db(self.store.update_task(&updated));
        Some(updated)
    }

    /// Validated status change with history entry. Returns false if the transition is not allowed.
    pub(crate) fn set_task_status(&mut self, id: Id, to: TaskStatus, note: &str) -> bool {
        let Some(from) = self.state.read().task(Some(id)).map(|t| t.status) else {
            return false;
        };
        if !queue::can_transition(from, to) {
            return false;
        }
        let now = now_ms();
        self.update_task(id, |t| {
            t.status = to;
            if to == TaskStatus::Running && t.started_at.is_none() {
                t.started_at = Some(now);
            }
            t.finished_at = to.is_terminal().then_some(now);
        });
        if let Some(ev) = self.db(self.store.add_task_event(id, to, note)) {
            self.mutate(|s| {
                if let Some(v) = s.task_events.get_mut(&id) {
                    v.push(ev);
                }
            });
        }
        let level = match to {
            TaskStatus::Completed => Level::Success,
            TaskStatus::Failed => Level::Error,
            TaskStatus::Blocked => return true, // the question itself is already in the feed
            _ => Level::Info,
        };
        let title = self
            .state
            .read()
            .task(Some(id))
            .map(|t| t.title.clone())
            .unwrap_or_default();
        let refs = self.task_refs(id);
        self.log(
            ActivityKind::Task,
            level,
            format!("Task #{id} {}: {title}", to.label().to_lowercase()),
            refs,
        );
        true
    }

    pub(crate) fn create_task(&mut self, new: NewTask) -> Option<Id> {
        let title = new.title.trim().to_string();
        if title.is_empty() {
            return None;
        }
        let (duplicate, require_approval) = {
            let s = self.state.read();
            let dup = queue::find_duplicate(&s.tasks, new.repo_id, new.source, new.source_number).map(|t| t.id);
            (dup, s.settings.require_approval)
        };
        if let Some(existing) = duplicate {
            let msg = format!(
                "{} {} is already tracked by task #{existing}",
                new.source.label(),
                new.source_number.unwrap_or_default()
            );
            self.log(
                ActivityKind::Task,
                Level::Warning,
                msg,
                Refs {
                    task: Some(existing),
                    ..Default::default()
                },
            );
            return None;
        }
        let mut task = Task::new(title, new.repo_id);
        task.description = new.description;
        task.workflow = new.workflow.filter(|w| !w.is_empty());
        task.priority = new.priority.clamp(0, 3);
        task.source = new.source;
        task.source_number = new.source_number;
        task.source_url = new.source_url;
        task.status = if new.approved || !require_approval {
            TaskStatus::Queued
        } else {
            TaskStatus::Draft
        };
        let task = self.db(self.store.insert_task(&task))?;
        let id = task.id;
        let note = if task.status == TaskStatus::Queued {
            "Created and queued"
        } else {
            "Created; awaiting approval"
        };
        self.db(self.store.add_task_event(id, task.status, note));
        let title = task.title.clone();
        self.mutate(|s| s.tasks.push(task));
        for dep in new.depends_on {
            self.add_dependency(id, dep);
        }
        let refs = self.task_refs(id);
        self.log(
            ActivityKind::Task,
            Level::Info,
            format!("Task #{id} created: {title}"),
            refs,
        );
        self.schedule();
        Some(id)
    }

    pub(crate) fn update_task_fields(
        &mut self,
        id: Id,
        title: String,
        description: String,
        workflow: Option<String>,
        priority: i32,
        repo_id: Option<Id>,
    ) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        // Changing the repository of a task that already has a worktree would orphan it.
        let repo_locked = task.status.is_active() || task.worktree.is_some();
        if title.trim().is_empty() {
            return;
        }
        self.update_task(id, |t| {
            t.title = title.trim().to_string();
            t.description = description;
            t.workflow = workflow.filter(|w| !w.is_empty());
            t.priority = priority.clamp(0, 3);
            if !repo_locked {
                t.repo_id = repo_id;
            }
        });
    }

    pub(crate) fn approve_task(&mut self, id: Id) {
        if self.set_task_status(id, TaskStatus::Queued, "Approved") {
            self.schedule();
        }
    }

    pub(crate) fn pause_task(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        match (task.status, task.session_id.as_deref()) {
            (s, Some(sid)) if s.is_active() && self.live.contains_key(sid) => self.stop_session(sid, StopReason::Pause),
            // Queued, or still preparing its worktree (on_worktree_ready then won't launch it).
            _ => {
                self.set_task_status(id, TaskStatus::Paused, "Paused");
            }
        }
    }

    pub(crate) fn resume_task(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        if task.status != TaskStatus::Paused {
            return;
        }
        if task.session_id.is_some() {
            self.resume_next.insert(id);
        }
        if self.set_task_status(id, TaskStatus::Queued, "Resumed") {
            self.schedule();
        }
    }

    pub(crate) fn cancel_task(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        match task.session_id.as_deref() {
            Some(sid) if task.status.is_active() && self.live.contains_key(sid) => {
                self.stop_session(sid, StopReason::Cancel)
            }
            _ => {
                self.set_task_status(id, TaskStatus::Cancelled, "Cancelled");
            }
        }
        self.resume_next.remove(&id);
    }

    pub(crate) fn retry_task(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        if !task.status.is_terminal() {
            return;
        }
        if let Some(e) = task.error.clone() {
            self.prev_errors.insert(id, e);
        }
        self.resume_next.remove(&id);
        if self.set_task_status(id, TaskStatus::Queued, "Retry requested") {
            self.update_task(id, |t| {
                t.error = None;
                t.finished_at = None;
            });
            self.schedule();
        }
    }

    pub(crate) fn delete_task(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        if task.status.is_active() || self.preparing.contains(&id) {
            self.log(
                ActivityKind::Task,
                Level::Warning,
                "Stop a running task before deleting it",
                Refs::default(),
            );
            return;
        }
        if self.db(self.store.delete_task(id)).is_some() {
            self.mutate(|s| {
                s.tasks.retain(|t| t.id != id);
                s.deps.retain(|(a, b)| *a != id && *b != id);
                s.task_events.remove(&id);
            });
            self.log(
                ActivityKind::Manual,
                Level::Info,
                format!("Deleted task #{id}: {}", task.title),
                Refs::default(),
            );
        }
    }

    /// Moves a waiting task within the queue. The moved task adopts its new neighbour's priority
    /// so the visible order and the scheduling order always agree.
    pub(crate) fn move_task(&mut self, id: Id, to_index: usize) {
        let waiting: Vec<(Id, i64, i32)> = {
            let s = self.state.read();
            s.queue()
                .into_iter()
                .filter(|t| matches!(t.status, TaskStatus::Draft | TaskStatus::Queued | TaskStatus::Paused))
                .map(|t| (t.id, t.position, t.priority))
                .collect()
        };
        let order: Vec<(Id, i64)> = waiting.iter().map(|(i, p, _)| (*i, *p)).collect();
        let mut ids: Vec<Id> = order.iter().map(|(i, _)| *i).collect();
        let Some(cur) = ids.iter().position(|i| *i == id) else {
            return;
        };
        ids.remove(cur);
        let to = to_index.min(ids.len());
        let neighbour = ids
            .get(to)
            .or_else(|| to.checked_sub(1).and_then(|i| ids.get(i)))
            .copied();
        let new_priority = neighbour.and_then(|n| waiting.iter().find(|w| w.0 == n)).map(|w| w.2);
        if let Some(p) = new_priority {
            self.update_task(id, |t| t.priority = p);
        }
        for (tid, position) in queue::reorder(&order, id, to_index) {
            self.update_task(tid, |t| t.position = position);
        }
    }

    pub(crate) fn set_priority(&mut self, id: Id, priority: i32) {
        self.update_task(id, |t| t.priority = priority.clamp(0, 3));
        self.schedule();
    }

    pub(crate) fn add_dependency(&mut self, task: Id, depends_on: Id) {
        let cycle = queue::would_cycle(&self.state.read().deps, task, depends_on);
        if cycle {
            self.log(
                ActivityKind::Task,
                Level::Warning,
                format!("Task #{task} cannot depend on #{depends_on}: that would create a cycle"),
                Refs::default(),
            );
            return;
        }
        if self.db(self.store.add_dep(task, depends_on)).is_some() {
            self.mutate(|s| {
                if !s.deps.contains(&(task, depends_on)) {
                    s.deps.push((task, depends_on));
                }
            });
        }
    }

    pub(crate) fn remove_dependency(&mut self, task: Id, depends_on: Id) {
        if self.db(self.store.remove_dep(task, depends_on)).is_some() {
            self.mutate(|s| s.deps.retain(|d| *d != (task, depends_on)));
            self.schedule();
        }
    }

    /// Pins a task to an existing session (or unpins with `None`). A session can own only one
    /// unfinished task at a time, which prevents duplicate assignments.
    pub(crate) fn assign_task(&mut self, id: Id, session: Option<String>) {
        if let Some(sid) = &session {
            let conflict = {
                let s = self.state.read();
                if s.session(sid).is_none() {
                    return;
                }
                s.tasks
                    .iter()
                    .find(|t| t.id != id && !t.status.is_terminal() && t.assigned_session.as_deref() == Some(sid))
                    .map(|t| t.id)
            };
            if let Some(other) = conflict {
                self.log(
                    ActivityKind::Task,
                    Level::Warning,
                    format!("That session is already assigned to task #{other}"),
                    Refs::default(),
                );
                return;
            }
        }
        if self.state.read().task(Some(id)).is_some_and(|t| t.status.is_active()) {
            return;
        }
        self.update_task(id, |t| t.assigned_session = session);
    }

    /// Starts queued tasks while there are free slots.
    pub(crate) fn schedule(&mut self) {
        let settings = self.settings();
        if settings.scheduler_paused {
            return;
        }
        loop {
            let next = {
                let s = self.state.read();
                let busy: HashSet<String> = self.live.keys().cloned().collect();
                let slots = self.live.len() + self.preparing.len();
                queue::next_runnable(&s.tasks, &s.deps, slots, settings.max_concurrent.max(1) as usize, &busy)
                    .map(|t| t.id)
            };
            let Some(id) = next else { break };
            self.launch_task(id);
        }
    }

    /// Moves a queued task to Running and starts it (preparing its worktree first if needed).
    /// Always leaves the task out of `Queued`, so the scheduler loop terminates.
    pub(crate) fn launch_task(&mut self, id: Id) {
        if !self.set_task_status(id, TaskStatus::Running, "Starting") {
            return;
        }
        let Some(task) = self.update_task(id, |t| t.attempts += 1) else {
            return;
        };
        let (repo, pinned) = {
            let s = self.state.read();
            (
                s.repo(task.repo_id).cloned(),
                task.assigned_session.as_ref().and_then(|sid| s.session(sid).cloned()),
            )
        };

        if let Some(session) = pinned {
            let message = prompt::task_message(
                &task,
                repo.as_ref(),
                None,
                &session.cwd,
                self.prev_errors.remove(&id).as_deref(),
            );
            let spec = LaunchSpec {
                session_id: session.id.clone(),
                resume: true,
                task_id: Some(id),
                repo_id: session.repo_id,
                cwd: session.cwd.clone(),
                title: session.title.clone(),
                message,
                workflow: task.workflow.clone(),
                branch: None,
            };
            return self.finish_launch(id, Some(session.id), spec);
        }

        let Some(repo) = repo else {
            return self.fail_task(id, "The task has no repository. Edit it and choose one.");
        };
        let worktree_exists = task.worktree.as_deref().is_some_and(|p| Path::new(p).is_dir());
        if worktree_exists
            && self.resume_next.remove(&id)
            && let Some(sid) = task
                .session_id
                .clone()
                .filter(|sid| self.state.read().session(sid).is_some())
        {
            let spec = LaunchSpec {
                session_id: sid.clone(),
                resume: true,
                task_id: Some(id),
                repo_id: Some(repo.id),
                cwd: task.worktree.clone().unwrap_or_default(),
                title: format!("#{id} {}", task.title),
                message: "Continue working on this task from where you left off.".into(),
                workflow: task.workflow.clone(),
                branch: task.branch.clone(),
            };
            return self.finish_launch(id, Some(sid), spec);
        }
        if worktree_exists {
            return self.start_task_session(id);
        }

        // Create the isolated worktree off the engine thread.
        self.preparing.insert(id);
        let settings = self.settings();
        let data_dir = self.state.read().data_dir.clone();
        let root = if settings.worktree_root.trim().is_empty() {
            data_dir.join("worktrees")
        } else {
            PathBuf::from(settings.worktree_root.trim())
        };
        let slug = slugify(&task.title, 32);
        let pr = (task.source == TaskSource::PullRequest)
            .then_some(task.source_number)
            .flatten();
        let branch = task.branch.clone().unwrap_or_else(|| match pr {
            Some(n) => format!("cp/pr-{n}-{id}"),
            None => format!("cp/{id}-{slug}"),
        });
        let path = root.join(slugify(&repo.name, 40)).join(format!("{id}-{slug}"));
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let mut log = cp_git::GitLog::new();
            let repo_path = Path::new(&repo.path);
            let result = cp_git::prepare_base(repo_path, &repo.default_branch, pr, &mut log)
                .and_then(|base| {
                    cp_git::create_worktree(repo_path, &path, &branch, &base, &repo.default_branch, &mut log)
                })
                .map(|_| (path.to_string_lossy().into_owned(), branch))
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::WorktreeReady {
                task_id: id,
                repo_id: repo.id,
                log,
                result,
            });
        });
    }

    pub(crate) fn on_worktree_ready(
        &mut self,
        task_id: Id,
        repo_id: Id,
        log: cp_git::GitLog,
        result: Result<(String, String), String>,
    ) {
        self.preparing.remove(&task_id);
        self.audit(Some(repo_id), "app", &log);
        self.inspect_repo(repo_id);
        let still_running = self
            .state
            .read()
            .task(Some(task_id))
            .is_some_and(|t| t.status == TaskStatus::Running);
        match result {
            Ok((path, branch)) => {
                self.update_task(task_id, |t| {
                    t.worktree = Some(path);
                    t.branch = Some(branch.clone());
                });
                self.log(
                    ActivityKind::Git,
                    Level::Info,
                    format!("Created worktree on branch {branch}"),
                    self.task_refs(task_id),
                );
                if still_running {
                    self.start_task_session(task_id);
                }
            }
            Err(e) if still_running => self.fail_task(task_id, &format!("Could not prepare the worktree: {e}")),
            Err(e) => self.log(
                ActivityKind::Git,
                Level::Warning,
                format!("Worktree preparation failed: {e}"),
                self.task_refs(task_id),
            ),
        }
        self.schedule();
    }

    fn start_task_session(&mut self, id: Id) {
        let Some(task) = self.state.read().task(Some(id)).cloned() else {
            return;
        };
        let repo = self.state.read().repo(task.repo_id).cloned();
        let cwd = task.worktree.clone().unwrap_or_default();
        let message = prompt::task_message(
            &task,
            repo.as_ref(),
            task.branch.as_deref(),
            &cwd,
            self.prev_errors.remove(&id).as_deref(),
        );
        let session_id = uuid::Uuid::new_v4().to_string();
        let spec = LaunchSpec {
            session_id: session_id.clone(),
            resume: false,
            task_id: Some(id),
            repo_id: task.repo_id,
            cwd,
            title: format!("#{id} {}", task.title),
            message,
            workflow: task.workflow.clone(),
            branch: task.branch.clone(),
        };
        self.finish_launch(id, Some(session_id), spec);
    }

    fn finish_launch(&mut self, id: Id, session_id: Option<String>, spec: LaunchSpec) {
        match self.launch(spec) {
            Ok(()) => {
                self.update_task(id, |t| t.session_id = session_id);
            }
            Err(e) => self.fail_task(id, &format!("Could not start Claude Code: {e}")),
        }
    }

    pub(crate) fn fail_task(&mut self, id: Id, error: &str) {
        self.set_task_status(id, TaskStatus::Failed, &truncate(error, 300));
        self.update_task(id, |t| t.error = Some(error.to_string()));
        let title = self
            .state
            .read()
            .task(Some(id))
            .map(|t| t.title.clone())
            .unwrap_or_default();
        self.notify("Task failed", &format!("#{id} {title}: {}", truncate(error, 120)));
    }
}
