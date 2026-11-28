//! Overview dashboard: what needs attention, what is running, and how the machine is coping.

use cp_core::{SessionStatus, TaskStatus};
use cp_engine::CheckSummary;
use egui::{RichText, Ui, vec2};

use crate::app::{Ctx, Nav, Page, since};
use crate::dialogs::Dialog;
use crate::icons;
use crate::theme::{self, pal};
use crate::util;
use crate::widgets as w;

#[derive(Default)]
pub struct OverviewPage;

impl OverviewPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        let today = util::start_of_today();
        w::page_header(ui, "Overview", &greeting(), |ui| {
            if w::primary_button(ui, Some(icons::ADD), "New task").clicked() {
                cx.open(Dialog::new_task(s, None));
            }
            if w::secondary_button(ui, Some(icons::TERMINAL), "New session").clicked() {
                cx.open(Dialog::new_session(None));
            }
        });

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            environment_banners(ui, cx);
            if s.repos.is_empty() {
                w::card(ui, |ui| {
                    if w::empty_state(
                        ui,
                        icons::FOLDER,
                        "Register your first repository",
                        "Craft Pilot works on local Git checkouts. Add one to import its issues and pull requests and start Claude Code sessions in isolated worktrees.",
                        Some("Add repository"),
                    ) {
                        cx.go(Nav::Page(Page::Repos));
                    }
                });
                return;
            }

            let live = s.live_sessions().count();
            let pending = s.pending_questions().count();
            let queued = s.tasks.iter().filter(|t| matches!(t.status, TaskStatus::Queued | TaskStatus::Draft)).count();
            let drafts = s.tasks.iter().filter(|t| t.status == TaskStatus::Draft).count();
            let done_today = s.tasks.iter().filter(|t| t.status == TaskStatus::Completed && t.finished_at.unwrap_or(0) >= today).count();
            let failed = s.tasks.iter().filter(|t| matches!(t.status, TaskStatus::Failed)).count();
            let prs: usize = s.github.values().map(|g| g.prs.len()).sum();

            let tiles: [(&str, &str, String, egui::Color32, String, Nav); 6] = [
                (icons::TERMINAL, "Active sessions", live.to_string(), p.accent, format!("of {} slots", s.settings.max_concurrent), Nav::Page(Page::Sessions)),
                (icons::INBOX, "Needs your input", pending.to_string(), p.warning, if pending > 0 { "waiting on you".into() } else { "all clear".into() }, Nav::Page(Page::Inbox)),
                (icons::TASKS, "Queued", queued.to_string(), p.info, if drafts > 0 { format!("{drafts} awaiting approval") } else { String::new() }, Nav::Page(Page::Tasks)),
                (icons::CHECK, "Completed today", done_today.to_string(), p.success, String::new(), Nav::Page(Page::Tasks)),
                (icons::ERROR, "Failed", failed.to_string(), p.danger, if failed > 0 { "retry from Tasks".into() } else { String::new() }, Nav::Page(Page::Tasks)),
                (icons::PULL, "Open pull requests", prs.to_string(), p.muted, format!("{} repositories", s.repos.len()), Nav::Page(Page::Github)),
            ];
            let cols = if ui.available_width() > 1100.0 { 6 } else { 3 };
            egui::Grid::new("tiles").num_columns(cols).spacing([12.0, 12.0]).min_col_width((ui.available_width() - 12.0 * (cols as f32 - 1.0)) / cols as f32).show(ui, |ui| {
                for (i, (glyph, label, value, color, sub, nav)) in tiles.into_iter().enumerate() {
                    if w::stat_tile(ui, glyph, label, &value, color, &sub).clicked() {
                        cx.go(nav);
                    }
                    if (i + 1) % cols == 0 {
                        ui.end_row();
                    }
                }
            });
            ui.add_space(16.0);

            let wide = ui.available_width() > 1000.0;
            let right_w = if wide { 380.0 } else { ui.available_width() };
            ui.horizontal_top(|ui| {
                let left_w = if wide { ui.available_width() - right_w - 16.0 } else { ui.available_width() };
                ui.vertical(|ui| {
                    ui.set_width(left_w);
                    active_sessions(ui, cx);
                    ui.add_space(16.0);
                    recent_activity(ui, cx);
                    if !wide {
                        ui.add_space(16.0);
                        right_column(ui, cx);
                    }
                });
                if wide {
                    ui.add_space(16.0);
                    ui.vertical(|ui| {
                        ui.set_width(right_w);
                        right_column(ui, cx);
                    });
                }
            });
        });
    }
}

fn greeting() -> String {
    let hour: u32 = chrono::Timelike::hour(&chrono::Local::now());
    let part = match hour {
        5..=11 => "Good morning",
        12..=17 => "Good afternoon",
        _ => "Good evening",
    };
    format!("{part}. Here's what your agents are up to.")
}

fn environment_banners(ui: &mut Ui, cx: &mut Ctx) {
    let env = &cx.s.env;
    let mut any = false;
    if let Some(Err(e)) = &env.claude {
        w::error_banner(ui, &format!("Claude Code CLI unavailable: {e}"));
        any = true;
    }
    if let Some(Err(e)) = &env.gh {
        w::warning_banner(
            ui,
            &format!("GitHub CLI not ready ({e}). Run `gh auth login` to see issues and pull requests."),
        );
        any = true;
    }
    if let Some(Err(e)) = &env.git {
        w::error_banner(ui, &format!("Git unavailable: {e}"));
        any = true;
    }
    if cx.s.settings.scheduler_paused {
        w::info_banner(
            ui,
            "The queue is paused. Running sessions continue, but no new tasks start.",
        );
        any = true;
    }
    if any {
        ui.add_space(12.0);
    }
}

fn active_sessions(ui: &mut Ui, cx: &mut Ctx) {
    let s = cx.s;
    let p = pal(ui);
    let (_, open) = w::titled_card(ui, "Active sessions", Some("View all"), |ui| {
        let live: Vec<_> = s.live_sessions().collect();
        if live.is_empty() {
            ui.add_space(6.0);
            w::muted(
                ui,
                "No agents are running. Queue a task or start a session to get going.",
            );
            ui.add_space(6.0);
            return;
        }
        for sess in live {
            let current = s
                .segments
                .iter()
                .rev()
                .find(|g| g.session_id == sess.id && g.end.is_none())
                .map(|g| g.label.clone())
                .unwrap_or_default();
            let res = s.resources.per_session.get(&sess.id).copied().unwrap_or_default();
            let repo = s
                .repo(sess.repo_id)
                .map(|r| r.name.clone())
                .unwrap_or_else(|| "No repository".into());
            let stalled = s.stalled.contains(&sess.id);
            let resp = w::list_row(ui, egui::Id::unique(("ov-sess", &sess.id)), false, |ui| {
                w::split_row(
                    ui,
                    |ui| {
                        ui.label(
                            RichText::new(since(sess.started_at))
                                .font(theme::mono(12.0))
                                .color(p.muted),
                        );
                        if res.processes > 0 {
                            ui.label(
                                RichText::new(format!(
                                    "{:.0}% · {}",
                                    res.cpu / s.resources.cores.max(1) as f32,
                                    util::bytes(res.memory)
                                ))
                                .size(12.0)
                                .color(p.faint),
                            );
                        }
                        if sess.status == SessionStatus::Waiting {
                            w::pill(ui, "Needs input", p.warning);
                        }
                    },
                    |ui| {
                        let color = if stalled {
                            p.warning
                        } else {
                            w::session_status_color(p, sess.status)
                        };
                        w::dot(ui, color, sess.status == SessionStatus::Working && !stalled);
                        ui.vertical(|ui| {
                            ui.add(
                                egui::Label::new(RichText::new(&sess.title).font(theme::semibold(13.5)).color(p.text))
                                    .truncate(),
                            );
                            let detail = if stalled {
                                "No output for a while — may be stalled".to_string()
                            } else {
                                current
                            };
                            ui.add(
                                egui::Label::new(RichText::new(format!("{repo} · {detail}")).size(12.0).color(p.faint))
                                    .truncate(),
                            );
                        });
                    },
                );
            });
            if resp.clicked() {
                cx.go(Nav::Session(sess.id.clone()));
            }
        }
    });
    if open {
        cx.go(Nav::Page(Page::Sessions));
    }
}

fn recent_activity(ui: &mut Ui, cx: &mut Ctx) {
    let s = cx.s;
    let (_, open) = w::titled_card(ui, "Recent activity", Some("View all"), |ui| {
        if s.activity.is_empty() {
            w::muted(
                ui,
                "Nothing yet. Activity from sessions, tasks and GitHub shows up here.",
            );
            return;
        }
        for a in s.activity.iter().take(10) {
            if super::activity::activity_row(ui, a, s) {
                if let Some(sid) = &a.session_id {
                    cx.go(Nav::Session(sid.clone()));
                } else if let Some(t) = a.task_id {
                    cx.go(Nav::Task(t));
                }
            }
        }
    });
    if open {
        cx.go(Nav::Page(Page::Activity));
    }
}

fn right_column(ui: &mut Ui, cx: &mut Ctx) {
    let s = cx.s;
    let p = pal(ui);

    // Attention first: questions and failures.
    let pending: Vec<_> = s.pending_questions().collect();
    let failed: Vec<_> = s
        .tasks
        .iter()
        .filter(|t| t.status == TaskStatus::Failed)
        .take(5)
        .collect();
    if !pending.is_empty() || !failed.is_empty() {
        w::titled_card(ui, "Needs your attention", None, |ui| {
            for q in pending.iter().take(5) {
                let title = s.session(&q.session_id).map(|x| x.title.clone()).unwrap_or_default();
                let resp = w::list_row(ui, egui::Id::unique(("ov-q", q.id)), false, |ui| {
                    ui.horizontal(|ui| {
                        w::icon(ui, w::question_icon(q.kind), 13.0, p.warning);
                        ui.vertical(|ui| {
                            ui.add(
                                egui::Label::new(RichText::new(super::inbox::question_summary(q)).color(p.text))
                                    .truncate(),
                            );
                            ui.label(
                                RichText::new(format!("{title} · {}", util::ago(q.created_at)))
                                    .size(12.0)
                                    .color(p.faint),
                            );
                        });
                    });
                });
                if resp.clicked() {
                    cx.go(Nav::Page(Page::Inbox));
                }
            }
            for t in failed {
                let resp = w::list_row(ui, egui::Id::unique(("ov-f", t.id)), false, |ui| {
                    ui.horizontal(|ui| {
                        w::icon(ui, icons::ERROR, 13.0, p.danger);
                        ui.vertical(|ui| {
                            ui.add(
                                egui::Label::new(RichText::new(format!("#{} {}", t.id, t.title)).color(p.text))
                                    .truncate(),
                            );
                            ui.add(
                                egui::Label::new(
                                    RichText::new(t.error.as_deref().unwrap_or("Failed"))
                                        .size(12.0)
                                        .color(p.faint),
                                )
                                .truncate(),
                            );
                        });
                    });
                });
                if resp.clicked() {
                    cx.go(Nav::Task(t.id));
                }
            }
        });
        ui.add_space(16.0);
    }

    // Machine load.
    let r = &s.resources;
    let (_, open) = w::titled_card(ui, "System", Some("Details"), |ui| {
        if !r.available {
            w::loading(ui, "Sampling CPU and memory…");
            return;
        }
        let cpu: Vec<f32> = r.history.iter().map(|h| h.cpu).collect();
        let mem: Vec<f32> = r.history.iter().map(|h| h.mem * 100.0).collect();
        for (label, value, series, color) in [
            ("CPU", format!("{:.0}%", r.cpu), cpu, p.accent),
            (
                "Memory",
                format!("{} / {}", util::bytes(r.mem_used), util::bytes(r.mem_total)),
                mem,
                p.info,
            ),
        ] {
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.set_width(130.0);
                    ui.label(RichText::new(label).size(12.0).color(p.faint));
                    ui.label(RichText::new(value).font(theme::semibold(15.0)).color(p.text));
                });
                w::sparkline(ui, &series, 100.0, color, vec2(ui.available_width(), 38.0));
            });
            ui.add_space(6.0);
        }
        let agents = r.history.back().map(|h| h.agents_cpu).unwrap_or(0.0);
        w::faint(ui, format!("Agents use {agents:.0}% of total CPU"));
    });
    if open {
        cx.go(Nav::Page(Page::Resources));
    }
    ui.add_space(16.0);

    // PRs waiting on a decision.
    let (_, open) = w::titled_card(ui, "Pending pull requests", Some("Open"), |ui| {
        let mut prs: Vec<_> = s
            .github
            .iter()
            .flat_map(|(rid, g)| g.prs.iter().map(move |pr| (*rid, pr)))
            .filter(|(_, pr)| !pr.is_draft)
            .collect();
        prs.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at));
        if prs.is_empty() {
            let loading = s.github.values().any(|g| g.loading);
            if loading {
                w::loading(ui, "Loading pull requests…");
            } else {
                w::muted(ui, "No open pull requests.");
            }
            return;
        }
        for (rid, pr) in prs.into_iter().take(6) {
            let sum = CheckSummary::of(pr.checks());
            let resp = w::list_row(ui, egui::Id::unique(("ov-pr", rid, pr.number)), false, |ui| {
                ui.horizontal(|ui| {
                    let (glyph, color) = check_glyph(p, &sum);
                    w::icon(ui, glyph, 12.0, color);
                    ui.vertical(|ui| {
                        ui.add(egui::Label::new(RichText::new(&pr.title).color(p.text)).truncate());
                        let repo = s.repo(Some(rid)).map(|r| r.name.as_str()).unwrap_or("");
                        let review = pr
                            .review_decision
                            .as_deref()
                            .unwrap_or("")
                            .replace('_', " ")
                            .to_lowercase();
                        ui.label(
                            RichText::new(format!(
                                "{repo} #{} · {}",
                                pr.number,
                                if review.is_empty() { "no review".into() } else { review }
                            ))
                            .size(12.0)
                            .color(p.faint),
                        );
                    });
                });
            });
            if resp.clicked() {
                cx.go(Nav::Pr(rid, pr.number));
            }
        }
    });
    if open {
        cx.go(Nav::Page(Page::Github));
    }
}

pub fn check_glyph(p: &theme::Palette, sum: &CheckSummary) -> (&'static str, egui::Color32) {
    if sum.failed > 0 {
        (icons::ERROR, p.danger)
    } else if sum.pending > 0 {
        (icons::CLOCK, p.warning)
    } else if sum.total() > 0 {
        (icons::CHECK, p.success)
    } else {
        (icons::DOT, p.faint)
    }
}
