//! Claude Code sessions: live output, conversation history, tool activity, follow-ups.

use std::collections::HashSet;

use cp_core::{EntryKind, Session, SessionStatus, TranscriptEntry, now_ms};
use cp_engine::Command;
use egui::{Align, Frame, Layout, Margin, RichText, Stroke, Ui};

use super::{detail_header, detail_panel, list_area};
use crate::app::{Ctx, Nav};
use crate::dialogs::Dialog;
use crate::theme::{self, RADIUS, pal};
use crate::widgets as w;
use crate::{icons, util};

#[derive(Clone, Copy, PartialEq, Default)]
enum Tab {
    #[default]
    Conversation,
    Tools,
    Instructions,
}

#[derive(Default)]
pub struct SessionsPage {
    selected: Option<String>,
    live_only: bool,
    search: String,
    tab: Tab,
    composer: String,
    requested: HashSet<String>,
}

impl SessionsPage {
    pub fn select(&mut self, id: String) {
        self.selected = Some(id);
        self.composer.clear();
    }

    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let live = s.live_sessions().count();
        let spend: f64 = s
            .sessions
            .iter()
            .filter(|x| x.started_at >= util::start_of_today())
            .map(|x| x.cost_usd)
            .sum();
        w::page_header(
            ui,
            "Sessions",
            &format!("{live} running · {} spent today", util::money(spend)),
            |ui| {
                if w::primary_button(ui, Some(icons::ADD), "New session")
                    .on_hover_text("Ctrl Shift N")
                    .clicked()
                {
                    cx.open(Dialog::new_session(None));
                }
            },
        );
        if let Some(id) = self.selected.clone().filter(|id| s.session(id).is_some()) {
            if !s.transcripts.contains_key(&id) && self.requested.insert(id.clone()) {
                cx.send(Command::LoadTranscript(id.clone()));
            }
            detail_panel(ui, "session-detail", |ui| self.detail(ui, cx, &id));
        }
        list_area(ui, |ui| self.list(ui, cx));
    }

    fn list(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let p = pal(ui);
        ui.horizontal(|ui| {
            if w::chip(ui, "All", Some(s.sessions.len()), !self.live_only).clicked() {
                self.live_only = false;
            }
            if w::chip(ui, "Running", Some(s.live_sessions().count()), self.live_only).clicked() {
                self.live_only = true;
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                w::search_field(ui, &mut self.search, "Filter sessions", 180.0);
            });
        });
        ui.add_space(10.0);
        if s.sessions.is_empty() {
            if w::empty_state(
                ui,
                icons::TERMINAL,
                "No sessions yet",
                "Sessions are Claude Code conversations. They start automatically for queued tasks, or you can start one directly.",
                Some("New session"),
            ) {
                cx.open(Dialog::new_session(None));
            }
            return;
        }
        let q = self.search.to_lowercase();
        let mut list: Vec<&Session> = s
            .sessions
            .iter()
            .filter(|x| !self.live_only || x.status.is_live())
            .filter(|x| q.is_empty() || x.title.to_lowercase().contains(&q))
            .collect();
        // Live sessions first, then most recent.
        list.sort_by_key(|x| (!x.status.is_live(), std::cmp::Reverse(x.last_activity)));

        egui::ScrollArea::vertical()
            .id_salt("sessions-list")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for sess in list {
                    let selected = self.selected.as_deref() == Some(sess.id.as_str());
                    let stalled = s.stalled.contains(&sess.id);
                    let resp = w::list_row(ui, egui::Id::unique(("sess-row", &sess.id)), selected, |ui| {
                        w::split_row(
                            ui,
                            |ui| {
                                if stalled {
                                    w::pill(ui, "Stalled?", p.warning);
                                } else {
                                    w::session_pill(ui, sess.status);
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
                                        egui::Label::new(
                                            RichText::new(&sess.title).font(theme::semibold(13.5)).color(p.text),
                                        )
                                        .truncate(),
                                    );
                                    let repo = s.repo(sess.repo_id).map(|r| r.name.as_str()).unwrap_or("No repository");
                                    let end = sess.ended_at.unwrap_or_else(now_ms);
                                    ui.label(
                                        RichText::new(format!(
                                            "{repo} · {} · {} · {}",
                                            short_model(&sess.model),
                                            util::duration(end - sess.started_at),
                                            util::money(sess.cost_usd)
                                        ))
                                        .size(12.0)
                                        .color(p.faint),
                                    );
                                });
                            },
                        );
                    });
                    if resp.clicked() {
                        self.select(sess.id.clone());
                    }
                }
            });
    }

    fn detail(&mut self, ui: &mut Ui, cx: &mut Ctx, id: &str) {
        let s = cx.s;
        let p = pal(ui);
        let Some(sess) = s.session(id) else { return };
        if detail_header(ui, &sess.title) {
            self.selected = None;
            return;
        }
        ui.horizontal_wrapped(|ui| {
            w::session_pill(ui, sess.status);
            let end = sess.ended_at.unwrap_or_else(now_ms);
            w::faint(
                ui,
                format!(
                    "{} · {} · {} turns",
                    short_model(&sess.model),
                    util::duration(end - sess.started_at),
                    sess.turns
                ),
            );
        });
        ui.add_space(8.0);
        // Usage strip.
        ui.horizontal_wrapped(|ui| {
            stat(ui, "Cost", util::money(sess.cost_usd));
            stat(ui, "Input", util::tokens(sess.input_tokens));
            stat(ui, "Output", util::tokens(sess.output_tokens));
            if let Some(r) = s.resources.per_session.get(id) {
                stat(ui, "CPU", format!("{:.0}%", r.cpu / s.resources.cores.max(1) as f32));
                stat(ui, "Memory", util::bytes(r.memory));
                stat(ui, "Processes", r.processes.to_string());
            }
        });
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new(&sess.cwd).font(theme::mono(11.5)).color(p.faint));
            if w::icon_button(ui, icons::FOLDER, "Open working directory").clicked() {
                util::open_path(&sess.cwd);
            }
        });
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            if sess.status.is_live()
                && w::danger_button(ui, Some(icons::STOP), "Stop")
                    .on_hover_text("Interrupt and stop. The conversation can be resumed by sending a message.")
                    .clicked()
            {
                cx.send(Command::StopSession(id.to_string()));
            }
            if let Some(tid) = sess.task_id
                && w::secondary_button(ui, Some(icons::TASKS), &format!("Task #{tid}")).clicked()
            {
                cx.go(Nav::Task(tid));
            }
            if w::ghost_button(ui, Some(icons::COPY), "Copy ID")
                .on_hover_text("Claude Code session id, usable with `claude --resume`")
                .clicked()
            {
                ui.ctx().copy_text(id.to_string());
                cx.toast(cp_core::Level::Info, "Session id copied");
            }
        });
        if let Some(e) = &sess.error {
            ui.add_space(8.0);
            w::error_banner(ui, &cp_core::truncate(e, 600));
        }
        ui.add_space(12.0);
        w::segmented(
            ui,
            &mut self.tab,
            &[
                (Tab::Conversation, "Conversation"),
                (Tab::Tools, "Tool activity"),
                (Tab::Instructions, "Instructions"),
            ],
        );
        ui.add_space(10.0);

        match self.tab {
            Tab::Instructions => instructions(ui, cx, sess),
            tab => {
                // Pending questions for this session can be answered right here.
                let pending: Vec<_> = s.pending_questions().filter(|q| q.session_id == id).collect();
                for q in pending {
                    super::inbox::question_card(ui, cx, q, true);
                    ui.add_space(8.0);
                }
                let entries = s.transcripts.get(id);
                let Some(entries) = entries else {
                    w::loading(ui, "Loading conversation…");
                    return;
                };
                let filtered: Vec<&TranscriptEntry> = entries
                    .iter()
                    .filter(|e| {
                        tab == Tab::Conversation || matches!(e.kind, EntryKind::ToolUse | EntryKind::ToolResult)
                    })
                    .collect();
                if filtered.is_empty() {
                    w::muted(
                        ui,
                        if tab == Tab::Tools {
                            "No tool calls yet."
                        } else {
                            "No messages yet."
                        },
                    );
                }
                let composer_h = 130.0;
                egui::ScrollArea::vertical()
                    .id_salt(("transcript", id))
                    .max_height((ui.available_height() - composer_h).max(200.0))
                    .stick_to_bottom(true)
                    .auto_shrink([false, true])
                    .show(ui, |ui| {
                        for e in filtered {
                            entry(ui, e);
                        }
                        if sess.status == SessionStatus::Working {
                            ui.horizontal(|ui| {
                                ui.spinner();
                                w::faint(ui, "Claude is working…");
                            });
                        }
                    });
                ui.add_space(8.0);
                self.composer(ui, cx, sess);
            }
        }
    }

    fn composer(&mut self, ui: &mut Ui, cx: &mut Ctx, sess: &Session) {
        let p = pal(ui);
        let hint = if sess.status.is_live() {
            "Send an instruction to Claude…"
        } else {
            "Send a follow-up; the conversation resumes in its folder…"
        };
        Frame::new()
            .fill(p.raised)
            .stroke(Stroke::new(1.0, p.border))
            .corner_radius(RADIUS)
            .inner_margin(Margin::same(8))
            .show(ui, |ui| {
                let edit = ui.add(
                    egui::TextEdit::multiline(&mut self.composer)
                        .hint_text(hint)
                        .desired_rows(3)
                        .frame(egui::Frame::new())
                        .desired_width(f32::INFINITY),
                );
                ui.horizontal(|ui| {
                    w::faint(ui, "Ctrl Enter to send");
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        let send = w::primary_button(ui, Some(icons::SEND), "Send").clicked()
                            || (edit.has_focus()
                                && ui.input(|i| i.key_pressed(egui::Key::Enter) && i.modifiers.command));
                        if send && !self.composer.trim().is_empty() {
                            cx.send(Command::SendMessage {
                                session: sess.id.clone(),
                                text: self.composer.trim().to_string(),
                            });
                            self.composer.clear();
                        }
                    });
                });
            });
    }
}

fn short_model(m: &str) -> String {
    m.trim_start_matches("claude-").to_string()
}

fn stat(ui: &mut Ui, label: &str, value: String) {
    let p = pal(ui);
    Frame::new()
        .fill(p.bg)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(RADIUS)
        .inner_margin(Margin::symmetric(10, 6))
        .show(ui, |ui| {
            ui.vertical(|ui| {
                ui.label(RichText::new(label).size(11.0).color(p.faint));
                ui.label(RichText::new(value).font(theme::semibold(13.5)).color(p.text));
            });
        });
}

fn entry(ui: &mut Ui, e: &TranscriptEntry) {
    let p = pal(ui);
    match e.kind {
        EntryKind::User => {
            ui.add_space(6.0);
            Frame::new()
                .fill(p.accent_soft)
                .stroke(Stroke::new(1.0, p.accent.gamma_multiply(0.35)))
                .corner_radius(RADIUS)
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("You").font(theme::semibold(12.0)).color(p.accent));
                        w::faint(ui, util::clock_secs(e.at));
                    });
                    w::prose(ui, &cp_core::truncate(&e.text, 4000));
                });
            ui.add_space(6.0);
        }
        EntryKind::Assistant => {
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label(RichText::new("Claude").font(theme::semibold(12.0)).color(p.text));
                w::faint(ui, util::clock_secs(e.at));
            });
            w::prose(ui, &e.text);
            ui.add_space(4.0);
        }
        EntryKind::ToolUse => {
            ui.horizontal(|ui| {
                w::icon(ui, icons::CODE, 11.0, p.accent);
                ui.add(egui::Label::new(RichText::new(&e.text).font(theme::mono(12.0)).color(p.muted)).truncate())
                    .on_hover_text(&e.text);
            });
        }
        EntryKind::ToolResult => {
            let color = if e.is_error { p.danger } else { p.faint };
            let first = e.text.lines().next().unwrap_or("").to_string();
            egui::CollapsingHeader::new(
                RichText::new(format!("↳ {}", cp_core::truncate(&first, 90)))
                    .font(theme::mono(11.5))
                    .color(color),
            )
            .id_salt(("tool-result", e.id))
            .default_open(false)
            .show(ui, |ui| w::code_block(ui, &e.text, 260.0));
        }
        EntryKind::Result => {
            ui.add_space(4.0);
            let (glyph, color) = if e.is_error {
                (icons::ERROR, p.danger)
            } else {
                (icons::CHECK, p.success)
            };
            Frame::new()
                .fill(color.gamma_multiply(0.08))
                .stroke(Stroke::new(1.0, color.gamma_multiply(0.35)))
                .corner_radius(RADIUS)
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.horizontal(|ui| {
                        w::icon(ui, glyph, 12.0, color);
                        ui.label(
                            RichText::new(if e.is_error {
                                "Turn ended with an error"
                            } else {
                                "Turn finished"
                            })
                            .font(theme::semibold(12.5))
                            .color(color),
                        );
                    });
                });
            ui.add_space(6.0);
        }
        EntryKind::Error => {
            w::error_banner(ui, &cp_core::truncate(&e.text, 800));
            ui.add_space(4.0);
        }
        EntryKind::System => {
            w::faint(ui, &e.text);
        }
    }
}

fn instructions(ui: &mut Ui, cx: &mut Ctx, sess: &Session) {
    let s = cx.s;
    let p = pal(ui);
    w::section_label(ui, "Rules applied");
    ui.add_space(4.0);
    if sess.rules_used.is_empty() {
        w::faint(ui, "No rules were applied to this session.");
    }
    for r in &sess.rules_used {
        ui.horizontal(|ui| {
            let current = s.rules.iter().find(|x| x.id == r.rule_id).map(|x| x.version);
            if ui.link(&r.name).clicked() {
                cx.go(Nav::Rule(r.rule_id));
            }
            ui.label(
                RichText::new(format!("v{}", r.version))
                    .font(theme::mono(11.5))
                    .color(p.faint),
            );
            if let Some(cur) = current.filter(|c| *c != r.version) {
                w::pill(ui, &format!("now v{cur}"), p.info);
            }
        });
    }
    ui.add_space(12.0);
    w::section_label(ui, "Appended system prompt");
    ui.add_space(4.0);
    if sess.instructions.trim().is_empty() {
        w::faint(ui, "Empty.");
    } else {
        w::code_block(ui, &sess.instructions, f32::INFINITY);
    }
}
