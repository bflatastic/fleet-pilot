//! Shared UI components. Pages compose these instead of styling raw egui widgets.

use cp_core::{QuestionKind, SegmentState, SessionStatus, TaskStatus};
use egui::{
    Align, Align2, Color32, CornerRadius, Frame, Layout, Margin, Response, RichText, Sense, Stroke, StrokeKind, Ui,
    Vec2, vec2,
};

use crate::theme::{self, Palette, RADIUS, RADIUS_LG, RADIUS_SM, pal};

pub fn icon_text(glyph: &str, size: f32) -> RichText {
    RichText::new(glyph).font(theme::icon_font(size))
}

pub fn icon(ui: &mut Ui, glyph: &str, size: f32, color: Color32) -> Response {
    ui.label(icon_text(glyph, size).color(color))
}

pub fn card<R>(ui: &mut Ui, add: impl FnOnce(&mut Ui) -> R) -> R {
    let p = pal(ui);
    Frame::new()
        .fill(p.surface)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS_LG)
        .inner_margin(Margin::same(16))
        .show(ui, add)
        .inner
}

/// Card with a title and an optional header action; returns (body result, action clicked).
pub fn titled_card<R>(ui: &mut Ui, title: &str, action: Option<&str>, add: impl FnOnce(&mut Ui) -> R) -> (R, bool) {
    card(ui, |ui| {
        let mut clicked = false;
        ui.horizontal(|ui| {
            ui.label(RichText::new(title).font(theme::semibold(14.0)).color(pal(ui).text));
            if let Some(a) = action {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    clicked = ghost_button(ui, None, a).clicked()
                });
            }
        });
        ui.add_space(theme::space::SM);
        (add(ui), clicked)
    })
}

pub fn section_label(ui: &mut Ui, text: &str) {
    let p = pal(ui);
    ui.label(
        RichText::new(text.to_uppercase())
            .font(theme::semibold(11.0))
            .color(p.faint)
            .extra_letter_spacing(0.6),
    );
}

pub fn page_header(ui: &mut Ui, title: &str, subtitle: &str, right: impl FnOnce(&mut Ui)) {
    let p = pal(ui);
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            ui.label(RichText::new(title).font(theme::display(28.0)).color(p.text));
            if !subtitle.is_empty() {
                ui.label(RichText::new(subtitle).color(p.muted));
            }
        });
        ui.with_layout(Layout::right_to_left(Align::Center), right);
    });
    ui.add_space(theme::space::LG);
}

pub fn muted(ui: &mut Ui, text: impl Into<String>) -> Response {
    let c = pal(ui).muted;
    ui.label(RichText::new(text.into()).color(c))
}

pub fn faint(ui: &mut Ui, text: impl Into<String>) -> Response {
    let c = pal(ui).faint;
    ui.label(RichText::new(text.into()).size(12.0).color(c))
}

// ----- buttons --------------------------------------------------------------------------

fn button_text(icon: Option<&str>, label: &str, color: Color32) -> egui::text::LayoutJob {
    let mut job = egui::text::LayoutJob::default();
    if let Some(i) = icon {
        job.append(
            i,
            0.0,
            egui::TextFormat {
                font_id: theme::icon_font(12.0),
                color,
                valign: Align::Center,
                ..Default::default()
            },
        );
        if !label.is_empty() {
            job.append(
                " ",
                0.0,
                egui::TextFormat {
                    font_id: theme::body(13.5),
                    color,
                    ..Default::default()
                },
            );
        }
    }
    job.append(
        label,
        0.0,
        egui::TextFormat {
            font_id: theme::semibold(13.0),
            color,
            valign: Align::Center,
            ..Default::default()
        },
    );
    job
}

pub fn primary_button(ui: &mut Ui, icon: Option<&str>, label: &str) -> Response {
    let p = pal(ui);
    let fill = p.accent;
    let resp = ui.add(
        egui::Button::new(button_text(icon, label, p.on_accent))
            .fill(fill)
            .stroke(Stroke::NONE)
            .corner_radius(RADIUS)
            .min_size(vec2(0.0, 30.0)),
    );
    if resp.hovered() && ui.is_enabled() {
        ui.painter()
            .rect_filled(resp.rect, RADIUS, Color32::from_white_alpha(14));
    }
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

pub fn secondary_button(ui: &mut Ui, icon: Option<&str>, label: &str) -> Response {
    let p = pal(ui);
    ui.add(
        egui::Button::new(button_text(icon, label, p.text))
            .fill(p.raised)
            .stroke(Stroke::new(1.0, p.border))
            .corner_radius(RADIUS)
            .min_size(vec2(0.0, 30.0)),
    )
}

pub fn danger_button(ui: &mut Ui, icon: Option<&str>, label: &str) -> Response {
    let p = pal(ui);
    ui.add(
        egui::Button::new(button_text(icon, label, p.danger))
            .fill(p.danger.gamma_multiply(0.10))
            .stroke(Stroke::new(1.0, p.danger.gamma_multiply(0.45)))
            .corner_radius(RADIUS)
            .min_size(vec2(0.0, 30.0)),
    )
}

/// Secondary-style button that shows a selected (on) state.
pub fn toggle_button(ui: &mut Ui, icon: &str, label: &str, on: bool) -> Response {
    let p = pal(ui);
    let color = if on { p.accent } else { p.text };
    ui.add(
        egui::Button::new(button_text(Some(icon), label, color))
            .fill(if on { p.accent_soft } else { p.raised })
            .stroke(Stroke::new(
                1.0,
                if on { p.accent.gamma_multiply(0.6) } else { p.border },
            ))
            .corner_radius(RADIUS)
            .min_size(vec2(0.0, 30.0)),
    )
}

pub fn ghost_button(ui: &mut Ui, icon: Option<&str>, label: &str) -> Response {
    let p = pal(ui);
    ui.add(
        egui::Button::new(button_text(icon, label, p.muted))
            .frame_when_inactive(false)
            .corner_radius(RADIUS)
            .min_size(vec2(0.0, 28.0)),
    )
}

/// Square icon-only button with a tooltip.
pub fn icon_button(ui: &mut Ui, glyph: &str, tooltip: &str) -> Response {
    let p = pal(ui);
    ui.add(
        egui::Button::new(icon_text(glyph, 13.0).color(p.muted))
            .frame_when_inactive(false)
            .min_size(vec2(28.0, 28.0)),
    )
    .on_hover_text(tooltip)
}

// ----- pills, dots, badges --------------------------------------------------------------

/// Small rounded label tinted with `color`.
pub fn pill(ui: &mut Ui, text: &str, color: Color32) -> Response {
    let galley = ui
        .painter()
        .layout_no_wrap(text.to_string(), theme::semibold(11.5), color);
    let size = galley.size() + vec2(16.0, 6.0);
    let (rect, resp) = ui.allocate_exact_size(size, Sense::hover());
    if ui.is_rect_visible(rect) {
        ui.painter()
            .rect_filled(rect, CornerRadius::same(255), color.gamma_multiply(0.16));
        ui.painter().galley(rect.center() - galley.size() / 2.0, galley, color);
    }
    resp
}

/// Status dot; `pulse` animates a soft halo (callers request repaints while pulsing).
pub fn dot(ui: &mut Ui, color: Color32, pulse: bool) -> Response {
    let (rect, resp) = ui.allocate_exact_size(vec2(10.0, 10.0), Sense::hover());
    paint_dot(ui, rect.center(), color, pulse);
    resp
}

pub fn paint_dot(ui: &Ui, center: egui::Pos2, color: Color32, pulse: bool) {
    if pulse {
        let t = ui.input(|i| i.time) as f32;
        let phase = (t * 1.6).fract();
        ui.painter()
            .circle_filled(center, 4.0 + phase * 5.0, color.gamma_multiply(0.35 * (1.0 - phase)));
    }
    ui.painter().circle_filled(center, 4.0, color);
}

pub fn task_status_color(p: &Palette, s: TaskStatus) -> Color32 {
    match s {
        TaskStatus::Draft => p.info,
        TaskStatus::Queued => p.muted,
        TaskStatus::Running => p.accent,
        TaskStatus::Blocked => p.warning,
        TaskStatus::Paused => p.faint,
        TaskStatus::Completed => p.success,
        TaskStatus::Failed => p.danger,
        TaskStatus::Cancelled => p.faint,
    }
}

pub fn session_status_color(p: &Palette, s: SessionStatus) -> Color32 {
    match s {
        SessionStatus::Starting | SessionStatus::Working => p.accent,
        SessionStatus::Waiting => p.warning,
        SessionStatus::Ended => p.success,
        SessionStatus::Stopped => p.faint,
        SessionStatus::Failed => p.danger,
    }
}

pub fn segment_color(p: &Palette, s: SegmentState) -> Color32 {
    match s {
        SegmentState::Running => p.accent,
        SegmentState::Blocked => p.warning,
        SegmentState::Paused => p.faint,
        SegmentState::Completed => p.success,
        SegmentState::Failed => p.danger,
    }
}

pub fn question_icon(kind: QuestionKind) -> &'static str {
    match kind {
        QuestionKind::Question => crate::icons::QUESTION,
        QuestionKind::Permission => crate::icons::SHIELD,
        QuestionKind::Plan => crate::icons::RULES,
    }
}

pub fn task_pill(ui: &mut Ui, s: TaskStatus) -> Response {
    let c = task_status_color(pal(ui), s);
    pill(ui, s.label(), c)
}

pub fn session_pill(ui: &mut Ui, s: SessionStatus) -> Response {
    let c = session_status_color(pal(ui), s);
    pill(ui, s.label(), c)
}

pub fn priority_label(p: i32) -> &'static str {
    match p {
        3 => "Urgent",
        2 => "High",
        1 => "Normal",
        _ => "Low",
    }
}

pub fn priority_color(pal: &Palette, p: i32) -> Color32 {
    match p {
        3 => pal.danger,
        2 => pal.accent,
        1 => pal.border_strong,
        _ => pal.border,
    }
}

/// GitHub label chip using the label's own color.
pub fn label_chip(ui: &mut Ui, name: &str, hex: &str) -> Response {
    let base = crate::util::hex_color(hex);
    let p = pal(ui);
    // Lift dark label colors in dark mode (and vice versa) so text stays readable.
    let text = if ui.visuals().dark_mode {
        base.lerp_to_gamma(Color32::WHITE, 0.45)
    } else {
        base.lerp_to_gamma(Color32::BLACK, 0.35)
    };
    let galley = ui.painter().layout_no_wrap(name.to_string(), theme::body(11.5), text);
    let size = galley.size() + vec2(14.0, 4.0);
    let (rect, resp) = ui.allocate_exact_size(size, Sense::hover());
    ui.painter().rect(
        rect,
        CornerRadius::same(255),
        base.gamma_multiply(0.18),
        Stroke::new(1.0, base.gamma_multiply(0.5)),
        StrokeKind::Inside,
    );
    ui.painter().galley(rect.center() - galley.size() / 2.0, galley, p.text);
    resp
}

/// Keyboard shortcut hint like `Ctrl K`.
pub fn key_hint(ui: &mut Ui, keys: &str) {
    let p = pal(ui);
    let galley = ui
        .painter()
        .layout_no_wrap(keys.to_string(), theme::body(11.0), p.faint);
    let size = galley.size() + vec2(10.0, 4.0);
    let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
    ui.painter().rect(
        rect,
        RADIUS_SM,
        p.surface,
        Stroke::new(1.0, p.border),
        StrokeKind::Inside,
    );
    ui.painter()
        .galley(rect.center() - galley.size() / 2.0, galley, p.faint);
}

// ----- inputs ---------------------------------------------------------------------------

pub fn search_field(ui: &mut Ui, text: &mut String, hint: &str, width: f32) -> Response {
    let p = pal(ui);
    Frame::new()
        .fill(p.raised)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::symmetric(8, 3))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                icon(ui, crate::icons::SEARCH, 12.0, p.faint);
                ui.add(
                    egui::TextEdit::singleline(text)
                        .hint_text(hint)
                        .frame(egui::Frame::new())
                        .desired_width(width),
                )
            })
            .inner
        })
        .inner
}

/// iOS-style switch.
pub fn toggle(ui: &mut Ui, on: &mut bool) -> Response {
    let p = pal(ui);
    let size = vec2(34.0, 20.0);
    let (rect, mut resp) = ui.allocate_exact_size(size, Sense::click());
    if resp.clicked() {
        *on = !*on;
        resp.mark_changed();
    }
    let t = ui.ctx().animate_bool_responsive(resp.id, *on);
    let bg = p.border_strong.lerp_to_gamma(p.accent, t);
    ui.painter().rect_filled(rect, CornerRadius::same(255), bg);
    let x = egui::lerp(rect.left() + 10.0..=rect.right() - 10.0, t);
    ui.painter()
        .circle_filled(egui::pos2(x, rect.center().y), 7.0, Color32::WHITE);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

/// Labelled setting row: title + description on the left, control on the right.
pub fn setting_row(ui: &mut Ui, title: &str, description: &str, control: impl FnOnce(&mut Ui)) {
    let p = pal(ui);
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            ui.set_max_width((ui.available_width() - 240.0).max(200.0));
            ui.label(RichText::new(title).color(p.text));
            if !description.is_empty() {
                ui.label(RichText::new(description).size(12.0).color(p.faint));
            }
        });
        ui.with_layout(Layout::right_to_left(Align::Center), control);
    });
    ui.add_space(theme::space::SM);
}

/// Segmented control.
pub fn segmented<T: PartialEq + Copy>(ui: &mut Ui, value: &mut T, options: &[(T, &str)]) -> bool {
    let p = pal(ui);
    let mut changed = false;
    Frame::new()
        .fill(p.sidebar)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::same(2))
        .show(ui, |ui| {
            // Explicit direction: `horizontal` would mirror the order inside right-aligned headers.
            ui.with_layout(Layout::left_to_right(Align::Center), |ui| {
                ui.spacing_mut().item_spacing.x = 2.0;
                for (v, label) in options {
                    let selected = *value == *v;
                    let text = RichText::new(*label)
                        .size(12.5)
                        .color(if selected { p.text } else { p.muted });
                    let btn = egui::Button::new(text)
                        .fill(if selected { p.raised } else { Color32::TRANSPARENT })
                        .stroke(if selected {
                            Stroke::new(1.0, p.border)
                        } else {
                            Stroke::NONE
                        })
                        .corner_radius(RADIUS_SM)
                        .min_size(vec2(0.0, 24.0));
                    if ui.add(btn).clicked() && !selected {
                        *value = *v;
                        changed = true;
                    }
                }
            });
        });
    changed
}

/// Filter chip with optional count.
pub fn chip(ui: &mut Ui, label: &str, count: Option<usize>, selected: bool) -> Response {
    let p = pal(ui);
    let text = match count {
        Some(c) => format!("{label}  {c}"),
        None => label.to_string(),
    };
    let rt = RichText::new(text)
        .size(12.5)
        .color(if selected { p.text } else { p.muted });
    ui.add(
        egui::Button::new(rt)
            .fill(if selected {
                p.surface_hover
            } else {
                Color32::TRANSPARENT
            })
            .stroke(Stroke::new(1.0, if selected { p.border_strong } else { p.border }))
            .corner_radius(CornerRadius::same(255))
            .min_size(vec2(0.0, 26.0)),
    )
}

// ----- lists ----------------------------------------------------------------------------

/// Row with right-aligned `trailing` widgets; `main` gets the remaining width, so truncated
/// labels stop before the trailing content instead of running under it.
pub fn split_row(ui: &mut Ui, trailing: impl FnOnce(&mut Ui), main: impl FnOnce(&mut Ui)) {
    // The outer horizontal bounds the row height; without it the nested layouts would centre
    // themselves in all remaining vertical space.
    ui.horizontal(|ui| {
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            trailing(ui);
            ui.with_layout(Layout::left_to_right(Align::Center), main);
        });
    });
}

/// Full-width selectable row with animated hover/selection background.
pub fn list_row(ui: &mut Ui, id: egui::Id, selected: bool, add: impl FnOnce(&mut Ui)) -> Response {
    let p = pal(ui);
    let hover_t = ui.ctx().animate_bool_with_time(
        id.with("hover"),
        ui.ctx()
            .memory(|m| m.data.get_temp::<bool>(id.with("h")).unwrap_or(false)),
        0.12,
    );
    let fill = if selected {
        p.surface_hover
    } else {
        Color32::TRANSPARENT.lerp_to_gamma(p.surface_hover, hover_t * 0.7)
    };
    let inner = Frame::new()
        .fill(fill)
        .stroke(Stroke::new(
            1.0,
            if selected {
                p.border_strong
            } else {
                Color32::TRANSPARENT
            },
        ))
        .corner_radius(RADIUS)
        .inner_margin(Margin::symmetric(10, 8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            add(ui);
        });
    let resp = ui.interact(inner.response.rect, id, Sense::click_and_drag());
    ui.ctx()
        .memory_mut(|m| m.data.insert_temp(id.with("h"), resp.hovered()));
    if selected {
        let r = inner.response.rect;
        ui.painter().rect_filled(
            egui::Rect::from_min_size(r.min + vec2(0.0, 8.0), vec2(3.0, r.height() - 16.0)),
            2,
            p.accent,
        );
    }
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

pub fn empty_state(ui: &mut Ui, glyph: &str, title: &str, body: &str, action: Option<&str>) -> bool {
    let p = pal(ui);
    let mut clicked = false;
    ui.vertical_centered(|ui| {
        ui.add_space(48.0);
        let (rect, _) = ui.allocate_exact_size(vec2(56.0, 56.0), Sense::hover());
        ui.painter().circle_filled(rect.center(), 28.0, p.accent_soft);
        ui.painter().text(
            rect.center(),
            Align2::CENTER_CENTER,
            glyph,
            theme::icon_font(22.0),
            p.accent,
        );
        ui.add_space(12.0);
        ui.label(RichText::new(title).font(theme::display(20.0)).color(p.text));
        ui.add_space(4.0);
        ui.add(egui::Label::new(RichText::new(body).color(p.muted)).wrap());
        if let Some(a) = action {
            ui.add_space(12.0);
            clicked = primary_button(ui, Some(crate::icons::ADD), a).clicked();
        }
        ui.add_space(48.0);
    });
    clicked
}

pub fn loading(ui: &mut Ui, text: &str) {
    ui.horizontal(|ui| {
        ui.spinner();
        muted(ui, text);
    });
}

fn banner(ui: &mut Ui, glyph: &str, color: Color32, text: &str) {
    let p = pal(ui);
    Frame::new()
        .fill(color.gamma_multiply(0.10))
        .stroke(Stroke::new(1.0, color.gamma_multiply(0.4)))
        .corner_radius(RADIUS)
        .inner_margin(Margin::symmetric(12, 8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                icon(ui, glyph, 13.0, color);
                ui.add(egui::Label::new(RichText::new(text).color(p.text)).wrap());
            });
        });
}

pub fn error_banner(ui: &mut Ui, text: &str) {
    let c = pal(ui).danger;
    banner(ui, crate::icons::ERROR, c, text);
}

pub fn warning_banner(ui: &mut Ui, text: &str) {
    let c = pal(ui).warning;
    banner(ui, crate::icons::WARNING, c, text);
}

pub fn info_banner(ui: &mut Ui, text: &str) {
    let c = pal(ui).info;
    banner(ui, crate::icons::INFO, c, text);
}

// ----- data display ---------------------------------------------------------------------

pub fn stat_tile(ui: &mut Ui, glyph: &str, label: &str, value: &str, color: Color32, sub: &str) -> Response {
    let p = pal(ui);
    let id = ui.next_auto_id();
    let hovered = ui.ctx().memory(|m| m.data.get_temp::<bool>(id).unwrap_or(false));
    let t = ui.ctx().animate_bool_with_time(id.with("a"), hovered, 0.15);
    let inner = Frame::new()
        .fill(p.surface.lerp_to_gamma(p.surface_hover, t))
        .stroke(Stroke::new(1.0, p.border.lerp_to_gamma(p.border_strong, t)))
        .corner_radius(RADIUS_LG)
        .inner_margin(Margin::symmetric(16, 14))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.vertical(|ui| {
                ui.horizontal(|ui| {
                    let (r, _) = ui.allocate_exact_size(vec2(26.0, 26.0), Sense::hover());
                    ui.painter().rect_filled(r, RADIUS_SM, color.gamma_multiply(0.14));
                    ui.painter()
                        .text(r.center(), Align2::CENTER_CENTER, glyph, theme::icon_font(13.0), color);
                    ui.label(RichText::new(label).size(12.5).color(p.muted));
                });
                ui.add_space(6.0);
                ui.label(RichText::new(value).font(theme::display(30.0)).color(p.text));
                ui.label(
                    RichText::new(if sub.is_empty() { " " } else { sub })
                        .size(12.0)
                        .color(p.faint),
                );
            });
        });
    let resp = ui.interact(inner.response.rect, id.with("click"), Sense::click());
    ui.ctx().memory_mut(|m| m.data.insert_temp(id, resp.hovered()));
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

/// Line + area sparkline of values in `0..=max`.
pub fn sparkline(ui: &mut Ui, values: &[f32], max: f32, color: Color32, size: Vec2) -> Response {
    let (rect, resp) = ui.allocate_exact_size(size, Sense::hover());
    if values.len() < 2 || !ui.is_rect_visible(rect) {
        return resp;
    }
    let n = values.len() as f32 - 1.0;
    let pts: Vec<egui::Pos2> = values
        .iter()
        .enumerate()
        .map(|(i, v)| {
            egui::pos2(
                rect.left() + rect.width() * i as f32 / n,
                rect.bottom() - rect.height() * (v / max).clamp(0.0, 1.0),
            )
        })
        .collect();
    let mut area = pts.clone();
    area.push(rect.right_bottom());
    area.push(rect.left_bottom());
    // Convex-safe fill via vertical slices (the area polygon is not convex).
    for w in pts.windows(2) {
        let quad = vec![
            w[0],
            w[1],
            egui::pos2(w[1].x, rect.bottom()),
            egui::pos2(w[0].x, rect.bottom()),
        ];
        ui.painter().add(egui::Shape::convex_polygon(
            quad,
            color.gamma_multiply(0.12),
            Stroke::NONE,
        ));
    }
    ui.painter().line(pts, Stroke::new(1.5, color));
    resp
}

/// Thin horizontal meter.
pub fn meter(ui: &mut Ui, fraction: f32, color: Color32, width: f32) {
    let p = pal(ui);
    let (rect, _) = ui.allocate_exact_size(vec2(width, 6.0), Sense::hover());
    ui.painter().rect_filled(rect, 3, p.border);
    let mut fill = rect;
    fill.set_width(rect.width() * fraction.clamp(0.0, 1.0));
    ui.painter().rect_filled(fill, 3, color);
}

/// Two-column key/value grid row (use inside `egui::Grid`).
pub fn kv(ui: &mut Ui, key: &str, value: impl Into<String>) {
    let p = pal(ui);
    ui.label(RichText::new(key).color(p.faint));
    ui.add(egui::Label::new(RichText::new(value.into()).color(p.text)).truncate());
    ui.end_row();
}

/// Monospace block with a subtle background (code, logs, JSON).
pub fn code_block(ui: &mut Ui, text: &str, max_height: f32) {
    let p = pal(ui);
    Frame::new()
        .fill(p.code_bg)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::same(10))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            egui::ScrollArea::vertical()
                .max_height(max_height)
                .auto_shrink([false, true])
                .show(ui, |ui| {
                    ui.add(
                        egui::Label::new(RichText::new(text).font(theme::mono(12.0)).color(p.text))
                            .wrap()
                            .selectable(true),
                    );
                });
        });
}

/// Long-form text (descriptions, results) with comfortable line height.
pub fn prose(ui: &mut Ui, text: &str) {
    let p = pal(ui);
    ui.add(
        egui::Label::new(RichText::new(text).color(p.text).line_height(Some(20.0)))
            .wrap()
            .selectable(true),
    );
}

pub fn avatar(ui: &mut Ui, name: &str, size: f32) -> Response {
    let p = pal(ui);
    let (rect, resp) = ui.allocate_exact_size(vec2(size, size), Sense::hover());
    let hue = name
        .bytes()
        .fold(0u32, |a, b| a.wrapping_mul(31).wrapping_add(b as u32))
        % 360;
    let color = egui::ecolor::Hsva::new(
        hue as f32 / 360.0,
        0.35,
        if ui.visuals().dark_mode { 0.55 } else { 0.75 },
        1.0,
    );
    ui.painter()
        .circle_filled(rect.center(), size / 2.0, Color32::from(color));
    let initial = name
        .chars()
        .next()
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_default();
    ui.painter().text(
        rect.center(),
        Align2::CENTER_CENTER,
        initial,
        theme::semibold(size * 0.48),
        p.on_accent,
    );
    resp.on_hover_text(name)
}
