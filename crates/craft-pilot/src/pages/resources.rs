//! Resource management: machine load, per-session usage, concurrency and limits.

use cp_core::{SessionStatus, now_ms};
use cp_engine::Command;
use egui::{Align, Layout, RichText, Ui, vec2};

use crate::app::{Ctx, Nav};
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{icons, util};

#[derive(Default)]
pub struct ResourcesPage {
    /// Unsaved slider values while dragging, and until the engine reflects the change.
    draft: Option<cp_core::Settings>,
    sent: Option<cp_core::Settings>,
}

impl ResourcesPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        let r = &s.resources;
        w::page_header(
            ui,
            "Resources",
            "Keep the machine responsive while agents build and test.",
            |ui| {
                let paused = s.settings.scheduler_paused;
                if paused {
                    if w::primary_button(ui, Some(icons::PLAY), "Resume queue").clicked() {
                        cx.send(Command::SetSchedulerPaused(false));
                    }
                } else if w::secondary_button(ui, Some(icons::PAUSE), "Pause queue").clicked() {
                    cx.send(Command::SetSchedulerPaused(true));
                }
            },
        );

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            // Charts
            let half = (ui.available_width() - 16.0) / 2.0;
            ui.horizontal_top(|ui| {
                for (title, value, series, color, sub) in [
                    (
                        "CPU",
                        format!("{:.0}%", r.cpu),
                        r.history.iter().map(|h| h.cpu).collect::<Vec<_>>(),
                        p.accent,
                        format!(
                            "{} cores · agents {:.0}%",
                            r.cores,
                            r.history.back().map(|h| h.agents_cpu).unwrap_or(0.0)
                        ),
                    ),
                    (
                        "Memory",
                        format!("{:.0}%", r.mem_fraction() * 100.0),
                        r.history.iter().map(|h| h.mem * 100.0).collect(),
                        p.info,
                        format!("{} of {}", util::bytes(r.mem_used), util::bytes(r.mem_total)),
                    ),
                ] {
                    ui.vertical(|ui| {
                        ui.set_width(half);
                        w::card(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(title).font(theme::semibold(14.0)).color(p.text));
                                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                    ui.label(RichText::new(value).font(theme::display(24.0)).color(p.text))
                                });
                            });
                            w::faint(ui, sub);
                            ui.add_space(8.0);
                            if !r.available {
                                w::loading(ui, "Sampling…");
                            } else {
                                w::sparkline(ui, &series, 100.0, color, vec2(ui.available_width(), 110.0));
                                w::faint(ui, "Last 6 minutes");
                            }
                        });
                    });
                }
            });
            ui.add_space(16.0);

            // Per-session usage
            w::titled_card(ui, "Running sessions", None, |ui| {
                let live: Vec<_> = s.live_sessions().collect();
                if live.is_empty() {
                    w::muted(ui, "No agents are running.");
                    return;
                }
                egui::Grid::new("res-sessions")
                    .num_columns(6)
                    .striped(false)
                    .spacing([20.0, 10.0])
                    .show(ui, |ui| {
                        for h in ["Session", "State", "CPU", "Memory", "Processes", "Running for"] {
                            ui.label(RichText::new(h).size(12.0).color(p.faint));
                        }
                        ui.label("");
                        ui.end_row();
                        for sess in live {
                            let stat = r.per_session.get(&sess.id).copied().unwrap_or_default();
                            if ui.link(cp_core::truncate(&sess.title, 40)).clicked() {
                                cx.go(Nav::Session(sess.id.clone()));
                            }
                            if s.stalled.contains(&sess.id) {
                                w::pill(ui, "Possibly stalled", p.warning);
                            } else {
                                w::session_pill(ui, sess.status);
                            }
                            let cpu = stat.cpu / r.cores.max(1) as f32;
                            ui.horizontal(|ui| {
                                w::meter(ui, cpu / 100.0, p.accent, 60.0);
                                ui.label(format!("{cpu:.0}%"));
                            });
                            ui.label(util::bytes(stat.memory));
                            ui.label(stat.processes.to_string());
                            ui.label(RichText::new(util::duration(now_ms() - sess.started_at)).font(theme::mono(12.0)));
                            if sess.status != SessionStatus::Starting
                                && w::ghost_button(ui, Some(icons::STOP), "Stop").clicked()
                            {
                                cx.send(Command::StopSession(sess.id.clone()));
                            }
                            ui.end_row();
                        }
                    });
            });
            ui.add_space(16.0);

            // Limits
            // Only this card's fields come from the draft, so changes made elsewhere are never reverted.
            let mut st = s.settings.clone();
            if let Some(d) = &self.draft {
                st.max_concurrent = d.max_concurrent;
                st.build_jobs = d.build_jobs;
                st.low_priority_agents = d.low_priority_agents;
                st.stall_minutes = d.stall_minutes;
                st.max_session_minutes = d.max_session_minutes;
                st.max_budget_usd = d.max_budget_usd;
            }
            w::titled_card(ui, "Limits", None, |ui| {
                w::setting_row(
                    ui,
                    "Concurrent agents",
                    "Tasks that may run at once. Extra tasks wait in the queue.",
                    |ui| {
                        ui.add(egui::Slider::new(&mut st.max_concurrent, 1..=8));
                    },
                );
                let cores = r.cores.max(1) as u32;
                w::setting_row(
                    ui,
                    "Build jobs per agent",
                    "Passed to agents as CARGO_BUILD_JOBS. 0 lets cargo use every core.",
                    |ui| {
                        ui.add(egui::Slider::new(&mut st.build_jobs, 0..=cores));
                    },
                );
                w::setting_row(
                    ui,
                    "Run agents at low priority",
                    "Agents and the builds they start run below normal priority, so the desktop stays responsive.",
                    |ui| {
                        w::toggle(ui, &mut st.low_priority_agents);
                    },
                );
                w::setting_row(
                    ui,
                    "Stall warning after",
                    "Warn when a working session produces no output for this long. 0 disables.",
                    |ui| {
                        ui.add(egui::Slider::new(&mut st.stall_minutes, 0..=60).suffix(" min"));
                    },
                );
                w::setting_row(
                    ui,
                    "Session time limit",
                    "Stop sessions that run longer than this. 0 means no limit.",
                    |ui| {
                        ui.add(egui::Slider::new(&mut st.max_session_minutes, 0..=480).suffix(" min"));
                    },
                );
                w::setting_row(
                    ui,
                    "Budget per session",
                    "Passed to Claude Code as --max-budget-usd. 0 means no limit.",
                    |ui| {
                        ui.add(
                            egui::DragValue::new(&mut st.max_budget_usd)
                                .range(0.0..=500.0)
                                .speed(0.1)
                                .prefix("$")
                                .fixed_decimals(2),
                        );
                    },
                );
            });
            // Persist when the drag ends, not on every frame of a slider drag.
            if st == s.settings {
                self.draft = None;
                self.sent = None;
            } else {
                if ui.ctx().dragged_id().is_none() && self.sent.as_ref() != Some(&st) {
                    cx.send(Command::UpdateSettings(st.clone()));
                    self.sent = Some(st.clone());
                }
                self.draft = Some(st);
            }
        });
    }
}
