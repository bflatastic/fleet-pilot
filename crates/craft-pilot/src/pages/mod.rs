//! One module per page. Each page owns only its view state; data comes from `AppState`.

mod activity;
mod github;
mod inbox;
mod overview;
mod repos;
mod resources;
mod rules;
mod sessions;
mod settings;
mod tasks;
mod timeline;

use cp_engine::{Command, EngineHandle};
use egui::Ui;

use crate::app::{Ctx, Nav, Page};

#[derive(Default)]
pub struct Pages {
    overview: overview::OverviewPage,
    timeline: timeline::TimelinePage,
    inbox: inbox::InboxPage,
    tasks: tasks::TasksPage,
    sessions: sessions::SessionsPage,
    github: github::GithubPage,
    repos: repos::ReposPage,
    rules: rules::RulesPage,
    resources: resources::ResourcesPage,
    activity: activity::ActivityPage,
    settings: settings::SettingsPage,
}

impl Pages {
    pub fn show(&mut self, page: Page, ui: &mut Ui, cx: &mut Ctx) {
        match page {
            Page::Overview => self.overview.ui(ui, cx),
            Page::Timeline => self.timeline.ui(ui, cx),
            Page::Inbox => self.inbox.ui(ui, cx),
            Page::Tasks => self.tasks.ui(ui, cx),
            Page::Sessions => self.sessions.ui(ui, cx),
            Page::Github => self.github.ui(ui, cx),
            Page::Repos => self.repos.ui(ui, cx),
            Page::Rules => self.rules.ui(ui, cx),
            Page::Resources => self.resources.ui(ui, cx),
            Page::Activity => self.activity.ui(ui, cx),
            Page::Settings => self.settings.ui(ui, cx),
        }
    }

    /// Selects the navigation target in its page and requests any data it needs.
    pub fn focus(&mut self, nav: &Nav, engine: &EngineHandle) {
        match nav {
            Nav::Page(_) => {}
            Nav::Task(id) => {
                self.tasks.select(*id);
                engine.send(Command::LoadTaskEvents(*id));
            }
            Nav::Session(id) => {
                self.sessions.select(id.clone());
                if !engine.state.read().transcripts.contains_key(id) {
                    engine.send(Command::LoadTranscript(id.clone()));
                }
            }
            Nav::Repo(id) => self.repos.selected = Some(*id),
            Nav::Pr(repo, n) => {
                self.github.select(*repo, *n, true);
                engine.send(Command::LoadPrDetail {
                    repo_id: *repo,
                    number: *n,
                });
            }
            Nav::Issue(repo, n) => self.github.select(*repo, *n, false),
            Nav::Rule(id) => self.rules.select(*id),
        }
    }
}

/// Resizable detail panel on the right of a list page. Call before drawing the list.
pub fn detail_panel(ui: &mut Ui, id: &str, add: impl FnOnce(&mut Ui)) {
    let p = crate::theme::pal(ui);
    let max = (ui.available_width() * 0.72).max(400.0);
    egui::Panel::right(egui::Id::unique(id))
        .resizable(true)
        .default_size((ui.available_width() * 0.52).clamp(400.0, max))
        .size_range(380.0..=max)
        .show_separator_line(false)
        .frame(
            egui::Frame::new()
                .fill(p.surface)
                .stroke(egui::Stroke::new(1.0, p.border))
                .corner_radius(crate::theme::RADIUS_LG)
                .inner_margin(egui::Margin::same(20))
                .outer_margin(egui::Margin {
                    left: 16,
                    right: 0,
                    top: 0,
                    bottom: 0,
                }),
        )
        .show(ui, |ui| {
            egui::ScrollArea::vertical()
                .id_salt((id, "scroll"))
                .auto_shrink([false, false])
                .show(ui, add);
        });
}

/// The list area next to an optional detail panel.
pub fn list_area(ui: &mut Ui, add: impl FnOnce(&mut Ui)) {
    egui::CentralPanel::no_frame().show(ui, add);
}

/// Header for detail panels: title + close button. Returns true when closed.
pub fn detail_header(ui: &mut Ui, title: &str) -> bool {
    let p = crate::theme::pal(ui);
    let mut close = false;
    ui.horizontal(|ui| {
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Min), |ui| {
            close = crate::widgets::icon_button(ui, crate::icons::CLOSE, "Close").clicked();
            ui.with_layout(egui::Layout::left_to_right(egui::Align::Min), |ui| {
                ui.add(
                    egui::Label::new(
                        egui::RichText::new(title)
                            .font(crate::theme::display(22.0))
                            .color(p.text),
                    )
                    .wrap(),
                );
            });
        });
    });
    close
}
