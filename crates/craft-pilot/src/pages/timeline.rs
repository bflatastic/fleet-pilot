//! Interactive timeline: one swimlane per session with execution stages, state colours and
//! question markers. Drag to pan, Ctrl+wheel to zoom, Shift+drag to select a range.

use cp_core::{Millis, QuestionStatus, Segment, Session, now_ms};
use egui::{Align2, Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Ui, pos2, vec2};

use crate::app::{Ctx, Nav, Page};
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{icons, util};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const LANE_H: f32 = 52.0;
const HEADER_W: f32 = 230.0;
const AXIS_H: f32 = 28.0;

#[derive(Clone, Copy, PartialEq)]
enum Preset {
    Min15,
    Hour1,
    Hour4,
    Hour12,
    Today,
    Week,
    Custom,
}

pub struct TimelinePage {
    span: i64,
    end: Millis,
    follow: bool,
    preset: Preset,
    scroll_y: f32,
    select_from: Option<f32>,
}

impl Default for TimelinePage {
    fn default() -> Self {
        Self {
            span: 2 * HOUR,
            end: now_ms(),
            follow: true,
            preset: Preset::Custom,
            scroll_y: 0.0,
            select_from: None,
        }
    }
}

/// Tick spacing so labels sit roughly every 100+ px.
fn tick_step(span: i64, width: f32) -> i64 {
    const STEPS: [i64; 13] = [
        MIN,
        2 * MIN,
        5 * MIN,
        10 * MIN,
        15 * MIN,
        30 * MIN,
        HOUR,
        2 * HOUR,
        3 * HOUR,
        6 * HOUR,
        12 * HOUR,
        24 * HOUR,
        48 * HOUR,
    ];
    let per_px = span as f32 / width.max(1.0);
    STEPS
        .into_iter()
        .find(|s| *s as f32 / per_px >= 100.0)
        .unwrap_or(48 * HOUR)
}

impl TimelinePage {
    fn set_span(&mut self, span: i64, preset: Preset) {
        self.span = span.clamp(2 * MIN, 14 * 24 * HOUR);
        self.preset = preset;
        self.follow = true;
    }

    fn zoom_at(&mut self, factor: f32, anchor_frac: f32) {
        let anchor_t = self.end - self.span + (self.span as f32 * anchor_frac) as i64;
        let new_span = ((self.span as f32 / factor) as i64).clamp(2 * MIN, 14 * 24 * HOUR);
        self.end = anchor_t + (new_span as f32 * (1.0 - anchor_frac)) as i64;
        self.span = new_span;
        self.preset = Preset::Custom;
        self.follow = false;
    }

    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        let now = now_ms();
        if self.follow {
            if self.preset == Preset::Today {
                self.span = (now - util::start_of_today()).max(30 * MIN) + 10 * MIN;
            }
            self.end = now + self.span / 20;
        }
        let start = self.end - self.span;

        w::page_header(
            ui,
            "Timeline",
            &format!("{} – {}", util::date_time(start), util::clock(self.end)),
            |ui| {
                let live = w::toggle_button(ui, icons::LIVE, "Follow live", self.follow);
                if live.clicked() {
                    self.follow = !self.follow;
                }
                if w::icon_button(ui, icons::ZOOM_IN, "Zoom in").clicked() {
                    self.zoom_at(1.5, 0.5);
                }
                if w::icon_button(ui, icons::ZOOM_OUT, "Zoom out").clicked() {
                    self.zoom_at(1.0 / 1.5, 0.5);
                }
                let mut preset = self.preset;
                if w::segmented(
                    ui,
                    &mut preset,
                    &[
                        (Preset::Min15, "15m"),
                        (Preset::Hour1, "1h"),
                        (Preset::Hour4, "4h"),
                        (Preset::Hour12, "12h"),
                        (Preset::Today, "Today"),
                        (Preset::Week, "7d"),
                    ],
                ) {
                    let span = match preset {
                        Preset::Min15 => 15 * MIN,
                        Preset::Hour1 => HOUR,
                        Preset::Hour4 => 4 * HOUR,
                        Preset::Hour12 => 12 * HOUR,
                        Preset::Today => (now - util::start_of_today()).max(30 * MIN) + 10 * MIN,
                        _ => 7 * 24 * HOUR,
                    };
                    self.set_span(span, preset);
                }
            },
        );

        // Lanes: sessions with activity in view, plus live ones, oldest first so lanes stay put.
        let mut lanes: Vec<(&Session, Vec<&Segment>)> = s
            .sessions
            .iter()
            .filter_map(|sess| {
                let segs: Vec<&Segment> = s
                    .segments
                    .iter()
                    .filter(|g| g.session_id == sess.id && g.end.unwrap_or(now) >= start && g.start <= self.end)
                    .collect();
                (!segs.is_empty() || sess.status.is_live()).then_some((sess, segs))
            })
            .collect();
        lanes.sort_by_key(|(sess, segs)| segs.first().map(|g| g.start).unwrap_or(sess.started_at));

        legend(ui);
        ui.add_space(6.0);

        let size = vec2(ui.available_width(), ui.available_height().max(240.0));
        let (rect, resp) = ui.allocate_exact_size(size, Sense::click_and_drag());
        let painter = ui.painter_at(rect);
        painter.rect(
            rect,
            theme::RADIUS_LG,
            p.surface,
            Stroke::new(1.0, p.border),
            egui::StrokeKind::Inside,
        );
        let plot = Rect::from_min_max(
            pos2(rect.left() + HEADER_W, rect.top() + AXIS_H),
            rect.max - vec2(8.0, 4.0),
        );
        // This frame draws the view as it was at the start of the frame; interaction applies next frame.
        let (span, end) = (self.span, self.end);
        let x_of = |t: Millis| plot.left() + (t - start) as f32 / span as f32 * plot.width();
        let t_of = |x: f32| start + ((x - plot.left()) / plot.width() * span as f32) as i64;

        // ----- interaction ------------------------------------------------------------
        let shift = ui.input(|i| i.modifiers.shift);
        if resp.hovered() {
            let (zoom, scroll) = ui.input(|i| (i.zoom_delta(), i.smooth_scroll_delta()));
            if zoom != 1.0 {
                let frac = resp
                    .hover_pos()
                    .map(|h| ((h.x - plot.left()) / plot.width()).clamp(0.0, 1.0))
                    .unwrap_or(0.5);
                self.zoom_at(zoom, frac);
            } else {
                if scroll.x != 0.0 {
                    self.end -= (scroll.x / plot.width() * self.span as f32) as i64;
                    self.follow = false;
                    self.preset = Preset::Custom;
                }
                let content_h = lanes.len() as f32 * LANE_H;
                self.scroll_y = (self.scroll_y - scroll.y).clamp(0.0, (content_h - plot.height()).max(0.0));
            }
        }
        if resp.drag_started() && shift {
            self.select_from = resp
                .interact_pointer_pos()
                .map(|p| p.x.clamp(plot.left(), plot.right()));
        }
        if resp.dragged() && self.select_from.is_none() {
            let dx = resp.drag_delta().x;
            if dx != 0.0 {
                self.end -= (dx / plot.width() * self.span as f32) as i64;
                self.follow = false;
                self.preset = Preset::Custom;
            }
        }
        if let (Some(from), Some(pos)) = (self.select_from, resp.interact_pointer_pos()) {
            let to = pos.x.clamp(plot.left(), plot.right());
            let sel = Rect::from_x_y_ranges(from.min(to)..=from.max(to), plot.y_range());
            painter.rect_filled(sel, 4, p.accent.gamma_multiply(0.12));
            painter.vline(from, plot.y_range(), Stroke::new(1.0, p.accent));
            painter.vline(to, plot.y_range(), Stroke::new(1.0, p.accent));
            if resp.drag_stopped() {
                let (a, b) = (t_of(from.min(to)), t_of(from.max(to)));
                if b - a >= MIN {
                    self.end = b;
                    self.span = b - a;
                    self.follow = false;
                    self.preset = Preset::Custom;
                }
                self.select_from = None;
            }
        } else if resp.drag_stopped() {
            self.select_from = None;
        }
        if resp.double_clicked() {
            self.set_span(2 * HOUR, Preset::Custom);
        }

        // ----- axis & grid ------------------------------------------------------------
        let step = tick_step(span, plot.width());
        let offset = chrono::Local::now().offset().local_minus_utc() as i64 * 1000;
        let mut t = ((start + offset) / step + 1) * step - offset;
        while t < end {
            let x = x_of(t);
            painter.vline(
                x,
                plot.top() - 4.0..=plot.bottom(),
                Stroke::new(1.0, p.border.gamma_multiply(0.6)),
            );
            let label = if step >= 24 * HOUR {
                util::day_label(t)
            } else {
                util::clock(t)
            };
            // Leave room for the "now" marker label.
            if (now < start || now > end) || (x - x_of(now)).abs() > 34.0 {
                painter.text(
                    pos2(x, rect.top() + AXIS_H / 2.0),
                    Align2::CENTER_CENTER,
                    label,
                    theme::body(11.5),
                    p.faint,
                );
            }
            t += step;
        }
        painter.hline(rect.x_range(), plot.top(), Stroke::new(1.0, p.border));
        painter.vline(plot.left(), rect.y_range(), Stroke::new(1.0, p.border));

        if lanes.is_empty() {
            painter.text(
                plot.center(),
                Align2::CENTER_CENTER,
                "No session activity in this time range",
                theme::body(14.0),
                p.muted,
            );
            painter.text(
                plot.center() + vec2(0.0, 22.0),
                Align2::CENTER_CENTER,
                "Zoom out, pick a preset, or start a task",
                theme::body(12.0),
                p.faint,
            );
        }

        // ----- lanes ------------------------------------------------------------------
        let lane_clip = Rect::from_min_max(pos2(rect.left(), plot.top()), rect.max);
        let lp = painter.with_clip_rect(lane_clip);
        let hover = resp.hover_pos();
        let mut tooltip: Option<(String, Vec<String>)> = None;
        let mut clicked_nav: Option<Nav> = None;
        for (i, (sess, segs)) in lanes.iter().enumerate() {
            let top = plot.top() + i as f32 * LANE_H - self.scroll_y;
            let lane = Rect::from_min_size(pos2(rect.left(), top), vec2(rect.width(), LANE_H));
            if lane.bottom() < plot.top() || lane.top() > plot.bottom() {
                continue;
            }
            if i % 2 == 1 {
                lp.rect_filled(lane, 0, p.bg.gamma_multiply(0.35));
            }
            // Header
            let color = if s.stalled.contains(&sess.id) {
                p.warning
            } else {
                w::session_status_color(p, sess.status)
            };
            lp.circle_filled(pos2(rect.left() + 16.0, lane.center().y - 7.0), 4.0, color);
            let title = cp_core::truncate(&sess.title, 28);
            lp.text(
                pos2(rect.left() + 28.0, lane.center().y - 7.0),
                Align2::LEFT_CENTER,
                title,
                theme::semibold(12.5),
                p.text,
            );
            let repo = s.repo(sess.repo_id).map(|r| r.name.as_str()).unwrap_or("—");
            let sub = match s.task(sess.task_id).and_then(|t| t.source_ref()) {
                Some(r) => format!("{repo} · {r}"),
                None => repo.to_string(),
            };
            lp.text(
                pos2(rect.left() + 28.0, lane.center().y + 9.0),
                Align2::LEFT_CENTER,
                sub,
                theme::body(11.5),
                p.faint,
            );
            let header = Rect::from_min_size(lane.min, vec2(HEADER_W, LANE_H));
            if hover.is_some_and(|h| header.contains(h)) {
                tooltip = Some((
                    sess.title.clone(),
                    vec![
                        format!("{} · {}", sess.status.label(), util::money(sess.cost_usd)),
                        "Click to open the session".into(),
                    ],
                ));
                if resp.clicked() {
                    clicked_nav = Some(Nav::Session(sess.id.clone()));
                }
            }

            // Session span bar behind stage segments.
            let first = segs.first().map(|g| g.start).unwrap_or(sess.started_at);
            let last = segs.iter().map(|g| g.end.unwrap_or(now)).max().unwrap_or(now);
            let bar_y = lane.center().y;
            let span_rect = Rect::from_x_y_ranges(
                x_of(first).max(plot.left())..=x_of(last).min(plot.right()),
                bar_y - 14.0..=bar_y + 14.0,
            );
            if span_rect.width() > 0.0 {
                lp.rect(
                    span_rect,
                    6,
                    p.surface_hover,
                    Stroke::new(1.0, p.border),
                    egui::StrokeKind::Inside,
                );
            }
            for g in segs {
                let x0 = x_of(g.start).max(plot.left());
                let x1 = x_of(g.end.unwrap_or(now)).min(plot.right()).max(x0 + 2.0);
                if x1 < plot.left() || x0 > plot.right() {
                    continue;
                }
                let r = Rect::from_x_y_ranges(x0..=x1, bar_y - 10.0..=bar_y + 10.0);
                let c = w::segment_color(p, g.state);
                lp.rect_filled(
                    r,
                    CornerRadius::same(4),
                    c.gamma_multiply(if g.end.is_none() { 0.95 } else { 0.7 }),
                );
                if r.width() > 46.0 {
                    let text = cp_core::truncate(&g.label, (r.width() / 7.0) as usize);
                    lp.with_clip_rect(r.shrink(3.0)).text(
                        r.left_center() + vec2(6.0, 0.0),
                        Align2::LEFT_CENTER,
                        text,
                        theme::body(11.0),
                        contrast(c),
                    );
                }
                if let Some(h) = hover
                    && r.expand2(vec2(0.0, 4.0)).contains(h)
                    && h.x >= plot.left()
                {
                    let end = g.end.unwrap_or(now);
                    let task = s
                        .task(g.task_id)
                        .map(|t| format!("Task #{} {}", t.id, cp_core::truncate(&t.title, 50)));
                    let mut lines = vec![
                        format!("{} · {}", g.state.label(), util::duration(end - g.start)),
                        format!(
                            "{} – {}",
                            util::clock_secs(g.start),
                            if g.end.is_some() {
                                util::clock_secs(end)
                            } else {
                                "now".into()
                            }
                        ),
                    ];
                    lines.extend(task);
                    lines.push("Click to open".into());
                    tooltip = Some((g.label.clone(), lines));
                    if resp.clicked() && !shift {
                        clicked_nav = Some(match g.task_id {
                            Some(t) => Nav::Task(t),
                            None => Nav::Session(sess.id.clone()),
                        });
                    }
                }
            }
            // Question / decision markers.
            for q in s
                .questions
                .iter()
                .filter(|q| q.session_id == sess.id && q.created_at >= start && q.created_at <= end)
            {
                let c = pos2(x_of(q.created_at), bar_y - 17.0);
                if c.x < plot.left() {
                    continue;
                }
                let color = match q.status {
                    QuestionStatus::Pending => p.warning,
                    QuestionStatus::Answered => p.info,
                    QuestionStatus::Expired => p.faint,
                };
                diamond(&lp, c, 5.0, color);
                if hover.is_some_and(|h| h.distance(c) < 8.0) {
                    let mut lines = vec![super::inbox::question_summary(q), util::clock_secs(q.created_at)];
                    if let Some(a) = &q.answer {
                        lines.push(format!("Answer: {}", cp_core::truncate(a, 80)));
                    }
                    tooltip = Some((q.kind.label().to_string(), lines));
                    if resp.clicked() {
                        clicked_nav = Some(if q.status == QuestionStatus::Pending {
                            Nav::Page(Page::Inbox)
                        } else {
                            Nav::Session(sess.id.clone())
                        });
                    }
                }
            }
        }

        // Now line.
        if now >= start && now <= end {
            let x = x_of(now);
            painter.vline(x, plot.top() - 6.0..=plot.bottom(), Stroke::new(1.5, p.accent));
            painter.text(
                pos2(x, plot.top() - 8.0),
                Align2::CENTER_BOTTOM,
                "now",
                theme::semibold(10.5),
                p.accent,
            );
        }
        if let Some(h) = hover.filter(|h| plot.contains(*h) && tooltip.is_none() && self.select_from.is_none()) {
            painter.vline(h.x, plot.y_range(), Stroke::new(1.0, p.faint.gamma_multiply(0.5)));
            painter.text(
                pos2(h.x + 4.0, plot.bottom() - 4.0),
                Align2::LEFT_BOTTOM,
                util::clock_secs(t_of(h.x)),
                theme::body(11.0),
                p.faint,
            );
        }

        if let Some((title, lines)) = tooltip {
            resp.clone().on_hover_ui_at_pointer(|ui| {
                ui.label(RichText::new(title).font(theme::semibold(13.0)));
                for l in lines {
                    ui.label(RichText::new(l).size(12.0).color(pal(ui).muted));
                }
            });
        }
        if resp.hovered() {
            ui.ctx().set_cursor_icon(if self.select_from.is_some() || shift {
                egui::CursorIcon::Crosshair
            } else {
                egui::CursorIcon::Grab
            });
        }
        if let Some(n) = clicked_nav {
            cx.go(n);
        }
        if self.follow && s.live_sessions().next().is_some() {
            ui.ctx().request_repaint_after(std::time::Duration::from_millis(500));
        }
    }
}

fn legend(ui: &mut Ui) {
    let p = pal(ui);
    ui.horizontal(|ui| {
        for (label, c) in [
            ("Running", p.accent),
            ("Needs input", p.warning),
            ("Paused", p.faint),
            ("Completed", p.success),
            ("Failed", p.danger),
        ] {
            let (r, _) = ui.allocate_exact_size(vec2(18.0, 10.0), Sense::hover());
            ui.painter().rect_filled(r, 3, c.gamma_multiply(0.8));
            ui.label(RichText::new(label).size(12.0).color(p.muted));
            ui.add_space(6.0);
        }
        let (r, _) = ui.allocate_exact_size(vec2(12.0, 12.0), Sense::hover());
        diamond(ui.painter(), r.center(), 5.0, p.warning);
        ui.label(RichText::new("Question / decision").size(12.0).color(p.muted));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            w::faint(
                ui,
                "Drag to pan · Ctrl+wheel to zoom · Shift+drag to select · double-click to reset",
            );
        });
    });
}

fn diamond(painter: &egui::Painter, c: Pos2, r: f32, color: Color32) {
    let pts = vec![c + vec2(0.0, -r), c + vec2(r, 0.0), c + vec2(0.0, r), c + vec2(-r, 0.0)];
    painter.add(egui::Shape::convex_polygon(pts, color, Stroke::NONE));
}

/// Readable text colour on top of a filled bar.
fn contrast(bg: Color32) -> Color32 {
    let l = 0.299 * bg.r() as f32 + 0.587 * bg.g() as f32 + 0.114 * bg.b() as f32;
    if l > 150.0 {
        Color32::from_rgb(30, 28, 26)
    } else {
        Color32::from_rgb(252, 248, 243)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_steps_scale_with_zoom() {
        assert_eq!(tick_step(HOUR, 1200.0), 5 * MIN);
        assert!(tick_step(24 * HOUR, 1200.0) >= 2 * HOUR);
        assert_eq!(tick_step(30 * 24 * HOUR, 100.0), 48 * HOUR);
    }
}
