//! Activity feed (lifecycle, tasks, questions, decisions, builds, GitHub, errors, manual actions)
//! and the git audit log.

use cp_core::{Activity, ActivityKind, Level};
use cp_engine::AppState;
use egui::{Align, Layout, RichText, Ui};

use crate::app::{Ctx, Nav};
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{icons, util};

#[derive(Default)]
pub struct ActivityPage {
    audit: bool,
    kind: Option<ActivityKind>,
    problems_only: bool,
    search: String,
}

fn level_style(p: &theme::Palette, level: Level) -> (&'static str, egui::Color32) {
    match level {
        Level::Info => (icons::INFO, p.muted),
        Level::Success => (icons::CHECK, p.success),
        Level::Warning => (icons::WARNING, p.warning),
        Level::Error => (icons::ERROR, p.danger),
    }
}

/// Compact activity row; returns true when clicked.
pub fn activity_row(ui: &mut Ui, a: &Activity, s: &AppState) -> bool {
    let p = pal(ui);
    let (glyph, color) = level_style(p, a.level);
    let clickable = a.session_id.is_some() || a.task_id.is_some();
    let resp = w::list_row(ui, egui::Id::unique(("activity", a.id, a.at)), false, |ui| {
        w::split_row(
            ui,
            |ui| {
                ui.label(RichText::new(a.kind.label()).size(11.5).color(p.faint));
                if let Some(r) = s.repo(a.repo_id) {
                    ui.label(RichText::new(&r.name).size(11.5).color(p.faint));
                }
            },
            |ui| {
                w::icon(ui, glyph, 12.0, color);
                ui.label(RichText::new(util::clock(a.at)).font(theme::mono(11.5)).color(p.faint));
                ui.add(egui::Label::new(RichText::new(&a.message).color(p.text)).truncate())
                    .on_hover_text(&a.message);
            },
        );
    });
    clickable && resp.clicked()
}

impl ActivityPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        w::page_header(ui, "Activity", "Everything that happened, newest first.", |ui| {
            w::search_field(ui, &mut self.search, "Filter", 180.0);
        });
        ui.horizontal_wrapped(|ui| {
            let mut audit = self.audit;
            w::segmented(ui, &mut audit, &[(false, "Feed"), (true, "Git audit")]);
            self.audit = audit;
            if !self.audit {
                ui.add_space(8.0);
                if w::chip(ui, "All", None, self.kind.is_none()).clicked() {
                    self.kind = None;
                }
                for k in ActivityKind::ALL {
                    if w::chip(ui, k.label(), None, self.kind == Some(*k)).clicked() {
                        self.kind = Some(*k);
                    }
                }
                ui.checkbox(&mut self.problems_only, "Warnings & errors");
            }
        });
        ui.add_space(10.0);
        let q = self.search.to_lowercase();

        if self.audit {
            egui::ScrollArea::vertical().id_salt("audit").auto_shrink([false, false]).show(ui, |ui| {
                if s.git_audit.is_empty() {
                    w::empty_state(ui, icons::BRANCH, "No git actions yet", "Every git and gh command Craft Pilot runs — and every one an agent runs — is recorded here.", None);
                }
                for a in s.git_audit.iter().filter(|a| q.is_empty() || a.command.to_lowercase().contains(&q) || a.actor.contains(&q)) {
                    let failed = a.exit_code.is_some_and(|c| c != 0);
                    w::card(ui, |ui| {
                        ui.horizontal(|ui| {
                            w::icon(ui, icons::BRANCH, 12.0, if failed { p.danger } else { p.muted });
                            ui.add(egui::Label::new(RichText::new(&a.command).font(theme::mono(12.5)).color(p.text)).truncate()).on_hover_text(&a.command);
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                w::faint(ui, util::date_time(a.at));
                                match a.exit_code {
                                    Some(0) => w::pill(ui, "ok", p.success),
                                    Some(c) => w::pill(ui, &format!("exit {c}"), p.danger),
                                    None => w::pill(ui, "agent", p.info),
                                };
                                let actor = if a.actor.starts_with("agent:") { "Claude" } else { "Craft Pilot" };
                                ui.label(RichText::new(actor).size(12.0).color(p.muted));
                            });
                        });
                        let repo = s.repo(a.repo_id).map(|r| r.name.as_str()).unwrap_or("");
                        w::faint(ui, format!("{repo}  {}", a.cwd));
                        if !a.output.trim().is_empty() {
                            egui::CollapsingHeader::new(RichText::new("Output").size(12.0)).id_salt(("audit-out", a.id)).show(ui, |ui| w::code_block(ui, &a.output, 200.0));
                        }
                    });
                    ui.add_space(6.0);
                }
            });
            return;
        }

        let items: Vec<&Activity> = s
            .activity
            .iter()
            .filter(|a| self.kind.is_none_or(|k| a.kind == k))
            .filter(|a| !self.problems_only || matches!(a.level, Level::Warning | Level::Error))
            .filter(|a| q.is_empty() || a.message.to_lowercase().contains(&q))
            .collect();
        egui::ScrollArea::vertical().id_salt("activity-feed").auto_shrink([false, false]).show(ui, |ui| {
            if items.is_empty() {
                w::empty_state(ui, icons::HISTORY, "Nothing here yet", "Session lifecycle, task changes, questions, decisions, builds, GitHub updates and errors appear here as they happen.", None);
                return;
            }
            let mut day = String::new();
            for a in items {
                let d = util::day_label(a.at);
                if d != day {
                    ui.add_space(8.0);
                    w::section_label(ui, &d);
                    ui.add_space(2.0);
                    day = d;
                }
                if activity_row(ui, a, s) {
                    if let Some(sid) = &a.session_id {
                        cx.go(Nav::Session(sid.clone()));
                    } else if let Some(t) = a.task_id {
                        cx.go(Nav::Task(t));
                    }
                }
            }
        });
    }
}
