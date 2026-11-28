//! Task queue: approval, ordering (drag and drop), dependencies, and per-task detail/history.

use std::collections::HashSet;

use cp_core::{Id, Task, TaskSource, TaskStatus, now_ms, queue};
use cp_engine::{AppState, Command};
use egui::{Align, Layout, RichText, Stroke, Ui, vec2};

use super::{detail_header, detail_panel, list_area};
use crate::app::{Ctx, Nav, Page};
use crate::dialogs::Dialog;
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{forms, icons, util};

#[derive(Clone, Copy, PartialEq, Default)]
enum Filter {
    #[default]
    All,
    Waiting,
    Active,
    Done,
    Failed,
}

impl Filter {
    fn matches(self, s: TaskStatus) -> bool {
        match self {
            Filter::All => true,
            Filter::Waiting => matches!(s, TaskStatus::Draft | TaskStatus::Queued | TaskStatus::Paused),
            Filter::Active => s.is_active(),
            Filter::Done => s == TaskStatus::Completed,
            Filter::Failed => matches!(s, TaskStatus::Failed | TaskStatus::Cancelled),
        }
    }
}

struct EditForm {
    title: String,
    description: String,
    workflow: Option<String>,
    priority: i32,
    repo_id: Option<Id>,
}

#[derive(Default)]
pub struct TasksPage {
    pub selected: Option<Id>,
    filter: Filter,
    search: String,
    repo: Option<Id>,
    edit: Option<(Id, EditForm)>,
    events_requested: HashSet<Id>,
}

fn is_waiting(s: TaskStatus) -> bool {
    matches!(s, TaskStatus::Draft | TaskStatus::Queued | TaskStatus::Paused)
}

impl TasksPage {
    pub fn select(&mut self, id: Id) {
        self.selected = Some(id);
        self.edit = None;
    }

    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let queued = s.tasks.iter().filter(|t| t.status == TaskStatus::Queued).count();
        let running = s.tasks.iter().filter(|t| t.status.is_active()).count();
        let drafts = s.tasks.iter().filter(|t| t.status == TaskStatus::Draft).count();
        let subtitle = format!("{running} running · {queued} queued · {drafts} awaiting approval");
        w::page_header(ui, "Tasks", &subtitle, |ui| {
            if w::primary_button(ui, Some(icons::ADD), "New task")
                .on_hover_text("Ctrl N")
                .clicked()
            {
                cx.open(Dialog::new_task(s, self.repo));
            }
        });

        if let Some(id) = self.selected.filter(|id| s.task(Some(*id)).is_some()) {
            if !s.task_events.contains_key(&id) && self.events_requested.insert(id) {
                cx.send(Command::LoadTaskEvents(id));
            }
            detail_panel(ui, "task-detail", |ui| self.detail(ui, cx, id));
        }
        list_area(ui, |ui| self.list(ui, cx));
    }

    fn list(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        ui.horizontal(|ui| {
            for (f, label) in [
                (Filter::All, "All"),
                (Filter::Waiting, "Waiting"),
                (Filter::Active, "Running"),
                (Filter::Done, "Done"),
                (Filter::Failed, "Failed"),
            ] {
                let count = s.tasks.iter().filter(|t| f.matches(t.status)).count();
                if w::chip(ui, label, Some(count), self.filter == f).clicked() {
                    self.filter = f;
                }
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                forms::repo_combo(ui, "tasks-repo", s, &mut self.repo, Some("All repositories"), 170.0);
                w::search_field(ui, &mut self.search, "Filter tasks", 160.0);
            });
        });
        ui.add_space(10.0);

        let q = self.search.to_lowercase();
        let visible: Vec<&Task> = s
            .queue()
            .into_iter()
            .filter(|t| self.filter.matches(t.status))
            .filter(|t| self.repo.is_none() || t.repo_id == self.repo)
            .filter(|t| {
                q.is_empty()
                    || t.title.to_lowercase().contains(&q)
                    || t.description.to_lowercase().contains(&q)
                    || format!("#{}", t.id) == q
            })
            .collect();

        if s.tasks.is_empty() {
            if w::empty_state(
                ui,
                icons::TASKS,
                "No tasks yet",
                "Create a task, or import an issue or pull request from the Issues & PRs page. Tasks run in isolated worktrees, one Claude Code session each.",
                Some("New task"),
            ) {
                cx.open(Dialog::new_task(s, self.repo));
            }
            return;
        }
        if visible.is_empty() {
            ui.add_space(30.0);
            ui.vertical_centered(|ui| w::muted(ui, "No tasks match these filters."));
            return;
        }

        // The waiting queue in scheduling order, used for drag-and-drop positions.
        let waiting: Vec<Id> = s
            .queue()
            .into_iter()
            .filter(|t| is_waiting(t.status))
            .map(|t| t.id)
            .collect();
        let sections: Vec<(&str, Vec<&Task>)> = if self.filter == Filter::All {
            let mut finished: Vec<&Task> = visible.iter().copied().filter(|t| t.status.is_terminal()).collect();
            finished.sort_by_key(|t| std::cmp::Reverse(t.finished_at.unwrap_or(t.updated_at)));
            finished.truncate(150);
            vec![
                (
                    "Needs approval",
                    visible
                        .iter()
                        .copied()
                        .filter(|t| t.status == TaskStatus::Draft)
                        .collect(),
                ),
                (
                    "In progress",
                    visible.iter().copied().filter(|t| t.status.is_active()).collect(),
                ),
                (
                    "Up next",
                    visible
                        .iter()
                        .copied()
                        .filter(|t| t.status == TaskStatus::Queued)
                        .collect(),
                ),
                (
                    "Paused",
                    visible
                        .iter()
                        .copied()
                        .filter(|t| t.status == TaskStatus::Paused)
                        .collect(),
                ),
                ("Finished", finished),
            ]
        } else {
            vec![("", visible)]
        };

        egui::ScrollArea::vertical()
            .id_salt("tasks-list")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for (title, tasks) in sections {
                    if tasks.is_empty() {
                        continue;
                    }
                    if !title.is_empty() {
                        ui.add_space(6.0);
                        ui.horizontal(|ui| {
                            w::section_label(ui, title);
                            ui.label(RichText::new(tasks.len().to_string()).size(11.0).color(p.faint));
                        });
                        ui.add_space(4.0);
                    }
                    for t in tasks {
                        self.row(ui, cx, t, &waiting);
                    }
                }
                ui.add_space(8.0);
                if !waiting.is_empty() {
                    w::faint(
                        ui,
                        "Drag waiting tasks to reorder the queue. Higher priority always runs first.",
                    );
                }
            });
    }

    fn row(&mut self, ui: &mut Ui, cx: &mut Ctx, t: &Task, waiting: &[Id]) {
        let s = cx.s;
        let p = pal(ui);
        let selected = self.selected == Some(t.id);
        let open_deps = queue::open_dependencies(t.id, &s.deps, &s.tasks).len();
        let resp = w::list_row(ui, egui::Id::unique(("task-row", t.id)), selected, |ui| {
            w::split_row(
                ui,
                |ui| {
                    w::task_pill(ui, t.status);
                    quick_actions(ui, cx, t);
                },
                |ui| {
                    let (bar, _) = ui.allocate_exact_size(vec2(4.0, 30.0), egui::Sense::hover());
                    ui.painter().rect_filled(bar, 2, w::priority_color(p, t.priority));
                    ui.vertical(|ui| {
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(format!("#{}", t.id))
                                    .font(theme::mono(12.0))
                                    .color(p.faint),
                            );
                            ui.add(
                                egui::Label::new(RichText::new(&t.title).font(theme::semibold(13.5)).color(p.text))
                                    .truncate(),
                            );
                        });
                        let mut meta = vec![
                            s.repo(t.repo_id)
                                .map(|r| r.name.clone())
                                .unwrap_or_else(|| "No repository".into()),
                        ];
                        if let Some(wf) = &t.workflow {
                            meta.push(s.workflow_name(wf).to_string());
                        }
                        if open_deps > 0 {
                            meta.push(format!(
                                "waits on {open_deps} task{}",
                                if open_deps == 1 { "" } else { "s" }
                            ));
                        }
                        if t.assigned_session.is_some() {
                            meta.push("pinned to a session".into());
                        }
                        meta.push(util::ago(t.updated_at));
                        ui.add(egui::Label::new(RichText::new(meta.join(" · ")).size(12.0).color(p.faint)).truncate());
                    });
                },
            );
        });

        // Drag-and-drop reordering among waiting tasks.
        if is_waiting(t.status) {
            if resp.drag_started() {
                resp.dnd_set_drag_payload(t.id);
            }
            if let Some(dragged) = resp.dnd_hover_payload::<Id>()
                && *dragged != t.id
            {
                let y = resp.rect.top() - 2.0;
                ui.painter().hline(resp.rect.x_range(), y, Stroke::new(2.0, p.accent));
            }
            if let Some(dragged) = resp.dnd_release_payload::<Id>()
                && let Some(to_index) = waiting.iter().position(|id| *id == t.id)
                && *dragged != t.id
            {
                cx.send(Command::MoveTask { id: *dragged, to_index });
            }
        }
        if resp.clicked() {
            self.select(t.id);
        }
        resp.context_menu(|ui| {
            menu_actions(ui, cx, t);
        });
    }

    fn detail(&mut self, ui: &mut Ui, cx: &mut Ctx, id: Id) {
        let s = cx.s;
        let p = pal(ui);
        let Some(t) = s.task(Some(id)) else { return };
        if detail_header(ui, &t.title) {
            self.selected = None;
            return;
        }
        ui.horizontal(|ui| {
            w::task_pill(ui, t.status);
            w::faint(ui, format!("#{} · created {}", t.id, util::ago(t.created_at)));
            if t.attempts > 1 {
                w::faint(ui, format!("· attempt {}", t.attempts));
            }
        });
        ui.add_space(10.0);
        ui.horizontal_wrapped(|ui| detail_actions(ui, cx, t, &mut self.edit));
        ui.add_space(10.0);

        if t.status == TaskStatus::Blocked {
            w::warning_banner(ui, "Claude is waiting for your answer in the Inbox.");
            if w::ghost_button(ui, Some(icons::INBOX), "Open inbox").clicked() {
                cx.go(Nav::Page(Page::Inbox));
            }
            ui.add_space(8.0);
        }
        if let Some(err) = &t.error {
            w::error_banner(ui, err);
            ui.add_space(8.0);
        }

        // Edit form or description.
        if let Some((edit_id, form)) = self.edit.as_mut().filter(|(eid, _)| *eid == id) {
            w::section_label(ui, "Edit task");
            ui.add(egui::TextEdit::singleline(&mut form.title).desired_width(f32::INFINITY));
            ui.horizontal(|ui| {
                let locked = t.worktree.is_some() || t.status.is_active();
                ui.add_enabled_ui(!locked, |ui| {
                    forms::repo_combo(ui, "edit-repo", s, &mut form.repo_id, None, 200.0)
                });
                forms::workflow_combo(ui, "edit-wf", s, &mut form.workflow, 170.0);
                forms::priority_combo(ui, "edit-pri", &mut form.priority);
            });
            ui.add(
                egui::TextEdit::multiline(&mut form.description)
                    .desired_rows(8)
                    .desired_width(f32::INFINITY),
            );
            let mut done = false;
            ui.horizontal(|ui| {
                if w::primary_button(ui, Some(icons::CHECK), "Save").clicked() {
                    cx.send(Command::UpdateTask {
                        id: *edit_id,
                        title: form.title.clone(),
                        description: form.description.clone(),
                        workflow: form.workflow.clone(),
                        priority: form.priority,
                        repo_id: form.repo_id,
                    });
                    done = true;
                }
                if w::secondary_button(ui, None, "Cancel").clicked() {
                    done = true;
                }
            });
            if done {
                self.edit = None;
            }
            ui.add_space(12.0);
        }

        egui::Grid::new("task-meta")
            .num_columns(2)
            .spacing([18.0, 8.0])
            .show(ui, |ui| {
                w::kv(
                    ui,
                    "Repository",
                    s.repo(t.repo_id).map(|r| r.name.clone()).unwrap_or_else(|| "—".into()),
                );
                w::kv(
                    ui,
                    "Workflow",
                    t.workflow
                        .as_deref()
                        .map(|k| s.workflow_name(k).to_string())
                        .unwrap_or_else(|| "None".into()),
                );
                ui.label(RichText::new("Priority").color(p.faint));
                let mut prio = t.priority;
                if forms::priority_combo(ui, "detail-pri", &mut prio) {
                    cx.send(Command::SetPriority {
                        id: t.id,
                        priority: prio,
                    });
                }
                ui.end_row();
                if let Some(n) = t.source_number {
                    ui.label(RichText::new("Source").color(p.faint));
                    ui.horizontal(|ui| {
                        let kind = if t.source == TaskSource::PullRequest {
                            "Pull request"
                        } else {
                            "Issue"
                        };
                        if ui.link(format!("{kind} #{n}")).clicked()
                            && let Some(rid) = t.repo_id
                        {
                            cx.go(if t.source == TaskSource::PullRequest {
                                Nav::Pr(rid, n)
                            } else {
                                Nav::Issue(rid, n)
                            });
                        }
                        if let Some(url) = &t.source_url
                            && w::icon_button(ui, icons::OPEN_EXTERNAL, "Open on GitHub").clicked()
                        {
                            ui.ctx().open_url(egui::OpenUrl::new_tab(url));
                        }
                    });
                    ui.end_row();
                }
                if let Some(b) = &t.branch {
                    w::kv(ui, "Branch", b.clone());
                }
                if let Some(wt) = &t.worktree {
                    ui.label(RichText::new("Worktree").color(p.faint));
                    ui.horizontal(|ui| {
                        ui.add(egui::Label::new(RichText::new(wt).font(theme::mono(12.0)).color(p.text)).truncate());
                        if w::icon_button(ui, icons::FOLDER, "Open in Explorer").clicked() {
                            util::open_path(wt);
                        }
                    });
                    ui.end_row();
                }
                if let Some(sid) = &t.session_id {
                    ui.label(RichText::new("Session").color(p.faint));
                    let label = s
                        .session(sid)
                        .map(|x| format!("{} · {}", x.status.label(), util::money(x.cost_usd)))
                        .unwrap_or_else(|| "Open".into());
                    if ui.link(label).clicked() {
                        cx.go(Nav::Session(sid.clone()));
                    }
                    ui.end_row();
                }
                if let Some(st) = t.started_at {
                    w::kv(ui, "Started", util::date_time(st));
                    let end = t.finished_at.unwrap_or_else(now_ms);
                    w::kv(
                        ui,
                        if t.finished_at.is_some() { "Took" } else { "Running for" },
                        util::duration(end - st),
                    );
                }
            });

        if !t.description.trim().is_empty() && self.edit.is_none() {
            ui.add_space(14.0);
            w::section_label(
                ui,
                if t.source == TaskSource::Manual {
                    "Instructions"
                } else {
                    "Description"
                },
            );
            ui.add_space(4.0);
            w::prose(ui, &t.description);
        }

        if let Some(result) = &t.result {
            ui.add_space(14.0);
            w::section_label(ui, "Claude's summary");
            ui.add_space(4.0);
            w::card(ui, |ui| w::prose(ui, result));
        }

        ui.add_space(14.0);
        dependencies(ui, cx, t);
        ui.add_space(14.0);
        assignment(ui, cx, t);
        ui.add_space(14.0);
        history(ui, s, t);
    }
}

fn quick_actions(ui: &mut Ui, cx: &mut Ctx, t: &Task) {
    let id = t.id;
    match t.status {
        TaskStatus::Draft => {
            if w::icon_button(ui, icons::APPROVE, "Approve").clicked() {
                cx.send(Command::ApproveTask(id));
            }
        }
        TaskStatus::Queued | TaskStatus::Running | TaskStatus::Blocked => {
            if w::icon_button(ui, icons::PAUSE, "Pause").clicked() {
                cx.send(Command::PauseTask(id));
            }
        }
        TaskStatus::Paused => {
            if w::icon_button(ui, icons::PLAY, "Resume").clicked() {
                cx.send(Command::ResumeTask(id));
            }
        }
        TaskStatus::Failed => {
            if w::icon_button(ui, icons::RETRY, "Retry").clicked() {
                cx.send(Command::RetryTask(id));
            }
        }
        TaskStatus::Completed | TaskStatus::Cancelled => {}
    }
}

fn menu_actions(ui: &mut Ui, cx: &mut Ctx, t: &Task) {
    let id = t.id;
    let mut item = |ui: &mut Ui, label: &str, cmd: Command| {
        if ui.button(label).clicked() {
            cx.send(cmd);
            ui.close();
        }
    };
    match t.status {
        TaskStatus::Draft => item(ui, "Approve", Command::ApproveTask(id)),
        TaskStatus::Paused => item(ui, "Resume", Command::ResumeTask(id)),
        TaskStatus::Failed | TaskStatus::Cancelled | TaskStatus::Completed => {
            item(ui, "Run again", Command::RetryTask(id))
        }
        _ => item(ui, "Pause", Command::PauseTask(id)),
    }
    ui.menu_button("Priority", |ui| {
        for prio in (0..=3).rev() {
            if ui
                .selectable_label(t.priority == prio, w::priority_label(prio))
                .clicked()
            {
                cx.send(Command::SetPriority { id, priority: prio });
                ui.close();
            }
        }
    });
    if !t.status.is_terminal() && ui.button("Cancel task").clicked() {
        cx.send(Command::CancelTask(id));
        ui.close();
    }
}

fn detail_actions(ui: &mut Ui, cx: &mut Ctx, t: &Task, edit: &mut Option<(Id, EditForm)>) {
    let id = t.id;
    let open_session = |ui: &mut Ui, cx: &mut Ctx| {
        if let Some(sid) = &t.session_id
            && w::secondary_button(ui, Some(icons::TERMINAL), "Open session").clicked()
        {
            cx.go(Nav::Session(sid.clone()));
        }
    };
    match t.status {
        TaskStatus::Draft => {
            if w::primary_button(ui, Some(icons::APPROVE), "Approve").clicked() {
                cx.send(Command::ApproveTask(id));
            }
        }
        TaskStatus::Queued => {
            if w::secondary_button(ui, Some(icons::PAUSE), "Pause").clicked() {
                cx.send(Command::PauseTask(id));
            }
        }
        TaskStatus::Running | TaskStatus::Blocked => {
            open_session(ui, cx);
            if w::secondary_button(ui, Some(icons::PAUSE), "Pause").clicked() {
                cx.send(Command::PauseTask(id));
            }
        }
        TaskStatus::Paused => {
            if w::primary_button(ui, Some(icons::PLAY), "Resume").clicked() {
                cx.send(Command::ResumeTask(id));
            }
        }
        TaskStatus::Failed => {
            if w::primary_button(ui, Some(icons::RETRY), "Retry").clicked() {
                cx.send(Command::RetryTask(id));
            }
            open_session(ui, cx);
        }
        TaskStatus::Completed | TaskStatus::Cancelled => {
            open_session(ui, cx);
            if w::secondary_button(ui, Some(icons::RETRY), "Run again").clicked() {
                cx.send(Command::RetryTask(id));
            }
        }
    }
    if !t.status.is_active() && w::secondary_button(ui, Some(icons::EDIT), "Edit").clicked() {
        *edit = Some((
            id,
            EditForm {
                title: t.title.clone(),
                description: t.description.clone(),
                workflow: t.workflow.clone(),
                priority: t.priority,
                repo_id: t.repo_id,
            },
        ));
    }
    if !t.status.is_terminal() && w::ghost_button(ui, Some(icons::CLOSE), "Cancel").clicked() {
        let body = if t.status.is_active() {
            "The running Claude Code session will be stopped. The worktree and its branch are kept."
        } else {
            "The task will not run. You can run it again later."
        };
        cx.confirm(
            &format!("Cancel task #{id}?"),
            body,
            "Cancel task",
            true,
            vec![Command::CancelTask(id)],
        );
    }
    if !t.status.is_active() && w::ghost_button(ui, Some(icons::DELETE), "Delete").clicked() {
        cx.confirm(
            &format!("Delete task #{id}?"),
            "The task and its history are removed from Craft Pilot. Its worktree, branch and session transcripts stay on disk.",
            "Delete task",
            true,
            vec![Command::DeleteTask(id)],
        );
    }
}

fn dependencies(ui: &mut Ui, cx: &mut Ctx, t: &Task) {
    let s = cx.s;
    let p = pal(ui);
    w::section_label(ui, "Runs after");
    ui.add_space(4.0);
    let deps: Vec<Id> = s.deps.iter().filter(|(a, _)| *a == t.id).map(|(_, b)| *b).collect();
    if deps.is_empty() {
        w::faint(ui, "No dependencies — runs as soon as a slot is free.");
    }
    for dep in &deps {
        ui.horizontal(|ui| {
            match s.task(Some(*dep)) {
                Some(d) => {
                    w::task_pill(ui, d.status);
                    if ui
                        .link(format!("#{} {}", d.id, cp_core::truncate(&d.title, 48)))
                        .clicked()
                    {
                        cx.go(Nav::Task(d.id));
                    }
                }
                None => {
                    ui.label(RichText::new(format!("#{dep} (deleted)")).color(p.faint));
                }
            }
            if w::icon_button(ui, icons::CLOSE, "Remove dependency").clicked() {
                cx.send(Command::RemoveDependency {
                    task: t.id,
                    depends_on: *dep,
                });
            }
        });
    }
    if !t.status.is_terminal() {
        let candidates: Vec<&Task> = s
            .queue()
            .into_iter()
            .filter(|o| o.id != t.id && !deps.contains(&o.id) && !o.status.is_terminal())
            .collect();
        if !candidates.is_empty() {
            egui::ComboBox::from_id_salt(("add-dep", t.id))
                .selected_text("Add dependency…")
                .width(260.0)
                .show_ui(ui, |ui| {
                    for c in candidates {
                        if ui
                            .selectable_label(false, format!("#{} {}", c.id, cp_core::truncate(&c.title, 40)))
                            .clicked()
                        {
                            cx.send(Command::AddDependency {
                                task: t.id,
                                depends_on: c.id,
                            });
                        }
                    }
                });
        }
    }
}

fn assignment(ui: &mut Ui, cx: &mut Ctx, t: &Task) {
    let s = cx.s;
    w::section_label(ui, "Session");
    ui.add_space(4.0);
    let current = t
        .assigned_session
        .as_ref()
        .and_then(|sid| s.session(sid))
        .map(|x| x.title.clone())
        .unwrap_or_else(|| "New session in its own worktree".into());
    ui.add_enabled_ui(!t.status.is_active(), |ui| {
        egui::ComboBox::from_id_salt(("assign", t.id))
            .selected_text(cp_core::truncate(&current, 48))
            .width(320.0)
            .show_ui(ui, |ui| {
                if ui
                    .selectable_label(t.assigned_session.is_none(), "New session in its own worktree")
                    .clicked()
                {
                    cx.send(Command::AssignTask {
                        id: t.id,
                        session: None,
                    });
                }
                for sess in s
                    .sessions
                    .iter()
                    .filter(|x| x.repo_id == t.repo_id || t.repo_id.is_none())
                    .take(30)
                {
                    let selected = t.assigned_session.as_deref() == Some(sess.id.as_str());
                    if ui
                        .selectable_label(
                            selected,
                            format!("{} · {}", cp_core::truncate(&sess.title, 40), sess.status.label()),
                        )
                        .clicked()
                    {
                        cx.send(Command::AssignTask {
                            id: t.id,
                            session: Some(sess.id.clone()),
                        });
                    }
                }
            });
    });
    w::faint(
        ui,
        "Pin the task to an existing conversation to continue with its context (it runs in that session's folder).",
    );
}

fn history(ui: &mut Ui, s: &AppState, t: &Task) {
    let p = pal(ui);
    w::section_label(ui, "History");
    ui.add_space(4.0);
    let Some(events) = s.task_events.get(&t.id) else {
        w::loading(ui, "Loading history…");
        return;
    };
    for ev in events.iter().rev() {
        ui.horizontal(|ui| {
            let (rect, _) = ui.allocate_exact_size(vec2(10.0, 18.0), egui::Sense::hover());
            ui.painter()
                .circle_filled(rect.center(), 3.5, w::task_status_color(p, ev.status));
            ui.label(RichText::new(util::clock(ev.at)).font(theme::mono(11.5)).color(p.faint));
            ui.label(
                RichText::new(ev.status.label())
                    .font(theme::semibold(12.5))
                    .color(p.text),
            );
            ui.add(egui::Label::new(RichText::new(&ev.note).size(12.5).color(p.muted)).truncate());
        });
    }
}
