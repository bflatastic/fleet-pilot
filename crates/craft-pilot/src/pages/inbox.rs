//! Questions and decisions from every session, answered in one place.

use cp_core::{Question, QuestionKind, QuestionStatus};
use cp_engine::{Answer, Command};
use egui::{Align, Frame, Layout, Margin, RichText, Stroke, Ui};

use crate::app::{Ctx, Nav};
use crate::theme::{self, RADIUS, RADIUS_LG, pal};
use crate::widgets as w;
use crate::{icons, util};

#[derive(Clone, Copy, PartialEq, Default)]
enum Tab {
    #[default]
    Pending,
    Resolved,
}

#[derive(Default)]
pub struct InboxPage {
    tab: Tab,
    search: String,
}

/// Unsent answer state for one question card (kept in egui memory so any page can show cards).
#[derive(Clone, Default)]
struct Draft {
    /// Selected option labels per question.
    picks: Vec<Vec<String>>,
    /// Free-text answer per question ("Other").
    other: Vec<String>,
    /// Guidance sent with a denial / change request.
    note: String,
}

/// One-line description used in lists and notifications.
pub fn question_summary(q: &Question) -> String {
    match q.kind {
        QuestionKind::Question => q
            .choices()
            .first()
            .map(|c| c.question.clone())
            .unwrap_or_else(|| "Claude has a question".into()),
        QuestionKind::Plan => "Approve the proposed plan".into(),
        QuestionKind::Permission => {
            let field = |k: &str| q.input.get(k).and_then(|v| v.as_str()).map(str::to_string);
            let detail = field("command")
                .or_else(|| field("file_path"))
                .or_else(|| field("url"))
                .or_else(|| field("pattern"));
            match detail {
                Some(d) => format!("Allow {}: {}", q.tool_name, d.lines().next().unwrap_or_default()),
                None => format!("Allow {}?", q.tool_name),
            }
        }
    }
}

impl InboxPage {
    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let pending: Vec<&Question> = s.pending_questions().collect();
        let subtitle = match pending.len() {
            0 => "Nothing needs your attention.".to_string(),
            1 => "1 session is waiting for you.".to_string(),
            n => format!("{n} sessions are waiting for you."),
        };
        w::page_header(ui, "Inbox", &subtitle, |ui| {
            w::search_field(ui, &mut self.search, "Filter", 160.0);
        });
        ui.horizontal(|ui| {
            if w::chip(ui, "Pending", Some(pending.len()), self.tab == Tab::Pending).clicked() {
                self.tab = Tab::Pending;
            }
            let resolved = s.questions.len() - pending.len();
            if w::chip(ui, "Resolved", Some(resolved), self.tab == Tab::Resolved).clicked() {
                self.tab = Tab::Resolved;
            }
        });
        ui.add_space(12.0);
        let q = self.search.to_lowercase();
        let matches = |x: &&Question| {
            q.is_empty()
                || question_summary(x).to_lowercase().contains(&q)
                || s.session(&x.session_id)
                    .is_some_and(|sess| sess.title.to_lowercase().contains(&q))
        };

        egui::ScrollArea::vertical().id_salt("inbox").auto_shrink([false, false]).show(ui, |ui| {
            ui.set_max_width(900.0);
            match self.tab {
                Tab::Pending => {
                    let list: Vec<&Question> = pending.into_iter().filter(matches).collect();
                    if list.is_empty() {
                        w::empty_state(ui, icons::INBOX, "Inbox zero", "When Claude asks a question, wants permission for a tool, or proposes a plan, it lands here — from every session at once.", None);
                    }
                    for question in list {
                        question_card(ui, cx, question, false);
                        ui.add_space(12.0);
                    }
                }
                Tab::Resolved => {
                    let list: Vec<&Question> = s.questions.iter().filter(|x| x.status != QuestionStatus::Pending).filter(matches).take(300).collect();
                    if list.is_empty() {
                        w::muted(ui, "No past decisions yet.");
                    }
                    for question in list {
                        resolved_row(ui, cx, question);
                    }
                }
            }
        });
    }
}

fn resolved_row(ui: &mut Ui, cx: &mut Ctx, q: &Question) {
    let s = cx.s;
    let p = pal(ui);
    let resp = w::list_row(ui, egui::Id::unique(("resolved", q.id)), false, |ui| {
        w::split_row(
            ui,
            |ui| {
                let (label, color) = if q.status == QuestionStatus::Answered {
                    ("Answered", p.success)
                } else {
                    ("Expired", p.faint)
                };
                w::pill(ui, label, color);
            },
            |ui| {
                w::icon(ui, w::question_icon(q.kind), 13.0, p.muted);
                ui.vertical(|ui| {
                    ui.add(egui::Label::new(RichText::new(question_summary(q)).color(p.text)).truncate());
                    let answer = q.answer.clone().unwrap_or_else(|| "No answer (session ended)".into());
                    ui.add(
                        egui::Label::new(RichText::new(answer.replace('\n', " · ")).size(12.5).color(p.muted))
                            .truncate(),
                    );
                    let title = s.session(&q.session_id).map(|x| x.title.as_str()).unwrap_or("");
                    ui.label(
                        RichText::new(format!(
                            "{title} · {}",
                            util::ago(q.resolved_at.unwrap_or(q.created_at))
                        ))
                        .size(11.5)
                        .color(p.faint),
                    );
                });
            },
        );
    });
    if resp.clicked() {
        cx.go(Nav::Session(q.session_id.clone()));
    }
}

/// Card for a pending question with everything needed to answer it. `compact` hides the
/// session header (used inside the session view).
pub fn question_card(ui: &mut Ui, cx: &mut Ctx, q: &Question, compact: bool) {
    let s = cx.s;
    let p = pal(ui);
    let draft_id = egui::Id::unique(("question-draft", q.id));
    let mut draft: Draft = ui.data_mut(|d| d.get_temp(draft_id)).unwrap_or_default();
    let choices = q.choices();
    draft.picks.resize(choices.len(), Vec::new());
    draft.other.resize(choices.len(), String::new());
    let mut answer: Option<Answer> = None;

    Frame::new()
        .fill(p.surface)
        .stroke(Stroke::new(1.0, p.warning.gamma_multiply(0.5)))
        .corner_radius(RADIUS_LG)
        .inner_margin(Margin::same(16))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                w::icon(ui, w::question_icon(q.kind), 14.0, p.warning);
                ui.label(RichText::new(q.kind.label()).font(theme::semibold(13.0)).color(p.warning));
                if q.kind == QuestionKind::Permission {
                    w::pill(ui, &q.tool_name, p.muted);
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| w::faint(ui, util::ago(q.created_at)));
            });
            if !compact {
                ui.horizontal_wrapped(|ui| {
                    if let Some(sess) = s.session(&q.session_id)
                        && ui.link(RichText::new(&sess.title).size(12.5)).clicked() {
                            cx.go(Nav::Session(sess.id.clone()));
                        }
                    if let Some(r) = s.repo(q.repo_id) {
                        w::faint(ui, format!("· {}", r.name));
                    }
                    if let Some(t) = q.task_id
                        && ui.link(RichText::new(format!("task #{t}")).size(12.5)).clicked() {
                            cx.go(Nav::Task(t));
                        }
                });
            }
            ui.add_space(8.0);

            match q.kind {
                QuestionKind::Question => {
                    for (i, c) in choices.iter().enumerate() {
                        if !c.header.is_empty() {
                            w::section_label(ui, &c.header);
                        }
                        ui.label(RichText::new(&c.question).font(theme::semibold(14.0)).color(p.text));
                        ui.add_space(4.0);
                        for opt in &c.options {
                            let picked = draft.picks[i].contains(&opt.label);
                            if option_button(ui, &opt.label, &opt.description, picked, c.multi_select).clicked() {
                                if c.multi_select {
                                    if picked { draft.picks[i].retain(|l| l != &opt.label) } else { draft.picks[i].push(opt.label.clone()) }
                                } else {
                                    draft.picks[i] = vec![opt.label.clone()];
                                }
                                draft.other[i].clear();
                            }
                        }
                        let other = ui.add(egui::TextEdit::singleline(&mut draft.other[i]).hint_text("Or type your own answer…").desired_width(f32::INFINITY));
                        if other.changed() && !draft.other[i].is_empty() && !c.multi_select {
                            draft.picks[i].clear();
                        }
                        ui.add_space(8.0);
                    }
                    let complete = choices.iter().enumerate().all(|(i, _)| !draft.picks[i].is_empty() || !draft.other[i].trim().is_empty());
                    ui.horizontal(|ui| {
                        if ui.add_enabled_ui(complete, |ui| w::primary_button(ui, Some(icons::SEND), "Send answer")).inner.clicked() {
                            let pairs = choices
                                .iter()
                                .enumerate()
                                .map(|(i, c)| {
                                    let mut parts = draft.picks[i].clone();
                                    if !draft.other[i].trim().is_empty() {
                                        parts.push(draft.other[i].trim().to_string());
                                    }
                                    (c.question.clone(), parts.join(", "))
                                })
                                .collect();
                            answer = Some(Answer::Choices(pairs));
                        }
                        if w::ghost_button(ui, None, "Decline to answer").clicked() {
                            answer = Some(Answer::Deny("The developer chose not to answer. Continue with your best judgement or stop and explain.".into()));
                        }
                    });
                }
                QuestionKind::Plan => {
                    Frame::new().fill(p.bg).stroke(Stroke::new(1.0, p.border)).corner_radius(RADIUS).inner_margin(Margin::same(12)).show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        egui::ScrollArea::vertical().id_salt(("plan", q.id)).max_height(320.0).show(ui, |ui| w::prose(ui, &q.context));
                    });
                    ui.add_space(8.0);
                    ui.add(egui::TextEdit::multiline(&mut draft.note).hint_text("Feedback if you want changes…").desired_rows(2).desired_width(f32::INFINITY));
                    ui.add_space(6.0);
                    ui.horizontal(|ui| {
                        if w::primary_button(ui, Some(icons::CHECK), "Approve plan").clicked() {
                            answer = Some(Answer::Allow);
                        }
                        if ui.add_enabled_ui(!draft.note.trim().is_empty(), |ui| w::secondary_button(ui, Some(icons::EDIT), "Request changes")).inner.clicked() {
                            answer = Some(Answer::Deny(draft.note.trim().to_string()));
                        }
                    });
                }
                QuestionKind::Permission => {
                    ui.label(RichText::new(question_summary(q)).font(theme::semibold(14.0)).color(p.text));
                    ui.add_space(6.0);
                    w::code_block(ui, &q.context, 220.0);
                    ui.add_space(8.0);
                    ui.add(egui::TextEdit::singleline(&mut draft.note).hint_text("Optional guidance for Claude (sent if you deny)").desired_width(f32::INFINITY));
                    ui.add_space(6.0);
                    ui.horizontal(|ui| {
                        if w::primary_button(ui, Some(icons::CHECK), "Allow").clicked() {
                            answer = Some(Answer::Allow);
                        }
                        if w::danger_button(ui, Some(icons::CLOSE), "Deny").clicked() {
                            answer = Some(Answer::Deny(draft.note.trim().to_string()));
                        }
                    });
                }
            }
        });

    match answer {
        Some(a) => {
            cx.send(Command::Answer {
                question_id: q.id,
                answer: a,
            });
            ui.data_mut(|d| d.remove::<Draft>(draft_id));
        }
        None => {
            ui.data_mut(|d| d.insert_temp(draft_id, draft));
        }
    }
}

fn option_button(ui: &mut Ui, label: &str, description: &str, picked: bool, multi: bool) -> egui::Response {
    let p = pal(ui);
    let id = egui::Id::unique(("opt", label, ui.next_auto_id()));
    let inner = Frame::new()
        .fill(if picked { p.accent_soft } else { p.bg })
        .stroke(Stroke::new(1.0, if picked { p.accent } else { p.border }))
        .corner_radius(RADIUS)
        .inner_margin(Margin::symmetric(12, 8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                let mark = match (multi, picked) {
                    (true, true) => icons::CHECK,
                    (_, true) => icons::DOT,
                    _ => " ",
                };
                let (r, _) = ui.allocate_exact_size(egui::vec2(16.0, 16.0), egui::Sense::hover());
                ui.painter().rect_stroke(
                    r,
                    if multi { 3 } else { 8 },
                    Stroke::new(1.0, if picked { p.accent } else { p.border_strong }),
                    egui::StrokeKind::Inside,
                );
                ui.painter().text(
                    r.center(),
                    egui::Align2::CENTER_CENTER,
                    mark,
                    theme::icon_font(9.0),
                    p.accent,
                );
                ui.vertical(|ui| {
                    ui.label(RichText::new(label).color(p.text));
                    if !description.is_empty() {
                        ui.label(RichText::new(description).size(12.0).color(p.faint));
                    }
                });
            });
        });
    ui.add_space(4.0);
    ui.interact(inner.response.rect, id, egui::Sense::click())
        .on_hover_cursor(egui::CursorIcon::PointingHand)
}
