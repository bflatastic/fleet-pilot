//! Modal dialogs: creation forms, confirmations and GitHub write approvals.

use cp_core::{Id, RuleScope, TaskSource};
use cp_engine::{AppState, Command, MergeMethod, NewTask, WriteOp};
use egui::{Frame, Margin, RichText, Stroke, Ui};

use crate::theme::{self, RADIUS_LG, pal_ctx};
use crate::widgets as w;
use crate::{forms, icons};

pub struct NewTaskForm {
    pub title: String,
    pub description: String,
    pub repo_id: Option<Id>,
    pub workflow: Option<String>,
    pub priority: i32,
    pub start_now: bool,
    pub depends_on: Vec<Id>,
}

pub struct NewSessionForm {
    pub repo_id: Option<Id>,
    pub title: String,
    pub prompt: String,
    pub workflow: Option<String>,
    pub use_worktree: bool,
}

pub struct Confirm {
    pub title: String,
    pub body: String,
    pub confirm: String,
    pub danger: bool,
    pub commands: Vec<Command>,
}

pub enum GithubForm {
    Merge {
        repo_id: Id,
        number: i64,
        title: String,
        method: MergeMethod,
        delete_branch: bool,
    },
    Approve {
        repo_id: Id,
        number: i64,
        body: String,
    },
    Comment {
        repo_id: Id,
        number: i64,
        is_pr: bool,
        body: String,
    },
    Close {
        repo_id: Id,
        number: i64,
        is_pr: bool,
        comment: String,
    },
}

pub enum Dialog {
    NewTask(NewTaskForm),
    NewSession(NewSessionForm),
    Confirm(Confirm),
    Github(GithubForm),
    NewProject(String),
    NewWorkflow {
        name: String,
        description: String,
    },
    NewRule {
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<String>,
        name: String,
    },
    Shortcuts,
}

impl Dialog {
    pub fn new_task(s: &AppState, repo_id: Option<Id>) -> Self {
        Dialog::NewTask(NewTaskForm {
            title: String::new(),
            description: String::new(),
            repo_id: repo_id.or_else(|| (s.repos.len() == 1).then(|| s.repos[0].id)),
            workflow: None,
            priority: 1,
            start_now: false,
            depends_on: Vec::new(),
        })
    }

    pub fn new_session(repo_id: Option<Id>) -> Self {
        Dialog::NewSession(NewSessionForm {
            repo_id,
            title: String::new(),
            prompt: String::new(),
            workflow: None,
            use_worktree: true,
        })
    }
}

enum Outcome {
    Keep,
    Close,
}

/// Standard modal chrome. `body` returns whether to close.
fn modal(ctx: &egui::Context, id: &str, width: f32, title: &str, body: impl FnOnce(&mut Ui) -> Outcome) -> bool {
    let p = pal_ctx(ctx);
    let resp = egui::Modal::new(egui::Id::unique(id))
        .backdrop_color(egui::Color32::from_black_alpha(if ctx.theme() == egui::Theme::Dark {
            150
        } else {
            90
        }))
        .frame(
            Frame::new()
                .fill(p.raised)
                .stroke(Stroke::new(1.0, p.border))
                .corner_radius(RADIUS_LG)
                .shadow(ctx.global_style().visuals.window_shadow)
                .inner_margin(Margin::same(22)),
        )
        .show(ctx, |ui| {
            ui.set_width(width);
            ui.horizontal(|ui| {
                ui.label(RichText::new(title).font(theme::display(22.0)).color(p.text));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if w::icon_button(ui, icons::CLOSE, "Close (Esc)").clicked() {
                        ui.close();
                    }
                });
            });
            ui.add_space(14.0);
            body(ui)
        });
    let close = matches!(resp.inner, Outcome::Close) || resp.should_close();
    !close
}

fn field(ui: &mut Ui, label: &str) {
    let p = theme::pal(ui);
    ui.add_space(6.0);
    ui.label(RichText::new(label).font(theme::semibold(12.5)).color(p.muted));
}

fn footer(ui: &mut Ui, confirm: &str, enabled: bool, danger: bool) -> Option<bool> {
    ui.add_space(18.0);
    let mut result = None;
    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
        let resp = ui
            .add_enabled_ui(enabled, |ui| {
                if danger {
                    w::danger_button(ui, None, confirm)
                } else {
                    w::primary_button(ui, None, confirm)
                }
            })
            .inner;
        if resp.clicked() {
            result = Some(true);
        }
        if w::secondary_button(ui, None, "Cancel").clicked() {
            result = Some(false);
        }
    });
    result
}

/// Renders the dialog; returns false once it should close.
pub fn show(ctx: &egui::Context, d: &mut Dialog, s: &AppState, out: &mut Vec<Command>) -> bool {
    match d {
        Dialog::NewTask(f) => modal(ctx, "dlg-new-task", 560.0, "New task", |ui| {
            field(ui, "Title");
            let title = ui.add(
                egui::TextEdit::singleline(&mut f.title)
                    .hint_text("What should Claude do?")
                    .desired_width(f32::INFINITY),
            );
            if title.ctx.memory(|m| m.focused().is_none()) {
                title.request_focus();
            }
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    field(ui, "Repository");
                    forms::repo_combo(ui, "nt-repo", s, &mut f.repo_id, None, 240.0);
                });
                ui.vertical(|ui| {
                    field(ui, "Workflow");
                    forms::workflow_combo(ui, "nt-wf", s, &mut f.workflow, 180.0);
                });
                ui.vertical(|ui| {
                    field(ui, "Priority");
                    forms::priority_combo(ui, "nt-pri", &mut f.priority);
                });
            });
            field(ui, "Instructions");
            ui.add(
                egui::TextEdit::multiline(&mut f.description)
                    .hint_text("Context, acceptance criteria, links… (Markdown)")
                    .desired_rows(7)
                    .desired_width(f32::INFINITY),
            );
            let candidates: Vec<_> = s.tasks.iter().filter(|t| !t.status.is_terminal()).collect();
            if !candidates.is_empty() {
                field(ui, "Runs after");
                ui.horizontal_wrapped(|ui| {
                    for t in candidates.iter().take(12) {
                        let mut on = f.depends_on.contains(&t.id);
                        if ui
                            .checkbox(&mut on, format!("#{} {}", t.id, cp_core::truncate(&t.title, 28)))
                            .changed()
                        {
                            if on {
                                f.depends_on.push(t.id)
                            } else {
                                f.depends_on.retain(|x| *x != t.id)
                            }
                        }
                    }
                });
            }
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                w::toggle(ui, &mut f.start_now);
                ui.label("Approve now (skip the approval step)");
            });
            let valid = !f.title.trim().is_empty() && f.repo_id.is_some();
            let submit = footer(ui, "Create task", valid, false);
            let enter = valid && ui.input(|i| i.key_pressed(egui::Key::Enter) && i.modifiers.command);
            match submit {
                Some(true) => {}
                Some(false) => return Outcome::Close,
                None if enter => {}
                None => return Outcome::Keep,
            }
            out.push(Command::CreateTask(NewTask {
                title: f.title.clone(),
                description: f.description.clone(),
                repo_id: f.repo_id,
                workflow: f.workflow.clone(),
                priority: f.priority,
                source: TaskSource::Manual,
                source_number: None,
                source_url: None,
                approved: f.start_now,
                depends_on: f.depends_on.clone(),
            }));
            Outcome::Close
        }),

        Dialog::NewSession(f) => modal(ctx, "dlg-new-session", 560.0, "New session", |ui| {
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    field(ui, "Repository");
                    forms::repo_combo(
                        ui,
                        "ns-repo",
                        s,
                        &mut f.repo_id,
                        Some("No repository (home folder)"),
                        260.0,
                    );
                });
                ui.vertical(|ui| {
                    field(ui, "Workflow");
                    forms::workflow_combo(ui, "ns-wf", s, &mut f.workflow, 200.0);
                });
            });
            field(ui, "Title (optional)");
            ui.add(egui::TextEdit::singleline(&mut f.title).desired_width(f32::INFINITY));
            field(ui, "First instruction");
            ui.add(
                egui::TextEdit::multiline(&mut f.prompt)
                    .hint_text("Ask Claude anything…")
                    .desired_rows(6)
                    .desired_width(f32::INFINITY),
            );
            if f.repo_id.is_some() {
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    w::toggle(ui, &mut f.use_worktree);
                    ui.label("Work in an isolated worktree on a new branch");
                });
                if !f.use_worktree {
                    w::faint(
                        ui,
                        "The session runs in the main checkout. Fine for questions and reviews; avoid for edits while other agents work.",
                    );
                }
            }
            let valid = !f.prompt.trim().is_empty();
            match footer(ui, "Start session", valid, false) {
                Some(true) => {
                    out.push(Command::StartSession {
                        repo_id: f.repo_id,
                        title: f.title.clone(),
                        prompt: f.prompt.clone(),
                        workflow: f.workflow.clone(),
                        use_worktree: f.use_worktree,
                    });
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),

        Dialog::Confirm(c) => modal(ctx, "dlg-confirm", 460.0, &c.title.clone(), |ui| {
            w::prose(ui, &c.body);
            match footer(ui, &c.confirm, true, c.danger) {
                Some(true) => {
                    out.append(&mut c.commands);
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),

        Dialog::Github(form) => github_dialog(ctx, form, s, out),

        Dialog::NewProject(name) => modal(ctx, "dlg-project", 420.0, "New project", |ui| {
            field(ui, "Name");
            ui.add(
                egui::TextEdit::singleline(name)
                    .hint_text("e.g. Website")
                    .desired_width(f32::INFINITY),
            );
            match footer(ui, "Create", !name.trim().is_empty(), false) {
                Some(true) => {
                    out.push(Command::AddProject(name.clone()));
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),

        Dialog::NewWorkflow { name, description } => modal(ctx, "dlg-workflow", 460.0, "New workflow", |ui| {
            field(ui, "Name");
            ui.add(
                egui::TextEdit::singleline(name)
                    .hint_text("e.g. Release prep")
                    .desired_width(f32::INFINITY),
            );
            field(ui, "Description");
            ui.add(egui::TextEdit::singleline(description).desired_width(f32::INFINITY));
            match footer(ui, "Create", !name.trim().is_empty(), false) {
                Some(true) => {
                    out.push(Command::AddWorkflow {
                        key: String::new(),
                        name: name.clone(),
                        description: description.clone(),
                    });
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),

        Dialog::NewRule {
            scope,
            repo_id,
            workflow,
            name,
        } => modal(ctx, "dlg-rule", 460.0, "New rule", |ui| {
            let scope_text = match scope {
                RuleScope::Global => "Applies to every session.".to_string(),
                RuleScope::Repo => format!(
                    "Applies to sessions in {}.",
                    s.repo(*repo_id).map(|r| r.name.as_str()).unwrap_or("this repository")
                ),
                RuleScope::Workflow => format!(
                    "Applies to {} sessions.",
                    workflow
                        .as_deref()
                        .map(|k| s.workflow_name(k))
                        .unwrap_or("this workflow")
                ),
            };
            w::muted(ui, scope_text);
            field(ui, "Name");
            ui.add(
                egui::TextEdit::singleline(name)
                    .hint_text("e.g. Testing conventions")
                    .desired_width(f32::INFINITY),
            );
            match footer(ui, "Create", !name.trim().is_empty(), false) {
                Some(true) => {
                    out.push(Command::AddRule {
                        scope: *scope,
                        repo_id: *repo_id,
                        workflow: workflow.clone(),
                        name: name.clone(),
                        body: String::new(),
                    });
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),

        Dialog::Shortcuts => modal(ctx, "dlg-shortcuts", 480.0, "Keyboard shortcuts", |ui| {
            let rows = [
                ("Command palette", "Ctrl K"),
                ("New task", "Ctrl N"),
                ("New session", "Ctrl Shift N"),
                ("Go to page 1–10", "Ctrl 1 … Ctrl 0"),
                ("Settings", "Ctrl ,"),
                ("Toggle sidebar", "Ctrl B"),
                ("Toggle theme", "Ctrl Shift L"),
                ("Send message", "Ctrl Enter"),
                ("Save rule", "Ctrl S"),
                ("Timeline: zoom / pan", "Ctrl+Wheel / Drag"),
                ("Timeline: select range", "Shift+Drag"),
                ("Close dialog", "Esc"),
            ];
            egui::Grid::new("shortcuts")
                .num_columns(2)
                .spacing([40.0, 10.0])
                .show(ui, |ui| {
                    for (what, keys) in rows {
                        ui.label(what);
                        w::key_hint(ui, keys);
                        ui.end_row();
                    }
                });
            Outcome::Keep
        }),
    }
}

fn github_dialog(ctx: &egui::Context, form: &mut GithubForm, s: &AppState, out: &mut Vec<Command>) -> bool {
    let repo_name = |id: Id| s.repo(Some(id)).and_then(|r| r.github.clone()).unwrap_or_default();
    match form {
        GithubForm::Merge {
            repo_id,
            number,
            title,
            method,
            delete_branch,
        } => modal(ctx, "dlg-merge", 500.0, &format!("Merge PR #{number}"), |ui| {
            w::muted(ui, format!("{} · {}", repo_name(*repo_id), title));
            ui.add_space(8.0);
            w::warning_banner(
                ui,
                "This merges the pull request on GitHub. It cannot be undone from Craft Pilot.",
            );
            field(ui, "Merge method");
            for m in MergeMethod::ALL {
                ui.radio_value(method, m, m.label());
            }
            ui.add_space(4.0);
            ui.checkbox(delete_branch, "Delete the branch after merging");
            match footer(ui, "Merge pull request", true, true) {
                Some(true) => {
                    out.push(Command::GithubWrite {
                        repo_id: *repo_id,
                        op: WriteOp::MergePr {
                            number: *number,
                            method: *method,
                            delete_branch: *delete_branch,
                        },
                    });
                    Outcome::Close
                }
                Some(false) => Outcome::Close,
                None => Outcome::Keep,
            }
        }),
        GithubForm::Approve { repo_id, number, body } => {
            modal(ctx, "dlg-approve", 500.0, &format!("Approve PR #{number}"), |ui| {
                w::muted(ui, repo_name(*repo_id));
                field(ui, "Review comment (optional)");
                ui.add(
                    egui::TextEdit::multiline(body)
                        .desired_rows(4)
                        .desired_width(f32::INFINITY),
                );
                match footer(ui, "Submit approval", true, false) {
                    Some(true) => {
                        out.push(Command::GithubWrite {
                            repo_id: *repo_id,
                            op: WriteOp::ApprovePr {
                                number: *number,
                                body: body.clone(),
                            },
                        });
                        Outcome::Close
                    }
                    Some(false) => Outcome::Close,
                    None => Outcome::Keep,
                }
            })
        }
        GithubForm::Comment {
            repo_id,
            number,
            is_pr,
            body,
        } => {
            let kind = if *is_pr { "PR" } else { "issue" };
            modal(
                ctx,
                "dlg-comment",
                520.0,
                &format!("Comment on {kind} #{number}"),
                |ui| {
                    w::muted(ui, repo_name(*repo_id));
                    field(ui, "Comment (Markdown)");
                    ui.add(
                        egui::TextEdit::multiline(body)
                            .desired_rows(6)
                            .desired_width(f32::INFINITY),
                    );
                    match footer(ui, "Post comment", !body.trim().is_empty(), false) {
                        Some(true) => {
                            out.push(Command::GithubWrite {
                                repo_id: *repo_id,
                                op: WriteOp::Comment {
                                    number: *number,
                                    is_pr: *is_pr,
                                    body: body.clone(),
                                },
                            });
                            Outcome::Close
                        }
                        Some(false) => Outcome::Close,
                        None => Outcome::Keep,
                    }
                },
            )
        }
        GithubForm::Close {
            repo_id,
            number,
            is_pr,
            comment,
        } => {
            let kind = if *is_pr { "PR" } else { "issue" };
            modal(ctx, "dlg-close", 500.0, &format!("Close {kind} #{number}"), |ui| {
                w::muted(ui, repo_name(*repo_id));
                field(ui, "Closing comment (optional)");
                ui.add(
                    egui::TextEdit::multiline(comment)
                        .desired_rows(4)
                        .desired_width(f32::INFINITY),
                );
                match footer(ui, &format!("Close {kind}"), true, true) {
                    Some(true) => {
                        let op = if *is_pr {
                            WriteOp::ClosePr {
                                number: *number,
                                comment: comment.clone(),
                            }
                        } else {
                            WriteOp::CloseIssue {
                                number: *number,
                                comment: comment.clone(),
                            }
                        };
                        out.push(Command::GithubWrite { repo_id: *repo_id, op });
                        Outcome::Close
                    }
                    Some(false) => Outcome::Close,
                    None => Outcome::Keep,
                }
            })
        }
    }
}
