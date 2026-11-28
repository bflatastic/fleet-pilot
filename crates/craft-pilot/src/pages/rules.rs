//! Rules & directives: layered Markdown rules with version history and a composition preview.

use std::path::PathBuf;
use std::sync::mpsc;

use cp_core::{Id, Rule, RuleScope, rules};
use cp_engine::{AppState, Command, prompt};
use egui::{Align, Layout, RichText, Ui};

use crate::app::Ctx;
use crate::dialogs::Dialog;
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{forms, icons, util};

struct Editor {
    id: Id,
    name: String,
    enabled: bool,
    body: String,
    note: String,
    /// Version the editor was loaded from, to detect external changes.
    base_version: i64,
}

impl Editor {
    fn from(rule: &Rule) -> Self {
        Self {
            id: rule.id,
            name: rule.name.clone(),
            enabled: rule.enabled,
            body: rule.body.clone(),
            note: String::new(),
            base_version: rule.version,
        }
    }
    fn dirty(&self, rule: &Rule) -> bool {
        self.name != rule.name || self.enabled != rule.enabled || self.body != rule.body
    }
}

#[derive(Default)]
pub struct RulesPage {
    selected: Option<Id>,
    editor: Option<Editor>,
    viewing_version: Option<i64>,
    preview: bool,
    preview_repo: Option<Id>,
    preview_workflow: Option<String>,
    picker: Option<mpsc::Receiver<Option<PathBuf>>>,
    versions_requested: Option<Id>,
}

impl RulesPage {
    pub fn select(&mut self, id: Id) {
        self.selected = Some(id);
        self.editor = None;
        self.viewing_version = None;
        self.preview = false;
    }

    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        if let Some(rx) = &self.picker
            && let Ok(result) = rx.try_recv()
        {
            if let (Some(path), Some(rule)) = (result, self.selected.and_then(|id| s.rules.iter().find(|r| r.id == id)))
            {
                cx.send(Command::ImportRuleFile {
                    path,
                    scope: rule.scope,
                    repo_id: rule.repo_id,
                    workflow: rule.workflow.clone(),
                });
            }
            self.picker = None;
        }
        let enabled = s
            .rules
            .iter()
            .filter(|r| r.enabled && !r.body.trim().is_empty())
            .count();
        w::page_header(
            ui,
            "Rules",
            &format!("{enabled} active rules across global, repository and workflow scopes"),
            |ui| {
                if ui
                    .add(egui::Button::new(RichText::new("Preview composition").size(13.0)).selected(self.preview))
                    .clicked()
                {
                    self.preview = !self.preview;
                }
                if w::secondary_button(ui, Some(icons::ADD), "New workflow").clicked() {
                    cx.open(Dialog::NewWorkflow {
                        name: String::new(),
                        description: String::new(),
                    });
                }
            },
        );

        let p = pal(ui);
        egui::Panel::left("rules-tree")
            .resizable(true)
            .default_size(290.0)
            .size_range(220.0..=420.0)
            .show_separator_line(false)
            .frame(egui::Frame::new().inner_margin(egui::Margin {
                left: 0,
                right: 16,
                top: 0,
                bottom: 0,
            }))
            .show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .id_salt("rules-tree-scroll")
                    .auto_shrink([false, false])
                    .show(ui, |ui| self.tree(ui, cx));
            });
        egui::CentralPanel::no_frame()
            .frame(
                egui::Frame::new()
                    .fill(p.surface)
                    .stroke(egui::Stroke::new(1.0, p.border))
                    .corner_radius(theme::RADIUS_LG)
                    .inner_margin(egui::Margin::same(20)),
            )
            .show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .id_salt("rules-main")
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        if self.preview {
                            self.composition(ui, s);
                        } else {
                            self.editor_ui(ui, cx);
                        }
                    });
            });
    }

    fn tree(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let group = |ui: &mut Ui,
                     this: &mut Self,
                     cx: &mut Ctx,
                     title: &str,
                     scope: RuleScope,
                     repo: Option<Id>,
                     wf: Option<String>,
                     list: Vec<&Rule>| {
            ui.horizontal(|ui| {
                w::section_label(ui, title);
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if w::icon_button(ui, icons::ADD, "New rule here").clicked() {
                        cx.open(Dialog::NewRule {
                            scope,
                            repo_id: repo,
                            workflow: wf.clone(),
                            name: String::new(),
                        });
                    }
                });
            });
            for rule in list {
                this.rule_row(ui, cx, rule);
            }
            ui.add_space(10.0);
        };
        group(
            ui,
            self,
            cx,
            "Global",
            RuleScope::Global,
            None,
            None,
            s.rules.iter().filter(|r| r.scope == RuleScope::Global).collect(),
        );
        for repo in &s.repos {
            let list: Vec<&Rule> = s
                .rules
                .iter()
                .filter(|r| r.scope == RuleScope::Repo && r.repo_id == Some(repo.id))
                .collect();
            group(ui, self, cx, &repo.name, RuleScope::Repo, Some(repo.id), None, list);
        }
        ui.add_space(4.0);
        ui.label(
            RichText::new("Workflows")
                .font(theme::semibold(13.0))
                .color(pal(ui).muted),
        );
        ui.add_space(4.0);
        for wf in &s.workflows {
            let list: Vec<&Rule> = s
                .rules
                .iter()
                .filter(|r| r.scope == RuleScope::Workflow && r.workflow.as_deref() == Some(&wf.key))
                .collect();
            group(
                ui,
                self,
                cx,
                &wf.name,
                RuleScope::Workflow,
                None,
                Some(wf.key.clone()),
                list,
            );
        }
    }

    fn rule_row(&mut self, ui: &mut Ui, cx: &mut Ctx, rule: &Rule) {
        let p = pal(ui);
        let selected = self.selected == Some(rule.id);
        let resp = w::list_row(ui, egui::Id::unique(("rule", rule.id)), selected, |ui| {
            let empty = rule.body.trim().is_empty();
            let color = if !rule.enabled || empty { p.faint } else { p.text };
            let tag = if !rule.enabled {
                "off".to_string()
            } else if empty {
                "empty".to_string()
            } else {
                format!("v{}", rule.version)
            };
            w::split_row(
                ui,
                |ui| {
                    ui.label(RichText::new(tag).font(theme::mono(11.0)).color(p.faint));
                },
                |ui| {
                    ui.add(egui::Label::new(RichText::new(&rule.name).color(color)).truncate());
                },
            );
        });
        if resp.clicked() && !selected {
            let dirty = self
                .editor
                .as_ref()
                .zip(self.selected.and_then(|id| cx.s.rules.iter().find(|r| r.id == id)))
                .is_some_and(|(e, r)| e.dirty(r));
            if dirty {
                cx.toast(
                    cp_core::Level::Warning,
                    "Save or revert your changes before switching rules",
                );
            } else {
                self.select(rule.id);
            }
        }
    }

    fn editor_ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        let Some(rule) = self.selected.and_then(|id| s.rules.iter().find(|r| r.id == id)) else {
            w::empty_state(
                ui,
                icons::RULES,
                "Shape how Claude works",
                "Rules are Markdown directives appended to each session's system prompt, from global to repository to workflow. Every edit is versioned and each session records the versions it used.",
                None,
            );
            return;
        };
        if self.editor.as_ref().is_none_or(|e| e.id != rule.id) {
            self.editor = Some(Editor::from(rule));
        }
        if self.versions_requested != Some(rule.id) {
            self.versions_requested = Some(rule.id);
            cx.send(Command::LoadRuleVersions(rule.id));
        }
        let editor = self.editor.as_mut().expect("set above");
        let dirty = editor.dirty(rule);
        let scope = match rule.scope {
            RuleScope::Global => "Global · every session".to_string(),
            RuleScope::Repo => format!(
                "Repository · {}",
                s.repo(rule.repo_id).map(|r| r.name.as_str()).unwrap_or("?")
            ),
            RuleScope::Workflow => format!(
                "Workflow · {}",
                rule.workflow.as_deref().map(|k| s.workflow_name(k)).unwrap_or("?")
            ),
        };

        ui.horizontal(|ui| {
            ui.add(
                egui::TextEdit::singleline(&mut editor.name)
                    .font(theme::display(22.0))
                    .frame(egui::Frame::new())
                    .desired_width(ui.available_width() - 260.0),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let save = ui
                    .add_enabled_ui(dirty, |ui| w::primary_button(ui, Some(icons::CHECK), "Save version"))
                    .inner
                    .on_hover_text("Ctrl S");
                let shortcut = dirty
                    && ui.input_mut(|i| {
                        i.consume_shortcut(&egui::KeyboardShortcut::new(egui::Modifiers::COMMAND, egui::Key::S))
                    });
                if save.clicked() || shortcut {
                    cx.send(Command::SaveRule {
                        id: rule.id,
                        name: editor.name.clone(),
                        enabled: editor.enabled,
                        body: editor.body.clone(),
                        note: editor.note.clone(),
                    });
                    editor.note.clear();
                }
                if dirty && w::ghost_button(ui, None, "Revert").clicked() {
                    *editor = Editor::from(rule);
                }
            });
        });
        ui.horizontal(|ui| {
            w::pill(ui, &scope, p.muted);
            w::faint(ui, format!("v{} · edited {}", rule.version, util::ago(rule.updated_at)));
            if rule.version != editor.base_version && !dirty {
                editor.base_version = rule.version;
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if w::ghost_button(ui, Some(icons::DELETE), "Delete").clicked() {
                    cx.confirm(&format!("Delete “{}”?", rule.name), "The rule and its version history are deleted. Past sessions keep the text they were started with.", "Delete rule", true, vec![Command::DeleteRule(rule.id)]);
                }
                if w::ghost_button(ui, Some(icons::IMPORT), "Import file…").on_hover_text("Create a rule in this scope from a Markdown file").clicked() && self.picker.is_none() {
                    let (tx, rx) = mpsc::channel();
                    self.picker = Some(rx);
                    let ctx = ui.ctx().clone();
                    std::thread::spawn(move || {
                        let _ = tx.send(rfd::FileDialog::new().add_filter("Markdown", &["md", "markdown", "txt"]).pick_file());
                        ctx.request_repaint();
                    });
                }
                ui.label("Enabled");
                w::toggle(ui, &mut editor.enabled);
            });
        });
        if rule.scope == RuleScope::Repo && rule.name == "Imported: CLAUDE.md" {
            ui.add_space(6.0);
            w::info_banner(
                ui,
                "Claude Code already reads CLAUDE.md from the worktree, so this copy starts disabled. Enable it only if you want it repeated in the system prompt.",
            );
        }
        ui.add_space(10.0);
        let rows = ((ui.available_height() - 140.0) / 18.0).max(14.0) as usize;
        egui::Frame::new().fill(p.code_bg).stroke(egui::Stroke::new(1.0, p.border)).corner_radius(theme::RADIUS).inner_margin(egui::Margin::same(10)).show(ui, |ui| {
            ui.add(
                egui::TextEdit::multiline(&mut editor.body)
                    .font(theme::mono(13.0))
                    .frame(egui::Frame::new())
                    .hint_text("Write Markdown directives for Claude. Use {{branch}}, {{repo}}, {{task.title}}… for context.")
                    .desired_rows(rows.min(40))
                    .desired_width(f32::INFINITY)
                    .code_editor(),
            );
        });
        ui.add_space(6.0);
        ui.add(
            egui::TextEdit::singleline(&mut editor.note)
                .hint_text("Change note for this version (optional)")
                .desired_width(f32::INFINITY),
        );
        ui.add_space(12.0);
        egui::CollapsingHeader::new(RichText::new("Template variables").font(theme::semibold(12.5)))
            .id_salt("rule-vars")
            .show(ui, |ui| {
                egui::Grid::new("vars")
                    .num_columns(2)
                    .spacing([16.0, 4.0])
                    .show(ui, |ui| {
                        for (k, d) in prompt::VARIABLES {
                            ui.label(
                                RichText::new(format!("{{{{{k}}}}}"))
                                    .font(theme::mono(12.0))
                                    .color(p.accent),
                            );
                            ui.label(RichText::new(*d).size(12.5).color(p.muted));
                            ui.end_row();
                        }
                    });
            });
        ui.add_space(8.0);
        self.history(ui, s, rule);
    }

    fn history(&mut self, ui: &mut Ui, s: &AppState, rule: &Rule) {
        let p = pal(ui);
        w::section_label(ui, "Version history");
        ui.add_space(4.0);
        let Some(versions) = s.rule_versions.get(&rule.id) else {
            w::loading(ui, "Loading versions…");
            return;
        };
        for v in versions {
            let open = self.viewing_version == Some(v.version);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(format!("v{}", v.version))
                        .font(theme::mono(12.0))
                        .color(if v.version == rule.version { p.accent } else { p.text }),
                );
                w::faint(ui, util::date_time(v.created_at));
                ui.label(RichText::new(&v.note).size(12.5).color(p.muted));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if v.version != rule.version
                        && w::ghost_button(ui, None, "Restore")
                            .on_hover_text("Load into the editor; save to make it the new version")
                            .clicked()
                        && let Some(e) = self.editor.as_mut()
                    {
                        e.body = v.body.clone();
                        e.note = format!("Restored v{}", v.version);
                    }
                    if w::ghost_button(ui, None, if open { "Hide" } else { "View" }).clicked() {
                        self.viewing_version = if open { None } else { Some(v.version) };
                    }
                });
            });
            if open {
                w::code_block(ui, if v.body.is_empty() { "(empty)" } else { &v.body }, 260.0);
            }
        }
    }

    fn composition(&mut self, ui: &mut Ui, s: &AppState) {
        let p = pal(ui);
        ui.label(
            RichText::new("Composition preview")
                .font(theme::display(22.0))
                .color(p.text),
        );
        w::muted(
            ui,
            "Exactly what a new session would receive as its appended system prompt.",
        );
        ui.add_space(10.0);
        ui.horizontal(|ui| {
            forms::repo_combo(ui, "prev-repo", s, &mut self.preview_repo, Some("No repository"), 200.0);
            forms::workflow_combo(ui, "prev-wf", s, &mut self.preview_workflow, 200.0);
        });
        ui.add_space(10.0);
        let repo = s.repo(self.preview_repo);
        let vars = prompt::vars(
            None,
            repo,
            Some("cp/123-example"),
            "<worktree path>",
            self.preview_workflow.as_deref(),
        );
        let applicable = rules::applicable(&s.rules, self.preview_repo, self.preview_workflow.as_deref());
        let composed = rules::compose(&applicable, &vars);
        ui.horizontal_wrapped(|ui| {
            for r in &composed.used {
                w::pill(ui, &format!("{} v{}", r.name, r.version), p.accent);
            }
        });
        ui.add_space(8.0);
        if composed.text.is_empty() {
            w::faint(ui, "No enabled rules with content apply to this combination.");
        } else {
            w::code_block(ui, &composed.text, f32::INFINITY);
        }
    }
}
