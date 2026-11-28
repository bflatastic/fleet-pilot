//! Form controls bound to engine state (repository, workflow, session pickers).

use cp_core::Id;
use cp_engine::AppState;
use egui::Ui;

pub fn repo_combo(
    ui: &mut Ui,
    id: &str,
    s: &AppState,
    value: &mut Option<Id>,
    allow_none: Option<&str>,
    width: f32,
) -> bool {
    let selected = s
        .repo(*value)
        .map(|r| r.name.clone())
        .or_else(|| allow_none.map(str::to_string))
        .unwrap_or_else(|| "Choose repository".into());
    let before = *value;
    egui::ComboBox::from_id_salt(id)
        .selected_text(selected)
        .width(width)
        .show_ui(ui, |ui| {
            if let Some(none) = allow_none {
                ui.selectable_value(value, None, none);
            }
            for r in &s.repos {
                ui.selectable_value(value, Some(r.id), &r.name);
            }
        });
    before != *value
}

pub fn workflow_combo(ui: &mut Ui, id: &str, s: &AppState, value: &mut Option<String>, width: f32) -> bool {
    let selected = value
        .as_deref()
        .map(|k| s.workflow_name(k).to_string())
        .unwrap_or_else(|| "No workflow".into());
    let before = value.clone();
    egui::ComboBox::from_id_salt(id)
        .selected_text(selected)
        .width(width)
        .show_ui(ui, |ui| {
            ui.selectable_value(value, None, "No workflow");
            for w in &s.workflows {
                ui.selectable_value(value, Some(w.key.clone()), &w.name)
                    .on_hover_text(&w.description);
            }
        });
    before != *value
}

pub fn priority_combo(ui: &mut Ui, id: &str, value: &mut i32) -> bool {
    let before = *value;
    egui::ComboBox::from_id_salt(id)
        .selected_text(crate::widgets::priority_label(*value))
        .width(110.0)
        .show_ui(ui, |ui| {
            for p in (0..=3).rev() {
                ui.selectable_value(value, p, crate::widgets::priority_label(p));
            }
        });
    before != *value
}

/// Text combo with suggestions that still allows free text (e.g. model names).
pub fn suggest_text(ui: &mut Ui, id: &str, value: &mut String, suggestions: &[(&str, &str)], width: f32) -> bool {
    let mut changed = false;
    ui.horizontal(|ui| {
        changed |= ui
            .add(
                egui::TextEdit::singleline(value)
                    .desired_width(width - 34.0)
                    .hint_text("default"),
            )
            .changed();
        egui::ComboBox::from_id_salt(id)
            .selected_text("")
            .width(24.0)
            .show_ui(ui, |ui| {
                for (v, label) in suggestions {
                    if ui.selectable_label(value == v, *label).clicked() {
                        *value = v.to_string();
                        changed = true;
                    }
                }
            });
    });
    changed
}
