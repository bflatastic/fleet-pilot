//! Repository registry: projects, branches, worktrees, rules and activity per repository.

use std::path::PathBuf;
use std::sync::mpsc;

use cp_core::{Id, Repo, RuleScope};
use cp_engine::{AppState, Command, Loadable};
use egui::{Align, Layout, RichText, Ui};

use super::{detail_header, detail_panel, list_area};
use crate::app::{Ctx, Nav, Page};
use crate::dialogs::Dialog;
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{icons, util};

#[derive(Default)]
pub struct ReposPage {
    pub selected: Option<Id>,
    picker: Option<mpsc::Receiver<Option<PathBuf>>>,
    add_to_project: Option<Id>,
}

impl ReposPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        // Folder picker runs on its own thread so the UI keeps painting.
        if let Some(rx) = &self.picker
            && let Ok(result) = rx.try_recv()
        {
            if let Some(path) = result {
                cx.send(Command::AddRepo {
                    path,
                    project_id: self.add_to_project,
                });
                cx.toast(cp_core::Level::Info, "Inspecting repository…");
            }
            self.picker = None;
        }
        w::page_header(
            ui,
            "Repositories",
            &format!("{} registered · {} projects", s.repos.len(), s.projects.len()),
            |ui| {
                if w::primary_button(ui, Some(icons::ADD), "Add repository").clicked() {
                    self.pick_folder(ui.ctx().clone(), None);
                }
                if w::secondary_button(ui, Some(icons::FOLDER), "New project").clicked() {
                    cx.open(Dialog::NewProject(String::new()));
                }
            },
        );
        if let Some(id) = self.selected.filter(|id| s.repo(Some(*id)).is_some()) {
            detail_panel(ui, "repo-detail", |ui| self.detail(ui, cx, id));
        }
        list_area(ui, |ui| self.list(ui, cx));
    }

    fn pick_folder(&mut self, ctx: egui::Context, project: Option<Id>) {
        if self.picker.is_some() {
            return;
        }
        let (tx, rx) = mpsc::channel();
        self.picker = Some(rx);
        self.add_to_project = project;
        std::thread::spawn(move || {
            let picked = rfd::FileDialog::new()
                .set_title("Choose a Git repository")
                .pick_folder();
            let _ = tx.send(picked);
            ctx.request_repaint();
        });
    }

    fn list(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        if s.repos.is_empty() {
            if w::empty_state(
                ui,
                icons::FOLDER,
                "No repositories yet",
                "Pick a local Git checkout. Craft Pilot reads its branches and worktrees, connects its GitHub remote, and runs agents in isolated worktrees next to it.",
                Some("Add repository"),
            ) {
                self.pick_folder(ui.ctx().clone(), None);
            }
            return;
        }
        egui::ScrollArea::vertical()
            .id_salt("repos-list")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for project in &s.projects {
                    let repos: Vec<&Repo> = s.repos.iter().filter(|r| r.project_id == Some(project.id)).collect();
                    ui.horizontal(|ui| {
                        w::section_label(ui, &project.name);
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            if repos.is_empty() && w::icon_button(ui, icons::DELETE, "Delete empty project").clicked() {
                                cx.send(Command::DeleteProject(project.id));
                            }
                            if w::icon_button(ui, icons::ADD, "Add a repository to this project").clicked() {
                                self.pick_folder(ui.ctx().clone(), Some(project.id));
                            }
                        });
                    });
                    if repos.is_empty() {
                        w::faint(ui, "No repositories in this project yet.");
                    }
                    for r in repos {
                        self.row(ui, cx, r);
                    }
                    ui.add_space(12.0);
                }
                let loose: Vec<&Repo> = s
                    .repos
                    .iter()
                    .filter(|r| r.project_id.is_none_or(|p| !s.projects.iter().any(|x| x.id == p)))
                    .collect();
                if !loose.is_empty() {
                    if !s.projects.is_empty() {
                        w::section_label(ui, "No project");
                    }
                    for r in loose {
                        self.row(ui, cx, r);
                    }
                }
            });
    }

    fn row(&mut self, ui: &mut Ui, cx: &mut Ctx, r: &Repo) {
        let s = cx.s;
        let p = pal(ui);
        let live = s.live_sessions().filter(|x| x.repo_id == Some(r.id)).count();
        let dirty = s
            .repo_info
            .get(&r.id)
            .and_then(|i| i.ready())
            .map(|i| i.dirty_files)
            .unwrap_or(0);
        let resp = w::list_row(
            ui,
            egui::Id::unique(("repo-row", r.id)),
            self.selected == Some(r.id),
            |ui| {
                w::split_row(
                    ui,
                    |ui| {
                        if live > 0 {
                            w::pill(ui, &format!("{live} running"), p.accent);
                        }
                        if dirty > 0 {
                            w::pill(ui, &format!("{dirty} uncommitted"), p.warning);
                        }
                        if let Some(gh) = &r.github {
                            ui.label(RichText::new(gh).size(12.0).color(p.muted));
                        } else {
                            w::pill(ui, "No GitHub remote", p.faint);
                        }
                    },
                    |ui| {
                        w::icon(ui, icons::FOLDER, 15.0, p.accent);
                        ui.vertical(|ui| {
                            ui.label(RichText::new(&r.name).font(theme::semibold(14.0)).color(p.text));
                            ui.add(
                                egui::Label::new(RichText::new(&r.path).font(theme::mono(11.5)).color(p.faint))
                                    .truncate(),
                            );
                        });
                    },
                );
            },
        );
        if resp.clicked() {
            self.selected = Some(r.id);
        }
    }

    fn detail(&mut self, ui: &mut Ui, cx: &mut Ctx, id: Id) {
        let s = cx.s;
        let p = pal(ui);
        let Some(r) = s.repo(Some(id)) else { return };
        if detail_header(ui, &r.name) {
            self.selected = None;
            return;
        }
        ui.horizontal(|ui| {
            ui.add(egui::Label::new(RichText::new(&r.path).font(theme::mono(12.0)).color(p.muted)).truncate());
            if w::icon_button(ui, icons::FOLDER, "Open in Explorer").clicked() {
                util::open_path(&r.path);
            }
        });
        ui.add_space(10.0);
        ui.horizontal_wrapped(|ui| {
            if w::primary_button(ui, Some(icons::ADD), "New task here").clicked() {
                cx.open(Dialog::new_task(s, Some(id)));
            }
            if w::secondary_button(ui, Some(icons::TERMINAL), "New session").clicked() {
                cx.open(Dialog::new_session(Some(id)));
            }
            if w::secondary_button(ui, Some(icons::REFRESH), "Refresh").clicked() {
                cx.send(Command::RefreshRepo(id));
            }
            if w::secondary_button(ui, Some(icons::IMPORT), "Import rules").on_hover_text("Import CLAUDE.md, AGENTS.md, copilot instructions and CONTRIBUTING.md as versioned repository rules").clicked() {
                cx.send(Command::ImportRepoRules(id));
            }
            if w::ghost_button(ui, Some(icons::DELETE), "Remove").clicked() {
                cx.confirm(
                    &format!("Remove {}?", r.name),
                    "Craft Pilot forgets this repository and its rules. Nothing on disk is deleted: the checkout, worktrees and branches stay as they are.",
                    "Remove repository",
                    true,
                    vec![Command::RemoveRepo(id)],
                );
            }
        });
        ui.add_space(14.0);

        egui::Grid::new("repo-meta")
            .num_columns(2)
            .spacing([18.0, 8.0])
            .show(ui, |ui| {
                ui.label(RichText::new("Project").color(p.faint));
                let current = r
                    .project_id
                    .and_then(|pid| s.projects.iter().find(|x| x.id == pid))
                    .map(|x| x.name.clone())
                    .unwrap_or_else(|| "None".into());
                egui::ComboBox::from_id_salt("repo-project")
                    .selected_text(current)
                    .width(200.0)
                    .show_ui(ui, |ui| {
                        if ui.selectable_label(r.project_id.is_none(), "None").clicked() {
                            cx.send(Command::SetRepoProject {
                                repo_id: id,
                                project_id: None,
                            });
                        }
                        for proj in &s.projects {
                            if ui.selectable_label(r.project_id == Some(proj.id), &proj.name).clicked() {
                                cx.send(Command::SetRepoProject {
                                    repo_id: id,
                                    project_id: Some(proj.id),
                                });
                            }
                        }
                    });
                ui.end_row();
                ui.label(RichText::new("GitHub").color(p.faint));
                match &r.github {
                    Some(gh) => {
                        if ui.link(gh).clicked() {
                            ui.ctx()
                                .open_url(egui::OpenUrl::new_tab(format!("https://github.com/{gh}")));
                        }
                    }
                    None => {
                        ui.label(RichText::new("No GitHub remote on origin").color(p.faint));
                    }
                }
                ui.end_row();
                w::kv(ui, "Default branch", r.default_branch.clone());
                if let Some(Loadable::Ready(info)) = s.repo_info.get(&id) {
                    w::kv(
                        ui,
                        "Checked out",
                        info.current_branch.clone().unwrap_or_else(|| "detached".into()),
                    );
                    ui.label(RichText::new("Uncommitted").color(p.faint));
                    let color = if info.dirty_files > 0 { p.warning } else { p.text };
                    ui.label(RichText::new(format!("{} files", info.dirty_files)).color(color));
                    ui.end_row();
                }
                if let Some(g) = s.github.get(&id) {
                    ui.label(RichText::new("Open on GitHub").color(p.faint));
                    if ui
                        .link(format!("{} issues · {} pull requests", g.issues.len(), g.prs.len()))
                        .clicked()
                    {
                        cx.go(Nav::Page(Page::Github));
                    }
                    ui.end_row();
                }
            });
        ui.add_space(16.0);

        match s.repo_info.get(&id) {
            None | Some(Loadable::Loading) => w::loading(ui, "Reading branches and worktrees…"),
            Some(Loadable::Failed(e)) => w::error_banner(ui, e),
            Some(Loadable::Ready(info)) => {
                w::section_label(ui, &format!("Worktrees ({})", info.worktrees.len()));
                ui.add_space(4.0);
                for wt in &info.worktrees {
                    let main = wt
                        .path
                        .replace('\\', "/")
                        .eq_ignore_ascii_case(&info.root.replace('\\', "/"));
                    let task = s.tasks.iter().find(|t| {
                        t.worktree
                            .as_deref()
                            .is_some_and(|x| x.replace('\\', "/").eq_ignore_ascii_case(&wt.path.replace('\\', "/")))
                    });
                    w::card(ui, |ui| {
                        ui.horizontal(|ui| {
                            w::icon(ui, icons::BRANCH, 13.0, if main { p.muted } else { p.accent });
                            ui.vertical(|ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(wt.branch.clone().unwrap_or_else(|| "detached".into())).font(theme::semibold(13.0)).color(p.text));
                                    if main {
                                        w::pill(ui, "Main checkout", p.muted);
                                    }
                                    if wt.locked {
                                        w::pill(ui, "Locked", p.warning);
                                    }
                                    if wt.prunable {
                                        w::pill(ui, "Missing on disk", p.danger);
                                    }
                                    if let Some(t) = task
                                        && ui.link(RichText::new(format!("task #{}", t.id)).size(12.0)).clicked() {
                                            cx.go(Nav::Task(t.id));
                                        }
                                });
                                ui.add(egui::Label::new(RichText::new(&wt.path).font(theme::mono(11.5)).color(p.faint)).truncate());
                            });
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                if !main {
                                    let busy = task.is_some_and(|t| t.status.is_active());
                                    let resp = ui.add_enabled_ui(!busy, |ui| w::icon_button(ui, icons::DELETE, "Remove worktree")).inner;
                                    if resp.clicked() {
                                        cx.confirm(
                                            "Remove worktree?",
                                            &format!("Removes {} with `git worktree remove`. Git refuses if it has uncommitted changes, so nothing is lost; the branch is kept.", wt.path),
                                            "Remove",
                                            false,
                                            vec![Command::RemoveWorktree { repo_id: id, path: wt.path.clone(), force: false }],
                                        );
                                    }
                                    resp.context_menu(|ui| {
                                        if ui.button("Force remove (discard uncommitted changes)…").clicked() {
                                            cx.confirm(
                                                "Discard uncommitted changes?",
                                                &format!("Force-removes {} and permanently deletes any uncommitted changes in it. Commits on its branch are kept.", wt.path),
                                                "Force remove",
                                                true,
                                                vec![Command::RemoveWorktree { repo_id: id, path: wt.path.clone(), force: true }],
                                            );
                                            ui.close();
                                        }
                                    });
                                }
                                if w::icon_button(ui, icons::FOLDER, "Open in Explorer").clicked() {
                                    util::open_path(&wt.path);
                                }
                            });
                        });
                    });
                    ui.add_space(6.0);
                }
                ui.add_space(12.0);
                w::section_label(ui, &format!("Branches ({})", info.branches.len()));
                ui.add_space(4.0);
                ui.horizontal_wrapped(|ui| {
                    for b in info.branches.iter().take(80) {
                        let color = if b.starts_with("cp/") {
                            p.accent
                        } else if *b == r.default_branch {
                            p.success
                        } else {
                            p.muted
                        };
                        w::pill(ui, b, color);
                    }
                });
            }
        }
        ui.add_space(16.0);
        repo_rules(ui, cx, s, id);
        ui.add_space(16.0);
        let sessions: Vec<_> = s.sessions.iter().filter(|x| x.repo_id == Some(id)).take(8).collect();
        if !sessions.is_empty() {
            w::section_label(ui, "Recent sessions");
            ui.add_space(4.0);
            for sess in sessions {
                ui.horizontal(|ui| {
                    w::dot(ui, w::session_status_color(p, sess.status), false);
                    if ui.link(&sess.title).clicked() {
                        cx.go(Nav::Session(sess.id.clone()));
                    }
                    w::faint(ui, util::ago(sess.last_activity));
                });
            }
        }
    }
}

fn repo_rules(ui: &mut Ui, cx: &mut Ctx, s: &AppState, id: Id) {
    let p = pal(ui);
    ui.horizontal(|ui| {
        w::section_label(ui, "Repository rules");
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if w::icon_button(ui, icons::ADD, "New repository rule").clicked() {
                cx.open(Dialog::NewRule {
                    scope: RuleScope::Repo,
                    repo_id: Some(id),
                    workflow: None,
                    name: String::new(),
                });
            }
        });
    });
    ui.add_space(4.0);
    let rules: Vec<_> = s
        .rules
        .iter()
        .filter(|r| r.scope == RuleScope::Repo && r.repo_id == Some(id))
        .collect();
    if rules.is_empty() {
        w::faint(ui, "None yet. Import CLAUDE.md / AGENTS.md or add a rule.");
    }
    for rule in rules {
        ui.horizontal(|ui| {
            w::dot(ui, if rule.enabled { p.success } else { p.faint }, false);
            if ui.link(&rule.name).clicked() {
                cx.go(Nav::Rule(rule.id));
            }
            w::faint(
                ui,
                format!("v{}{}", rule.version, if rule.enabled { "" } else { " · disabled" }),
            );
        });
    }
}
