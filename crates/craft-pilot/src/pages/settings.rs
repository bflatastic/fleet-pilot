//! Application settings, edited as a draft and saved explicitly.

use cp_core::Settings;
use cp_engine::Command;
use egui::{Align, Frame, Layout, Margin, RichText, Stroke, Ui};

use crate::app::Ctx;
use crate::theme::{self, RADIUS, pal};
use crate::widgets as w;
use crate::{forms, icons, util};

const PERMISSION_MODES: [(&str, &str); 5] = [
    ("", "Use Claude Code settings"),
    ("manual", "Ask for every tool"),
    ("acceptEdits", "Auto-accept file edits"),
    ("auto", "Auto mode"),
    ("plan", "Plan first"),
];

#[derive(Default)]
pub struct SettingsPage {
    draft: Option<Settings>,
    /// Engine settings the draft was based on.
    seen: Option<Settings>,
}

fn env_row(ui: &mut Ui, name: &str, status: &Option<Result<String, String>>) {
    let p = pal(ui);
    ui.horizontal(|ui| {
        match status {
            None => {
                ui.spinner();
            }
            Some(Ok(_)) => {
                w::icon(ui, icons::CHECK, 12.0, p.success);
            }
            Some(Err(_)) => {
                w::icon(ui, icons::ERROR, 12.0, p.danger);
            }
        }
        ui.label(RichText::new(name).font(theme::semibold(13.0)));
        let text = match status {
            None => "Checking…".to_string(),
            Some(Ok(v)) => v.clone(),
            Some(Err(e)) => e.clone(),
        };
        ui.add(egui::Label::new(RichText::new(text).size(12.5).color(p.muted)).truncate());
    });
}

impl SettingsPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        // Follow changes made elsewhere (theme toggle, Resources page) unless there are unsaved edits.
        if self.seen.as_ref() != Some(&s.settings) {
            if self.draft.is_none() || self.draft == self.seen {
                self.draft = Some(s.settings.clone());
            }
            self.seen = Some(s.settings.clone());
        }
        let draft = self.draft.get_or_insert_with(|| s.settings.clone());
        let dirty = *draft != s.settings;
        w::page_header(
            ui,
            "Settings",
            "Preferences are stored locally in Craft Pilot's database.",
            |ui| {
                if ui
                    .add_enabled_ui(dirty, |ui| w::primary_button(ui, Some(icons::CHECK), "Save changes"))
                    .inner
                    .clicked()
                {
                    cx.send(Command::UpdateSettings(draft.clone()));
                    cx.toast(cp_core::Level::Success, "Settings saved");
                }
                if dirty && w::ghost_button(ui, None, "Discard").clicked() {
                    *draft = s.settings.clone();
                }
            },
        );

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.set_max_width(860.0);
            section(ui, "Claude Code", |ui| {
                w::setting_row(ui, "CLI path", "Leave empty to use `claude` from PATH.", |ui| {
                    ui.add(egui::TextEdit::singleline(&mut draft.claude_path).hint_text("claude").desired_width(260.0));
                });
                w::setting_row(ui, "Model", "Alias (opus, sonnet, haiku, fable) or a full model name. Empty uses Claude Code's default.", |ui| {
                    forms::suggest_text(ui, "model", &mut draft.model, &[("", "Default"), ("opus", "opus"), ("sonnet", "sonnet"), ("haiku", "haiku"), ("fable", "fable")], 260.0);
                });
                w::setting_row(ui, "Permission mode", "Claude Code's own permission system stays in charge; prompts arrive in the Inbox.", |ui| {
                    let label = PERMISSION_MODES.iter().find(|(k, _)| *k == draft.permission_mode).map(|(_, l)| *l).unwrap_or(draft.permission_mode.as_str()).to_string();
                    egui::ComboBox::from_id_salt("perm-mode").selected_text(label).width(260.0).show_ui(ui, |ui| {
                        for (k, l) in PERMISSION_MODES {
                            ui.selectable_value(&mut draft.permission_mode, k.to_string(), l);
                        }
                    });
                });
                w::setting_row(ui, "Effort", "Reasoning effort passed with --effort. Empty uses the default.", |ui| {
                    egui::ComboBox::from_id_salt("effort").selected_text(if draft.effort.is_empty() { "Default" } else { draft.effort.as_str() }).width(260.0).show_ui(ui, |ui| {
                        for e in ["", "low", "medium", "high", "xhigh", "max"] {
                            ui.selectable_value(&mut draft.effort, e.to_string(), if e.is_empty() { "Default" } else { e });
                        }
                    });
                });
            });
            section(ui, "Tasks & worktrees", |ui| {
                w::setting_row(ui, "Require approval", "New tasks wait for your approval before they can run. Starting from Issues & PRs counts as approval.", |ui| {
                    w::toggle(ui, &mut draft.require_approval);
                });
                w::setting_row(ui, "Worktree folder", "Where isolated worktrees are created. Empty uses Craft Pilot's data folder.", |ui| {
                    ui.add(egui::TextEdit::singleline(&mut draft.worktree_root).hint_text("default").desired_width(260.0));
                });
                w::faint(ui, "Concurrency, build jobs and time limits live on the Resources page.");
            });
            section(ui, "GitHub", |ui| {
                w::setting_row(ui, "Refresh every", "How often issues, pull requests and checks are re-fetched. 0 = manual only.", |ui| {
                    ui.add(egui::Slider::new(&mut draft.github_refresh_minutes, 0..=60).suffix(" min"));
                });
            });
            section(ui, "Notifications & appearance", |ui| {
                w::setting_row(ui, "Windows notifications", "Notify when Claude needs input, a task finishes or fails, or a session stalls.", |ui| {
                    w::toggle(ui, &mut draft.notifications);
                });
                w::setting_row(ui, "Theme", "", |ui| {
                    let mut sel: &str = match draft.theme.as_str() {
                        "light" => "light",
                        "system" => "system",
                        _ => "dark",
                    };
                    if w::segmented(ui, &mut sel, &[("dark", "Dark"), ("light", "Light"), ("system", "System")]) {
                        draft.theme = sel.to_string();
                    }
                });
            });
            section(ui, "Environment", |ui| {
                env_row(ui, "Claude Code", &s.env.claude);
                env_row(ui, "GitHub CLI", &s.env.gh);
                env_row(ui, "Git", &s.env.git);
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    ui.label(RichText::new("Data folder").color(p.faint));
                    ui.label(RichText::new(s.data_dir.to_string_lossy()).font(theme::mono(12.0)));
                    if w::icon_button(ui, icons::FOLDER, "Open data folder").clicked() {
                        util::open_path(&s.data_dir.to_string_lossy());
                    }
                });
            });
        });
    }
}

fn section(ui: &mut Ui, title: &str, add: impl FnOnce(&mut Ui)) {
    let p = pal(ui);
    ui.label(RichText::new(title).font(theme::semibold(15.0)).color(p.text));
    ui.add_space(6.0);
    Frame::new()
        .fill(p.surface)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::same(16))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.with_layout(Layout::top_down(Align::Min), add);
        });
    ui.add_space(18.0);
}
