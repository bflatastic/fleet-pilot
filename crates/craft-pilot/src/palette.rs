//! Command palette (Ctrl+K): fuzzy search over commands, pages, tasks, sessions, repos and PRs.

use cp_engine::{AppState, Command};
use egui::{Align2, Frame, Key, Margin, RichText, Sense, Stroke, vec2};

use crate::app::{Nav, Page};
use crate::dialogs::Dialog;
use crate::icons;
use crate::theme::{self, RADIUS, RADIUS_LG, pal_ctx};
use crate::util::fuzzy_score;
use crate::widgets as w;

pub enum Action {
    Nav(Nav),
    Command(Command),
    Dialog(Dialog),
    ToggleSidebar,
}

struct Item {
    icon: &'static str,
    title: String,
    hint: String,
    kind: &'static str,
    make: Box<dyn Fn(&AppState) -> Action>,
}

#[derive(Default)]
pub struct CommandPalette {
    open: bool,
    query: String,
    selected: usize,
}

impl CommandPalette {
    pub fn toggle(&mut self) {
        self.open = !self.open;
        self.query.clear();
        self.selected = 0;
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    fn items(s: &AppState) -> Vec<Item> {
        let mut items: Vec<Item> = Vec::new();
        let mut add = |icon, title: String, hint: String, kind, make: Box<dyn Fn(&AppState) -> Action>| {
            items.push(Item {
                icon,
                title,
                hint,
                kind,
                make,
            });
        };
        add(
            icons::ADD,
            "New task".into(),
            "Ctrl N".into(),
            "Action",
            Box::new(|s| Action::Dialog(Dialog::new_task(s, None))),
        );
        add(
            icons::TERMINAL,
            "New session".into(),
            "Ctrl Shift N".into(),
            "Action",
            Box::new(|_| Action::Dialog(Dialog::new_session(None))),
        );
        add(
            icons::FOLDER,
            "Add repository…".into(),
            String::new(),
            "Action",
            Box::new(|_| Action::Nav(Nav::Page(Page::Repos))),
        );
        add(
            icons::REFRESH,
            "Refresh GitHub".into(),
            String::new(),
            "Action",
            Box::new(|_| Action::Command(Command::RefreshGithub(None))),
        );
        let paused = s.settings.scheduler_paused;
        add(
            if paused { icons::PLAY } else { icons::PAUSE },
            if paused {
                "Resume queue".into()
            } else {
                "Pause queue".into()
            },
            String::new(),
            "Action",
            Box::new(move |_| Action::Command(Command::SetSchedulerPaused(!paused))),
        );
        add(
            icons::MOON,
            "Toggle theme".into(),
            "Ctrl Shift L".into(),
            "Action",
            Box::new(|s| {
                let mut settings = s.settings.clone();
                settings.theme = if settings.theme == "light" {
                    "dark".into()
                } else {
                    "light".into()
                };
                Action::Command(Command::UpdateSettings(settings))
            }),
        );
        add(
            icons::MENU,
            "Toggle sidebar".into(),
            "Ctrl B".into(),
            "Action",
            Box::new(|_| Action::ToggleSidebar),
        );
        add(
            icons::KEYBOARD,
            "Keyboard shortcuts".into(),
            "F1".into(),
            "Action",
            Box::new(|_| Action::Dialog(Dialog::Shortcuts)),
        );
        for page in Page::NAV.iter().copied().chain([Page::Settings]) {
            add(
                page.icon(),
                format!("Go to {}", page.label()),
                page.shortcut().unwrap_or_default(),
                "Page",
                Box::new(move |_| Action::Nav(Nav::Page(page))),
            );
        }
        for t in s.queue().into_iter().take(200) {
            let id = t.id;
            add(
                icons::TASKS,
                format!("#{} {}", t.id, t.title),
                t.status.label().into(),
                "Task",
                Box::new(move |_| Action::Nav(Nav::Task(id))),
            );
        }
        for sess in s.sessions.iter().take(60) {
            let id = sess.id.clone();
            add(
                icons::TERMINAL,
                sess.title.clone(),
                sess.status.label().into(),
                "Session",
                Box::new(move |_| Action::Nav(Nav::Session(id.clone()))),
            );
        }
        for r in &s.repos {
            let id = r.id;
            add(
                icons::FOLDER,
                r.name.clone(),
                r.github.clone().unwrap_or_default(),
                "Repository",
                Box::new(move |_| Action::Nav(Nav::Repo(id))),
            );
        }
        for (repo_id, g) in &s.github {
            let repo = s.repo(Some(*repo_id)).map(|r| r.name.clone()).unwrap_or_default();
            for pr in &g.prs {
                let (rid, n) = (*repo_id, pr.number);
                add(
                    icons::PULL,
                    format!("#{} {}", pr.number, pr.title),
                    repo.clone(),
                    "Pull request",
                    Box::new(move |_| Action::Nav(Nav::Pr(rid, n))),
                );
            }
            for issue in &g.issues {
                let (rid, n) = (*repo_id, issue.number);
                add(
                    icons::COMMENT,
                    format!("#{} {}", issue.number, issue.title),
                    repo.clone(),
                    "Issue",
                    Box::new(move |_| Action::Nav(Nav::Issue(rid, n))),
                );
            }
        }
        items
    }

    pub fn show(&mut self, ctx: &egui::Context, s: &AppState) -> Option<Action> {
        if !self.open {
            return None;
        }
        let p = pal_ctx(ctx);
        let items = Self::items(s);
        let mut ranked: Vec<(i32, &Item)> = items
            .iter()
            .filter_map(|it| fuzzy_score(&self.query, &format!("{} {}", it.title, it.kind)).map(|sc| (sc, it)))
            .collect();
        if !self.query.is_empty() {
            ranked.sort_by_key(|r| std::cmp::Reverse(r.0));
        }
        ranked.truncate(40);
        let (up, down, enter, esc) = ctx.input_mut(|i| {
            (
                i.consume_key(egui::Modifiers::NONE, Key::ArrowUp),
                i.consume_key(egui::Modifiers::NONE, Key::ArrowDown),
                i.consume_key(egui::Modifiers::NONE, Key::Enter),
                i.consume_key(egui::Modifiers::NONE, Key::Escape),
            )
        });
        if esc {
            self.open = false;
            return None;
        }
        if down {
            self.selected = (self.selected + 1).min(ranked.len().saturating_sub(1));
        }
        if up {
            self.selected = self.selected.saturating_sub(1);
        }
        self.selected = self.selected.min(ranked.len().saturating_sub(1));
        let mut chosen = enter
            .then(|| ranked.get(self.selected).map(|(_, it)| (it.make)(s)))
            .flatten();

        let screen = ctx.content_rect();
        let resp = egui::Modal::new(egui::Id::unique("command-palette"))
            .backdrop_color(egui::Color32::from_black_alpha(110))
            .area(
                egui::Modal::default_area(egui::Id::unique("command-palette-area"))
                    .anchor(Align2::CENTER_TOP, vec2(0.0, screen.height() * 0.14)),
            )
            .frame(
                Frame::new()
                    .fill(p.raised)
                    .stroke(Stroke::new(1.0, p.border))
                    .corner_radius(RADIUS_LG)
                    .shadow(ctx.global_style().visuals.window_shadow)
                    .inner_margin(Margin::same(8)),
            )
            .show(ctx, |ui| {
                ui.set_width(620.0);
                ui.horizontal(|ui| {
                    ui.add_space(6.0);
                    w::icon(ui, icons::SEARCH, 14.0, p.faint);
                    let edit = ui.add(
                        egui::TextEdit::singleline(&mut self.query)
                            .hint_text("Type a command, task, session, repository or PR…")
                            .frame(egui::Frame::new())
                            .font(theme::body(16.0))
                            .desired_width(f32::INFINITY),
                    );
                    edit.request_focus();
                    if edit.changed() {
                        self.selected = 0;
                    }
                });
                ui.add_space(6.0);
                ui.separator();
                if ranked.is_empty() {
                    ui.add_space(18.0);
                    ui.vertical_centered(|ui| w::muted(ui, "No matches"));
                    ui.add_space(18.0);
                    return;
                }
                egui::ScrollArea::vertical()
                    .max_height(420.0)
                    .auto_shrink([false, true])
                    .show(ui, |ui| {
                        for (idx, (_, it)) in ranked.iter().enumerate() {
                            let selected = idx == self.selected;
                            let (rect, row) = ui.allocate_exact_size(vec2(ui.available_width(), 36.0), Sense::click());
                            if row.hovered() && ui.input(|i| i.pointer.delta().length_sq() > 0.0) {
                                self.selected = idx;
                            }
                            if selected {
                                ui.painter().rect_filled(rect, RADIUS, p.surface_hover);
                                ui.scroll_to_rect(rect, None);
                            }
                            let painter = ui.painter();
                            painter.text(
                                rect.left_center() + vec2(18.0, 0.0),
                                Align2::CENTER_CENTER,
                                it.icon,
                                theme::icon_font(13.0),
                                if selected { p.accent } else { p.muted },
                            );
                            let title = cp_core::truncate(&it.title, 70);
                            painter.text(
                                rect.left_center() + vec2(38.0, 0.0),
                                Align2::LEFT_CENTER,
                                title,
                                theme::body(14.0),
                                p.text,
                            );
                            let right = if it.hint.is_empty() {
                                it.kind.to_string()
                            } else {
                                format!("{}  ·  {}", it.hint, it.kind)
                            };
                            painter.text(
                                rect.right_center() - vec2(12.0, 0.0),
                                Align2::RIGHT_CENTER,
                                right,
                                theme::body(12.0),
                                p.faint,
                            );
                            if row.clicked() {
                                chosen = Some((it.make)(s));
                            }
                        }
                    });
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    ui.add_space(8.0);
                    w::key_hint(ui, "↑↓");
                    ui.label(RichText::new("navigate").size(11.5).color(p.faint));
                    w::key_hint(ui, "Enter");
                    ui.label(RichText::new("run").size(11.5).color(p.faint));
                    w::key_hint(ui, "Esc");
                    ui.label(RichText::new("close").size(11.5).color(p.faint));
                });
            });
        if resp.backdrop_response.clicked() {
            self.open = false;
        }
        if chosen.is_some() {
            self.open = false;
        }
        chosen
    }
}
