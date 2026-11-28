//! Application shell: navigation, shortcuts, overlays, and the frame loop.

use cp_core::{Id, Level, now_ms};
use cp_engine::{AppState, Command, EngineHandle};
use egui::{
    Align, Align2, Color32, CornerRadius, Frame, Key, KeyboardShortcut, Layout, Margin, Modifiers, RichText, Sense,
    Stroke, Ui, vec2,
};
use serde::{Deserialize, Serialize};

use crate::dialogs::{self, Dialog};
use crate::palette::CommandPalette;
use crate::theme::{self, RADIUS, pal};
use crate::widgets as w;
use crate::{icons, pages};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Page {
    Overview,
    Timeline,
    Inbox,
    Tasks,
    Sessions,
    Github,
    Repos,
    Rules,
    Resources,
    Activity,
    Settings,
}

impl Page {
    /// Order matches Ctrl+1..9, Ctrl+0.
    pub const NAV: [Page; 10] = [
        Page::Overview,
        Page::Timeline,
        Page::Inbox,
        Page::Tasks,
        Page::Sessions,
        Page::Github,
        Page::Repos,
        Page::Rules,
        Page::Resources,
        Page::Activity,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Page::Overview => "Overview",
            Page::Timeline => "Timeline",
            Page::Inbox => "Inbox",
            Page::Tasks => "Tasks",
            Page::Sessions => "Sessions",
            Page::Github => "Issues & PRs",
            Page::Repos => "Repositories",
            Page::Rules => "Rules",
            Page::Resources => "Resources",
            Page::Activity => "Activity",
            Page::Settings => "Settings",
        }
    }

    pub fn icon(self) -> &'static str {
        match self {
            Page::Overview => icons::HOME,
            Page::Timeline => icons::TIMELINE,
            Page::Inbox => icons::INBOX,
            Page::Tasks => icons::TASKS,
            Page::Sessions => icons::TERMINAL,
            Page::Github => icons::PULL,
            Page::Repos => icons::FOLDER,
            Page::Rules => icons::RULES,
            Page::Resources => icons::GAUGE,
            Page::Activity => icons::HISTORY,
            Page::Settings => icons::SETTINGS,
        }
    }

    pub fn shortcut(self) -> Option<String> {
        Self::NAV
            .iter()
            .position(|p| *p == self)
            .map(|i| format!("Ctrl {}", (i + 1) % 10))
    }
}

/// Cross-page navigation requests.
#[derive(Clone, Debug)]
pub enum Nav {
    Page(Page),
    Task(Id),
    Session(String),
    Repo(Id),
    Pr(Id, i64),
    Issue(Id, i64),
    Rule(Id),
}

/// Sidebar section: label and (page, badge count, badge colour) items.
type NavGroup<'a> = (&'a str, &'a [(Page, usize, Color32)]);

#[derive(Clone)]
pub struct Toast {
    pub level: Level,
    pub text: String,
    pub born: f64,
}

/// Everything a page may touch while rendering, borrowed for one frame.
pub struct Ctx<'a> {
    pub s: &'a AppState,
    out: &'a mut Vec<Command>,
    nav: &'a mut Option<Nav>,
    pub dialog: &'a mut Option<Dialog>,
    toasts: &'a mut Vec<Toast>,
    pub time: f64,
}

impl Ctx<'_> {
    pub fn send(&mut self, c: Command) {
        self.out.push(c);
    }
    pub fn go(&mut self, n: Nav) {
        *self.nav = Some(n);
    }
    pub fn open(&mut self, d: Dialog) {
        *self.dialog = Some(d);
    }
    pub fn toast(&mut self, level: Level, text: impl Into<String>) {
        self.toasts.push(Toast {
            level,
            text: text.into(),
            born: self.time,
        });
    }
    /// Asks for confirmation before sending `commands`.
    pub fn confirm(&mut self, title: &str, body: &str, confirm: &str, danger: bool, commands: Vec<Command>) {
        self.open(Dialog::Confirm(dialogs::Confirm {
            title: title.into(),
            body: body.into(),
            confirm: confirm.into(),
            danger,
            commands,
        }));
    }
}

#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Prefs {
    page: Page,
    sidebar_expanded: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            page: Page::Overview,
            sidebar_expanded: true,
        }
    }
}

pub struct App {
    engine: EngineHandle,
    prefs: Prefs,
    applied_theme: String,
    dialog: Option<Dialog>,
    palette: CommandPalette,
    toasts: Vec<Toast>,
    last_activity_seen: Id,
    pages: pages::Pages,
    shown_page: Page,
    page_switched: f64,
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, engine: EngineHandle) -> Self {
        theme::install_fonts(&cc.egui_ctx);
        theme::install_styles(&cc.egui_ctx);
        let prefs: Prefs = cc
            .storage
            .and_then(|s| eframe::get_value(s, "prefs"))
            .unwrap_or_default();
        let last_activity_seen = engine.state.read().activity.first().map(|a| a.id).unwrap_or(0);
        let shown_page = prefs.page;
        Self {
            engine,
            prefs,
            applied_theme: String::new(),
            dialog: None,
            palette: CommandPalette::default(),
            toasts: Vec::new(),
            last_activity_seen,
            pages: pages::Pages::default(),
            shown_page,
            page_switched: -1.0,
        }
    }

    fn navigate(&mut self, nav: Nav) {
        let page = match &nav {
            Nav::Page(p) => *p,
            Nav::Task(_) => Page::Tasks,
            Nav::Session(_) => Page::Sessions,
            Nav::Repo(_) => Page::Repos,
            Nav::Pr(..) | Nav::Issue(..) => Page::Github,
            Nav::Rule(_) => Page::Rules,
        };
        self.prefs.page = page;
        self.pages.focus(&nav, &self.engine);
    }

    /// Surfaces important engine activity (warnings, errors, completions) as toasts.
    fn collect_toasts(&mut self, s: &AppState, time: f64) {
        let mut newest = self.last_activity_seen;
        for a in s.activity.iter().take_while(|a| a.id > self.last_activity_seen) {
            newest = newest.max(a.id);
            if matches!(a.level, Level::Warning | Level::Error | Level::Success) {
                self.toasts.push(Toast {
                    level: a.level,
                    text: a.message.clone(),
                    born: time,
                });
            }
        }
        self.last_activity_seen = newest;
        self.toasts.retain(|t| time - t.born < 6.0);
        let excess = self.toasts.len().saturating_sub(4);
        self.toasts.drain(..excess);
    }

    fn shortcuts(&mut self, ctx: &egui::Context, s: &AppState) {
        let cmd = |key| KeyboardShortcut::new(Modifiers::COMMAND, key);
        let cmd_shift = |key| KeyboardShortcut::new(Modifiers::COMMAND | Modifiers::SHIFT, key);
        let mut go = None;
        ctx.input_mut(|i| {
            if i.consume_shortcut(&cmd(Key::K)) {
                self.palette.toggle();
            }
            if i.consume_shortcut(&cmd(Key::B)) {
                self.prefs.sidebar_expanded = !self.prefs.sidebar_expanded;
            }
            if i.consume_shortcut(&cmd_shift(Key::N)) {
                self.dialog = Some(Dialog::new_session(None));
            } else if i.consume_shortcut(&cmd(Key::N)) {
                self.dialog = Some(Dialog::new_task(s, None));
            }
            if i.consume_shortcut(&cmd_shift(Key::L)) {
                let mut settings = s.settings.clone();
                settings.theme = if ctx.theme() == egui::Theme::Dark {
                    "light".into()
                } else {
                    "dark".into()
                };
                self.engine.send(Command::UpdateSettings(settings));
            }
            if i.consume_key(Modifiers::NONE, Key::F1) {
                self.dialog = Some(Dialog::Shortcuts);
            }
            let digits = [
                Key::Num1,
                Key::Num2,
                Key::Num3,
                Key::Num4,
                Key::Num5,
                Key::Num6,
                Key::Num7,
                Key::Num8,
                Key::Num9,
                Key::Num0,
            ];
            for (idx, key) in digits.into_iter().enumerate() {
                if i.consume_shortcut(&cmd(key)) {
                    go = Some(Page::NAV[idx]);
                }
            }
            if i.consume_shortcut(&cmd(Key::Comma)) {
                go = Some(Page::Settings);
            }
        });
        if let Some(p) = go {
            self.navigate(Nav::Page(p));
        }
    }

    fn sidebar(&mut self, ui: &mut Ui, s: &AppState, nav: &mut Option<Nav>, out: &mut Vec<Command>) {
        let p = pal(ui);
        let t = ui
            .ctx()
            .animate_bool_with_time(egui::Id::unique("sidebar-anim"), self.prefs.sidebar_expanded, 0.18);
        let width = egui::lerp(60.0..=232.0, t);
        let expanded = t > 0.6;
        egui::Panel::left("sidebar")
            .exact_size(width)
            .resizable(false)
            .show_separator_line(false)
            .frame(Frame::new().fill(p.sidebar).inner_margin(Margin::symmetric(10, 14)))
            .show(ui, |ui| {
                let rect = ui.max_rect().expand2(vec2(10.0, 14.0));
                ui.painter()
                    .vline(rect.right(), rect.y_range(), Stroke::new(1.0, p.border));
                ui.spacing_mut().item_spacing.y = 2.0;

                // Brand
                ui.horizontal(|ui| {
                    ui.add_space(4.0);
                    brand_mark(ui, 26.0);
                    if expanded {
                        ui.add_space(4.0);
                        ui.label(RichText::new("Craft Pilot").font(theme::display(19.0)).color(p.text));
                    }
                });
                ui.add_space(14.0);

                // Command palette trigger
                let trigger = Frame::new()
                    .fill(p.raised)
                    .stroke(Stroke::new(1.0, p.border))
                    .corner_radius(RADIUS)
                    .inner_margin(Margin::symmetric(9, 6))
                    .show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            w::icon(ui, icons::SEARCH, 12.0, p.faint);
                            if expanded {
                                ui.label(RichText::new("Search or run…").size(13.0).color(p.faint));
                                ui.with_layout(Layout::right_to_left(Align::Center), |ui| w::key_hint(ui, "Ctrl K"));
                            }
                        });
                    });
                if ui
                    .interact(
                        trigger.response.rect,
                        egui::Id::unique("palette-trigger"),
                        Sense::click(),
                    )
                    .on_hover_cursor(egui::CursorIcon::PointingHand)
                    .clicked()
                {
                    self.palette.toggle();
                }
                ui.add_space(12.0);

                let pending = s.pending_questions().count();
                let live = s.live_sessions().count();
                let waiting = s
                    .tasks
                    .iter()
                    .filter(|t| t.status == cp_core::TaskStatus::Draft)
                    .count();
                let groups: [NavGroup; 3] = [
                    (
                        "Workspace",
                        &[
                            (Page::Overview, 0, p.accent),
                            (Page::Timeline, 0, p.accent),
                            (Page::Inbox, pending, p.warning),
                        ],
                    ),
                    (
                        "Work",
                        &[
                            (Page::Tasks, waiting, p.info),
                            (Page::Sessions, live, p.accent),
                            (Page::Github, 0, p.accent),
                        ],
                    ),
                    (
                        "Configure",
                        &[
                            (Page::Repos, 0, p.accent),
                            (Page::Rules, 0, p.accent),
                            (Page::Resources, 0, p.accent),
                            (Page::Activity, 0, p.accent),
                        ],
                    ),
                ];
                for (label, items) in groups {
                    if expanded {
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            ui.add_space(8.0);
                            w::section_label(ui, label);
                        });
                        ui.add_space(2.0);
                    } else {
                        ui.add_space(10.0);
                    }
                    for (page, badge, color) in items {
                        if nav_item(ui, *page, self.prefs.page == *page, expanded, *badge, *color) {
                            *nav = Some(Nav::Page(*page));
                        }
                    }
                }

                ui.with_layout(Layout::bottom_up(Align::Min), |ui| {
                    ui.horizontal(|ui| {
                        let chevron = if self.prefs.sidebar_expanded {
                            icons::CHEVRON_LEFT
                        } else {
                            icons::CHEVRON_RIGHT
                        };
                        if w::icon_button(ui, chevron, "Toggle sidebar (Ctrl B)").clicked() {
                            self.prefs.sidebar_expanded = !self.prefs.sidebar_expanded;
                        }
                        if expanded {
                            let dark = ui.visuals().dark_mode;
                            if w::icon_button(
                                ui,
                                if dark { icons::SUN } else { icons::MOON },
                                "Toggle theme (Ctrl Shift L)",
                            )
                            .clicked()
                            {
                                let mut settings = s.settings.clone();
                                settings.theme = if dark { "light".into() } else { "dark".into() };
                                out.push(Command::UpdateSettings(settings));
                            }
                            if w::icon_button(ui, icons::KEYBOARD, "Keyboard shortcuts (F1)").clicked() {
                                self.dialog = Some(Dialog::Shortcuts);
                            }
                        }
                    });
                    if nav_item(
                        ui,
                        Page::Settings,
                        self.prefs.page == Page::Settings,
                        expanded,
                        0,
                        p.accent,
                    ) {
                        *nav = Some(Nav::Page(Page::Settings));
                    }
                    ui.add_space(6.0);
                    if expanded {
                        queue_card(ui, s, out);
                    }
                });
            });
    }
}

fn brand_mark(ui: &mut Ui, size: f32) {
    let p = pal(ui);
    let (rect, _) = ui.allocate_exact_size(vec2(size, size), Sense::hover());
    ui.painter().rect_filled(rect, CornerRadius::same(7), p.accent);
    // A four-point "pilot star": two rotated thin diamonds.
    let c = rect.center();
    let r = size * 0.32;
    let thin = size * 0.09;
    for (a, b) in [(vec2(0.0, -r), vec2(thin, 0.0)), (vec2(r, 0.0), vec2(0.0, thin))] {
        let pts = vec![c + a, c + b, c - a, c - b];
        ui.painter()
            .add(egui::Shape::convex_polygon(pts, p.on_accent, Stroke::NONE));
    }
    ui.painter().circle_filled(c, size * 0.08, p.accent);
}

fn nav_item(ui: &mut Ui, page: Page, selected: bool, expanded: bool, badge: usize, badge_color: Color32) -> bool {
    let p = pal(ui);
    let (rect, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::click());
    let hover = ui.ctx().animate_bool_with_time(resp.id, resp.hovered(), 0.12);
    let fill = if selected {
        p.surface_hover
    } else {
        Color32::TRANSPARENT.lerp_to_gamma(p.surface, hover)
    };
    ui.painter().rect_filled(rect, RADIUS, fill);
    if selected {
        ui.painter().rect_filled(
            egui::Rect::from_min_size(rect.min + vec2(0.0, 9.0), vec2(3.0, 16.0)),
            2,
            p.accent,
        );
    }
    let fg = if selected {
        p.text
    } else {
        p.muted.lerp_to_gamma(p.text, hover * 0.6)
    };
    let icon_x = if expanded { rect.left() + 18.0 } else { rect.center().x };
    ui.painter().text(
        egui::pos2(icon_x, rect.center().y),
        Align2::CENTER_CENTER,
        page.icon(),
        theme::icon_font(14.0),
        if selected { p.accent } else { fg },
    );
    if expanded {
        let font = if selected {
            theme::semibold(13.5)
        } else {
            theme::body(13.5)
        };
        ui.painter().text(
            egui::pos2(rect.left() + 38.0, rect.center().y),
            Align2::LEFT_CENTER,
            page.label(),
            font,
            fg,
        );
        if badge > 0 {
            let text = badge.to_string();
            let g = ui.painter().layout_no_wrap(text, theme::semibold(10.5), p.on_accent);
            let br = egui::Rect::from_center_size(
                egui::pos2(rect.right() - 18.0, rect.center().y),
                vec2((g.size().x + 10.0).max(18.0), 18.0),
            );
            ui.painter().rect_filled(br, CornerRadius::same(255), badge_color);
            ui.painter().galley(br.center() - g.size() / 2.0, g, p.on_accent);
        }
    } else if badge > 0 {
        ui.painter()
            .circle_filled(egui::pos2(rect.center().x + 9.0, rect.top() + 9.0), 4.0, badge_color);
    }
    let mut resp = resp.on_hover_cursor(egui::CursorIcon::PointingHand);
    if !expanded {
        resp = resp.on_hover_text(match page.shortcut() {
            Some(k) => format!("{}  ({k})", page.label()),
            None => page.label().to_string(),
        });
    }
    resp.clicked()
}

/// Queue status + pause toggle at the bottom of the sidebar.
fn queue_card(ui: &mut Ui, s: &AppState, out: &mut Vec<Command>) {
    let p = pal(ui);
    let live = s.live_sessions().count();
    let paused = s.settings.scheduler_paused;
    Frame::new()
        .fill(p.surface)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::same(10))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                w::dot(
                    ui,
                    if paused {
                        p.warning
                    } else if live > 0 {
                        p.accent
                    } else {
                        p.success
                    },
                    live > 0 && !paused,
                );
                ui.vertical(|ui| {
                    ui.label(
                        RichText::new(if paused { "Queue paused" } else { "Queue running" })
                            .font(theme::semibold(12.5))
                            .color(p.text),
                    );
                    ui.label(
                        RichText::new(format!("{live} of {} agents busy", s.settings.max_concurrent))
                            .size(11.5)
                            .color(p.faint),
                    );
                });
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let (glyph, tip) = if paused {
                        (icons::PLAY, "Resume the queue")
                    } else {
                        (icons::PAUSE, "Pause the queue (running sessions continue)")
                    };
                    if w::icon_button(ui, glyph, tip).clicked() {
                        out.push(Command::SetSchedulerPaused(!paused));
                    }
                });
            });
        });
}

fn toasts_overlay(ctx: &egui::Context, toasts: &[Toast], time: f64) {
    if toasts.is_empty() {
        return;
    }
    let p = theme::pal_ctx(ctx);
    egui::Area::new(egui::Id::unique("toasts"))
        .anchor(Align2::RIGHT_BOTTOM, vec2(-20.0, -20.0))
        .order(egui::Order::Tooltip)
        .interactable(false)
        .show(ctx, |ui| {
            ui.set_max_width(380.0);
            for t in toasts {
                let age = (time - t.born) as f32;
                let alpha = (age / 0.18).min(1.0).min(((6.0 - age) / 0.5).clamp(0.0, 1.0));
                let (glyph, color) = match t.level {
                    Level::Error => (icons::ERROR, p.danger),
                    Level::Warning => (icons::WARNING, p.warning),
                    Level::Success => (icons::CHECK, p.success),
                    Level::Info => (icons::INFO, p.info),
                };
                ui.scope(|ui| {
                    ui.set_opacity(alpha);
                    Frame::new()
                        .fill(p.raised)
                        .stroke(Stroke::new(1.0, p.border))
                        .corner_radius(RADIUS)
                        .shadow(ui.visuals().popup_shadow)
                        .inner_margin(Margin::symmetric(12, 10))
                        .show(ui, |ui| {
                            ui.set_width(356.0);
                            ui.horizontal(|ui| {
                                w::icon(ui, glyph, 14.0, color);
                                ui.add(
                                    egui::Label::new(RichText::new(cp_core::truncate(&t.text, 180)).color(p.text))
                                        .wrap(),
                                );
                            });
                        });
                });
                ui.add_space(8.0);
            }
        });
    ctx.request_repaint_after(std::time::Duration::from_millis(50));
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        let state = self.engine.state.clone();
        let s = state.read();
        if s.settings.theme != self.applied_theme {
            theme::apply_theme_preference(&ctx, &s.settings.theme);
            self.applied_theme = s.settings.theme.clone();
        }
        let time = ctx.input(|i| i.time);
        if self.dialog.is_none() && !self.palette.is_open() {
            self.shortcuts(&ctx, &s);
        } else if ctx.input_mut(|i| i.consume_shortcut(&KeyboardShortcut::new(Modifiers::COMMAND, Key::K))) {
            self.palette.toggle();
        }
        self.collect_toasts(&s, time);

        let mut out = Vec::new();
        let mut nav = None;
        self.sidebar(ui, &s, &mut nav, &mut out);

        let p = pal(ui);
        let page = self.prefs.page;
        if page != self.shown_page {
            self.shown_page = page;
            self.page_switched = time;
        }
        let fade = ((time - self.page_switched) / 0.16).clamp(0.0, 1.0) as f32;
        if fade < 1.0 {
            ctx.request_repaint();
        }
        egui::CentralPanel::default()
            .frame(Frame::new().fill(p.bg).inner_margin(Margin {
                left: 28,
                right: 28,
                top: 22,
                bottom: 16,
            }))
            .show(ui, |ui| {
                ui.set_opacity(egui::emath::easing::cubic_out(fade));
                let mut cx = Ctx {
                    s: &s,
                    out: &mut out,
                    nav: &mut nav,
                    dialog: &mut self.dialog,
                    toasts: &mut self.toasts,
                    time,
                };
                self.pages.show(page, ui, &mut cx);
            });

        if let Some(action) = self.palette.show(&ctx, &s) {
            match action {
                crate::palette::Action::Nav(n) => nav = Some(n),
                crate::palette::Action::Command(c) => out.push(c),
                crate::palette::Action::Dialog(d) => self.dialog = Some(d),
                crate::palette::Action::ToggleSidebar => self.prefs.sidebar_expanded = !self.prefs.sidebar_expanded,
            }
        }
        if let Some(mut d) = self.dialog.take()
            && dialogs::show(&ctx, &mut d, &s, &mut out)
        {
            // Dialogs may replace themselves (e.g. a form opening a confirmation).
            if self.dialog.is_none() {
                self.dialog = Some(d);
            }
        }
        toasts_overlay(&ctx, &self.toasts, time);

        // Keep durations ticking and status dots pulsing while agents work.
        if s.live_sessions().next().is_some() {
            let focused = ctx.input(|i| i.focused);
            ctx.request_repaint_after(std::time::Duration::from_millis(if focused { 50 } else { 1000 }));
        }
        drop(s);

        for c in out {
            self.engine.send(c);
        }
        if let Some(n) = nav {
            self.navigate(n);
        }
    }

    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        eframe::set_value(storage, "prefs", &self.prefs);
    }

    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        theme::DARK.bg.to_normalized_gamma_f32()
    }
}

/// Seconds since `ms` as a live-updating duration label.
pub fn since(ms: i64) -> String {
    crate::util::duration(now_ms() - ms)
}
