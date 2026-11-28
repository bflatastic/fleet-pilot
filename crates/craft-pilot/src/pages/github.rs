//! Issues and pull requests across every registered repository, with one-click agent workflows.
//! All GitHub writes go through a confirmation dialog.

use std::collections::BTreeSet;

use cp_core::{Id, Task};
use cp_engine::{AppState, CheckState, CheckSummary, Command, Issue, Loadable, MergeMethod, PullRequest};
use egui::{Align, Layout, RichText, Ui};

use super::overview::check_glyph;
use super::{detail_header, detail_panel, list_area};
use crate::app::{Ctx, Nav, Page};
use crate::dialogs::{Dialog, GithubForm};
use crate::theme::{self, pal};
use crate::widgets as w;
use crate::{forms, icons, util};

#[derive(Default)]
pub struct GithubPage {
    issues_tab: bool,
    repo: Option<Id>,
    search: String,
    label: Option<String>,
    author: Option<String>,
    hide_drafts: bool,
    selected: Option<(Id, i64)>,
}

/// Workflow key if the developer still has it configured.
fn workflow(s: &AppState, key: &str) -> Option<String> {
    s.workflows.iter().any(|w| w.key == key).then(|| key.to_string())
}

fn agent_tasks(s: &AppState, repo: Id, number: i64) -> Vec<&Task> {
    let mut v: Vec<&Task> = s.tasks_for_source(repo, number).collect();
    v.sort_by_key(|t| std::cmp::Reverse(t.created_at));
    v
}

fn review_pill(ui: &mut Ui, decision: Option<&str>) {
    let p = pal(ui);
    match decision.unwrap_or("") {
        "APPROVED" => w::pill(ui, "Approved", p.success),
        "CHANGES_REQUESTED" => w::pill(ui, "Changes requested", p.danger),
        "REVIEW_REQUIRED" => w::pill(ui, "Review required", p.muted),
        _ => return,
    };
}

impl GithubPage {
    pub fn select(&mut self, repo: Id, number: i64, is_pr: bool) {
        self.issues_tab = !is_pr;
        self.selected = Some((repo, number));
    }

    pub fn ui(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let loading = s.github.values().any(|g| g.loading);
        let fetched = s.github.values().filter_map(|g| g.fetched_at).max();
        let subtitle = match fetched {
            Some(t) => format!(
                "Across {} repositories · updated {}",
                s.repos.iter().filter(|r| r.github.is_some()).count(),
                util::ago(t)
            ),
            None if loading => "Loading from GitHub…".into(),
            None => "Open issues and pull requests from your repositories".into(),
        };
        w::page_header(ui, "Issues & PRs", &subtitle, |ui| {
            if loading {
                ui.spinner();
            } else if w::secondary_button(ui, Some(icons::REFRESH), "Refresh").clicked() {
                cx.send(Command::RefreshGithub(self.repo));
            }
        });

        if !s.repos.iter().any(|r| r.github.is_some()) {
            if w::empty_state(
                ui,
                icons::PULL,
                "No GitHub repositories",
                "Register a repository whose `origin` remote points at GitHub, and make sure the GitHub CLI is signed in (`gh auth login`).",
                Some("Add repository"),
            ) {
                cx.go(Nav::Page(Page::Repos));
            }
            return;
        }

        if let Some((repo, number)) = self.selected {
            let exists = s.github.get(&repo).is_some_and(|g| {
                if self.issues_tab {
                    g.issues.iter().any(|i| i.number == number)
                } else {
                    g.prs.iter().any(|p| p.number == number)
                }
            });
            if exists {
                detail_panel(ui, "github-detail", |ui| {
                    if self.issues_tab {
                        self.issue_detail(ui, cx, repo, number)
                    } else {
                        self.pr_detail(ui, cx, repo, number)
                    }
                });
            }
        }
        list_area(ui, |ui| self.list(ui, cx));
    }

    fn list(&mut self, ui: &mut Ui, cx: &mut Ctx) {
        let s = cx.s;
        let scope = self.repo;
        let in_scope = move |rid: &Id| scope.is_none_or(|r| r == *rid);
        let pr_count: usize = s
            .github
            .iter()
            .filter(|(r, _)| in_scope(r))
            .map(|(_, g)| g.prs.len())
            .sum();
        let issue_count: usize = s
            .github
            .iter()
            .filter(|(r, _)| in_scope(r))
            .map(|(_, g)| g.issues.len())
            .sum();
        ui.horizontal(|ui| {
            let mut issues = self.issues_tab;
            if w::segmented(
                ui,
                &mut issues,
                &[
                    (false, &format!("Pull requests  {pr_count}")),
                    (true, &format!("Issues  {issue_count}")),
                ],
            ) {
                self.issues_tab = issues;
                self.selected = None;
                self.label = None;
            }
            forms::repo_combo(ui, "gh-repo", s, &mut self.repo, Some("All repositories"), 170.0);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                w::search_field(ui, &mut self.search, "Search title, #number, author", 200.0);
            });
        });
        ui.add_space(6.0);

        // Label / author filters built from what is loaded.
        let mut labels = BTreeSet::new();
        let mut authors = BTreeSet::new();
        for g in s.github.iter().filter(|(r, _)| in_scope(r)).map(|(_, g)| g) {
            if self.issues_tab {
                for i in &g.issues {
                    labels.extend(i.labels.iter().map(|l| l.name.clone()));
                    authors.extend(i.author.as_ref().map(|a| a.login.clone()));
                }
            } else {
                for pr in &g.prs {
                    labels.extend(pr.labels.iter().map(|l| l.name.clone()));
                    authors.extend(pr.author.as_ref().map(|a| a.login.clone()));
                }
            }
        }
        ui.horizontal(|ui| {
            combo_filter(ui, "gh-label", "All labels", &mut self.label, &labels);
            combo_filter(ui, "gh-author", "All authors", &mut self.author, &authors);
            if !self.issues_tab {
                ui.checkbox(&mut self.hide_drafts, "Hide drafts");
            }
        });
        ui.add_space(8.0);

        for (rid, g) in s.github.iter().filter(|(r, _)| in_scope(r)) {
            if let Some(e) = &g.error {
                let name = s.repo(Some(*rid)).map(|r| r.name.as_str()).unwrap_or("");
                w::error_banner(ui, &format!("{name}: {e}"));
                ui.add_space(6.0);
            }
        }

        let q = self.search.trim().to_lowercase();
        let text_match = |title: &str, number: i64, author: Option<&str>| {
            q.is_empty()
                || title.to_lowercase().contains(&q)
                || format!("#{number}") == q
                || number.to_string() == q
                || author.is_some_and(|a| a.to_lowercase().contains(&q))
        };
        egui::ScrollArea::vertical()
            .id_salt("gh-list")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                let mut shown = 0;
                if self.issues_tab {
                    let mut items: Vec<(Id, &Issue)> = s
                        .github
                        .iter()
                        .filter(|(r, _)| in_scope(r))
                        .flat_map(|(r, g)| g.issues.iter().map(move |i| (*r, i)))
                        .collect();
                    items.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at));
                    for (rid, issue) in items {
                        let author = issue.author.as_ref().map(|a| a.login.as_str());
                        if !text_match(&issue.title, issue.number, author)
                            || self
                                .label
                                .as_ref()
                                .is_some_and(|l| !issue.labels.iter().any(|x| &x.name == l))
                            || self.author.as_ref().is_some_and(|a| Some(a.as_str()) != author)
                        {
                            continue;
                        }
                        shown += 1;
                        if issue_row(ui, cx, rid, issue, self.selected == Some((rid, issue.number))) {
                            self.selected = Some((rid, issue.number));
                        }
                    }
                } else {
                    let mut items: Vec<(Id, &PullRequest)> = s
                        .github
                        .iter()
                        .filter(|(r, _)| in_scope(r))
                        .flat_map(|(r, g)| g.prs.iter().map(move |i| (*r, i)))
                        .collect();
                    items.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at));
                    for (rid, pr) in items {
                        let author = pr.author.as_ref().map(|a| a.login.as_str());
                        if !text_match(&pr.title, pr.number, author)
                            || (self.hide_drafts && pr.is_draft)
                            || self
                                .label
                                .as_ref()
                                .is_some_and(|l| !pr.labels.iter().any(|x| &x.name == l))
                            || self.author.as_ref().is_some_and(|a| Some(a.as_str()) != author)
                        {
                            continue;
                        }
                        shown += 1;
                        if pr_row(ui, cx, rid, pr, self.selected == Some((rid, pr.number))) {
                            self.selected = Some((rid, pr.number));
                            if !matches!(
                                s.pr_details.get(&(rid, pr.number)),
                                Some(Loadable::Ready(_) | Loadable::Loading)
                            ) {
                                cx.send(Command::LoadPrDetail {
                                    repo_id: rid,
                                    number: pr.number,
                                });
                            }
                        }
                    }
                }
                if shown == 0 {
                    ui.add_space(30.0);
                    ui.vertical_centered(|ui| {
                        if s.github.values().any(|g| g.loading && g.fetched_at.is_none()) {
                            w::loading(ui, "Loading…");
                        } else {
                            w::muted(
                                ui,
                                if self.issues_tab {
                                    "No open issues match."
                                } else {
                                    "No open pull requests match."
                                },
                            );
                        }
                    });
                }
            });
    }

    fn pr_detail(&mut self, ui: &mut Ui, cx: &mut Ctx, repo_id: Id, number: i64) {
        let s = cx.s;
        let p = pal(ui);
        let Some(pr) = s
            .github
            .get(&repo_id)
            .and_then(|g| g.prs.iter().find(|x| x.number == number))
        else {
            return;
        };
        if detail_header(ui, &pr.title) {
            self.selected = None;
            return;
        }
        let repo = s.repo(Some(repo_id));
        let author = pr.author.as_ref().map(|a| a.login.as_str()).unwrap_or("unknown");
        w::faint(
            ui,
            format!(
                "#{} · {} · {author} · {} → {} · updated {}",
                pr.number,
                repo.map(|r| r.name.as_str()).unwrap_or(""),
                pr.head_ref_name,
                pr.base_ref_name,
                ago_iso(&pr.updated_at)
            ),
        );
        ui.add_space(8.0);
        ui.horizontal_wrapped(|ui| {
            if pr.is_draft {
                w::pill(ui, "Draft", p.muted);
            }
            review_pill(ui, pr.review_decision.as_deref());
            if pr.has_conflicts() {
                w::pill(ui, "Merge conflicts", p.danger);
            }
            w::pill(
                ui,
                &format!("+{} −{} · {} files", pr.additions, pr.deletions, pr.changed_files),
                p.muted,
            );
            for l in &pr.labels {
                w::label_chip(ui, &l.name, &l.color);
            }
        });
        ui.add_space(12.0);

        let busy = |what: &str| s.github_writes.contains(what);
        ui.horizontal_wrapped(|ui| {
            let review_wf = workflow(s, "pr-review");
            if w::primary_button(ui, Some(icons::PLAY), "Review with Claude")
                .on_hover_text("Creates an approved PR-review task that starts right away")
                .clicked()
            {
                cx.send(Command::ImportFromGithub {
                    repo_id,
                    number,
                    is_pr: true,
                    workflow: review_wf,
                    start_now: true,
                });
                cx.toast(cp_core::Level::Info, format!("Queued a review of PR #{number}"));
            }
            if w::secondary_button(ui, Some(icons::ADD), "Create task").clicked() {
                cx.send(Command::ImportFromGithub {
                    repo_id,
                    number,
                    is_pr: true,
                    workflow: None,
                    start_now: false,
                });
                cx.toast(cp_core::Level::Info, format!("Created a task for PR #{number}"));
            }
            if w::secondary_button(ui, Some(icons::OPEN_EXTERNAL), "GitHub").clicked() {
                ui.ctx().open_url(egui::OpenUrl::new_tab(&pr.url));
            }
        });
        ui.add_space(6.0);
        ui.horizontal_wrapped(|ui| {
            let merging = MergeMethod::ALL.iter().any(|m| {
                busy(
                    &cp_engine::WriteOp::MergePr {
                        number,
                        method: *m,
                        delete_branch: false,
                    }
                    .describe(),
                )
            });
            let can_merge = !pr.is_draft && !pr.has_conflicts() && !merging;
            if ui
                .add_enabled_ui(can_merge, |ui| {
                    w::danger_button(ui, Some(icons::MERGE), if merging { "Merging…" } else { "Merge…" })
                })
                .inner
                .on_disabled_hover_text("Drafts and conflicting PRs cannot be merged here")
                .clicked()
            {
                cx.open(Dialog::Github(GithubForm::Merge {
                    repo_id,
                    number,
                    title: pr.title.clone(),
                    method: MergeMethod::Squash,
                    delete_branch: true,
                }));
            }
            if w::secondary_button(ui, Some(icons::APPROVE), "Approve…").clicked() {
                cx.open(Dialog::Github(GithubForm::Approve {
                    repo_id,
                    number,
                    body: String::new(),
                }));
            }
            if w::secondary_button(ui, Some(icons::COMMENT), "Comment…").clicked() {
                cx.open(Dialog::Github(GithubForm::Comment {
                    repo_id,
                    number,
                    is_pr: true,
                    body: String::new(),
                }));
            }
            if w::ghost_button(ui, Some(icons::CLOSE), "Close…").clicked() {
                cx.open(Dialog::Github(GithubForm::Close {
                    repo_id,
                    number,
                    is_pr: true,
                    comment: String::new(),
                }));
            }
        });
        ui.add_space(14.0);

        agent_work(ui, cx, repo_id, number, "Agent reviews & work");

        // Checks (the PR's test results).
        let detail = s.pr_details.get(&(repo_id, number));
        let checks = detail
            .and_then(|d| d.ready())
            .and_then(|d| d.status_check_rollup.as_deref())
            .unwrap_or(pr.checks());
        let sum = CheckSummary::of(checks);
        ui.horizontal(|ui| {
            w::section_label(ui, "Checks");
            let (glyph, color) = check_glyph(p, &sum);
            w::icon(ui, glyph, 11.0, color);
            w::faint(
                ui,
                format!(
                    "{} passed · {} failed · {} pending",
                    sum.passed, sum.failed, sum.pending
                ),
            );
        });
        ui.add_space(4.0);
        if checks.is_empty() {
            w::faint(ui, "No checks reported.");
        }
        for c in checks {
            ui.horizontal(|ui| {
                let (glyph, color) = match c.state() {
                    CheckState::Passed => (icons::CHECK, p.success),
                    CheckState::Failed => (icons::ERROR, p.danger),
                    CheckState::Pending => (icons::CLOCK, p.warning),
                };
                w::icon(ui, glyph, 11.0, color);
                match c.url() {
                    Some(url) => {
                        if ui.link(c.label()).clicked() {
                            ui.ctx().open_url(egui::OpenUrl::new_tab(url));
                        }
                    }
                    None => {
                        ui.label(c.label());
                    }
                }
            });
        }
        ui.add_space(14.0);

        match detail {
            None | Some(Loadable::Loading) => w::loading(ui, "Loading files and reviews…"),
            Some(Loadable::Failed(e)) => w::error_banner(ui, e),
            Some(Loadable::Ready(d)) => {
                if !d.merge_state_status.is_empty() {
                    w::faint(
                        ui,
                        format!("Merge state: {}", d.merge_state_status.to_lowercase().replace('_', " ")),
                    );
                    ui.add_space(8.0);
                }
                if !d.closing_issues_references.is_empty() {
                    w::section_label(ui, "Closes");
                    for r in &d.closing_issues_references {
                        if ui
                            .link(format!("#{} {}", r.number, r.title.as_deref().unwrap_or("")))
                            .clicked()
                        {
                            cx.go(Nav::Issue(repo_id, r.number));
                        }
                    }
                    ui.add_space(12.0);
                }
                w::section_label(ui, &format!("Changed files ({})", d.files.len()));
                ui.add_space(4.0);
                for f in d.files.iter().take(200) {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(format!("+{}", f.additions))
                                .font(theme::mono(11.5))
                                .color(p.success),
                        );
                        ui.label(
                            RichText::new(format!("−{}", f.deletions))
                                .font(theme::mono(11.5))
                                .color(p.danger),
                        );
                        ui.add(
                            egui::Label::new(RichText::new(&f.path).font(theme::mono(12.0)).color(p.text)).truncate(),
                        );
                    });
                }
                ui.add_space(12.0);
                if !d.reviews.is_empty() {
                    w::section_label(ui, "Reviews");
                    ui.add_space(4.0);
                    for r in &d.reviews {
                        let who = r.author.as_ref().map(|a| a.login.as_str()).unwrap_or("someone");
                        ui.horizontal(|ui| {
                            w::avatar(ui, who, 18.0);
                            ui.label(RichText::new(who).font(theme::semibold(12.5)));
                            w::faint(ui, r.state.to_lowercase().replace('_', " "));
                        });
                        if !r.body.trim().is_empty() {
                            w::prose(ui, &cp_core::truncate(&r.body, 1200));
                        }
                    }
                    ui.add_space(12.0);
                }
            }
        }
        related_issues(ui, cx, repo_id, pr);
        if !pr.body.trim().is_empty() {
            w::section_label(ui, "Description");
            ui.add_space(4.0);
            w::prose(ui, &pr.body);
        }
    }

    fn issue_detail(&mut self, ui: &mut Ui, cx: &mut Ctx, repo_id: Id, number: i64) {
        let s = cx.s;
        let Some(issue) = s
            .github
            .get(&repo_id)
            .and_then(|g| g.issues.iter().find(|x| x.number == number))
        else {
            return;
        };
        if detail_header(ui, &issue.title) {
            self.selected = None;
            return;
        }
        let author = issue.author.as_ref().map(|a| a.login.as_str()).unwrap_or("unknown");
        w::faint(
            ui,
            format!(
                "#{} · {} · opened by {author} · updated {}",
                issue.number,
                s.repo(Some(repo_id)).map(|r| r.name.as_str()).unwrap_or(""),
                ago_iso(&issue.updated_at)
            ),
        );
        ui.add_space(8.0);
        ui.horizontal_wrapped(|ui| {
            for l in &issue.labels {
                w::label_chip(ui, &l.name, &l.color);
            }
            for a in &issue.assignees {
                w::avatar(ui, &a.login, 20.0);
            }
        });
        ui.add_space(12.0);
        ui.horizontal_wrapped(|ui| {
            if w::primary_button(ui, Some(icons::PLAY), "Fix with Claude")
                .on_hover_text("Creates an approved bug-fix task that starts right away")
                .clicked()
            {
                cx.send(Command::ImportFromGithub {
                    repo_id,
                    number,
                    is_pr: false,
                    workflow: workflow(s, "bug-fix"),
                    start_now: true,
                });
                cx.toast(cp_core::Level::Info, format!("Queued a fix for #{number}"));
            }
            if w::secondary_button(ui, Some(icons::TAG), "Triage")
                .on_hover_text("Runs the issue-triage workflow")
                .clicked()
            {
                cx.send(Command::ImportFromGithub {
                    repo_id,
                    number,
                    is_pr: false,
                    workflow: workflow(s, "issue-triage"),
                    start_now: true,
                });
            }
            if w::secondary_button(ui, Some(icons::ADD), "Create task").clicked() {
                cx.send(Command::ImportFromGithub {
                    repo_id,
                    number,
                    is_pr: false,
                    workflow: None,
                    start_now: false,
                });
                cx.toast(cp_core::Level::Info, format!("Created a task for #{number}"));
            }
        });
        ui.add_space(6.0);
        ui.horizontal_wrapped(|ui| {
            if w::secondary_button(ui, Some(icons::OPEN_EXTERNAL), "GitHub").clicked() {
                ui.ctx().open_url(egui::OpenUrl::new_tab(&issue.url));
            }
            if w::secondary_button(ui, Some(icons::COMMENT), "Comment…").clicked() {
                cx.open(Dialog::Github(GithubForm::Comment {
                    repo_id,
                    number,
                    is_pr: false,
                    body: String::new(),
                }));
            }
            if w::ghost_button(ui, Some(icons::CLOSE), "Close…").clicked() {
                cx.open(Dialog::Github(GithubForm::Close {
                    repo_id,
                    number,
                    is_pr: false,
                    comment: String::new(),
                }));
            }
        });
        ui.add_space(14.0);
        agent_work(ui, cx, repo_id, number, "Agent work");

        // PRs in the same repo that mention this issue.
        let needle = format!("#{number}");
        let related: Vec<&PullRequest> = s
            .github
            .get(&repo_id)
            .map(|g| {
                g.prs
                    .iter()
                    .filter(|pr| pr.title.contains(&needle) || pr.body.contains(&needle))
                    .collect()
            })
            .unwrap_or_default();
        if !related.is_empty() {
            w::section_label(ui, "Related pull requests");
            ui.add_space(4.0);
            for pr in related {
                if ui.link(format!("#{} {}", pr.number, pr.title)).clicked() {
                    cx.go(Nav::Pr(repo_id, pr.number));
                }
            }
            ui.add_space(12.0);
        }
        w::section_label(ui, "Description");
        ui.add_space(4.0);
        if issue.body.trim().is_empty() {
            w::faint(ui, "No description.");
        } else {
            w::prose(ui, &issue.body);
        }
    }
}

fn combo_filter(ui: &mut Ui, id: &str, all: &str, value: &mut Option<String>, options: &BTreeSet<String>) {
    egui::ComboBox::from_id_salt(id)
        .selected_text(value.clone().unwrap_or_else(|| all.to_string()))
        .width(150.0)
        .show_ui(ui, |ui| {
            ui.selectable_value(value, None, all);
            for o in options {
                ui.selectable_value(value, Some(o.clone()), o);
            }
        });
}

fn linked_task_pill(ui: &mut Ui, s: &AppState, repo: Id, number: i64) {
    if let Some(t) = agent_tasks(s, repo, number).first() {
        w::task_pill(ui, t.status).on_hover_text(format!("Task #{}", t.id));
    }
}

fn pr_row(ui: &mut Ui, cx: &mut Ctx, rid: Id, pr: &PullRequest, selected: bool) -> bool {
    let s = cx.s;
    let p = pal(ui);
    let sum = CheckSummary::of(pr.checks());
    w::list_row(ui, egui::Id::unique(("pr-row", rid, pr.number)), selected, |ui| {
        w::split_row(
            ui,
            |ui| {
                linked_task_pill(ui, s, rid, pr.number);
                if pr.has_conflicts() {
                    w::pill(ui, "Conflicts", p.danger);
                }
                review_pill(ui, pr.review_decision.as_deref());
                if pr.is_draft {
                    w::pill(ui, "Draft", p.muted);
                }
            },
            |ui| {
                let (glyph, color) = check_glyph(p, &sum);
                w::icon(ui, glyph, 13.0, color).on_hover_text(format!(
                    "{} passed · {} failed · {} pending",
                    sum.passed, sum.failed, sum.pending
                ));
                ui.vertical(|ui| {
                    ui.horizontal(|ui| {
                        ui.add(
                            egui::Label::new(
                                RichText::new(&pr.title)
                                    .font(theme::semibold(13.5))
                                    .color(if pr.is_draft { p.muted } else { p.text }),
                            )
                            .truncate(),
                        );
                    });
                    let repo = s.repo(Some(rid)).map(|r| r.name.as_str()).unwrap_or("");
                    let author = pr.author.as_ref().map(|a| a.login.as_str()).unwrap_or("");
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(format!(
                                "{repo} #{} · {author} · {}",
                                pr.number,
                                ago_iso(&pr.updated_at)
                            ))
                            .size(12.0)
                            .color(p.faint),
                        );
                        for l in pr.labels.iter().take(3) {
                            w::label_chip(ui, &l.name, &l.color);
                        }
                    });
                });
            },
        );
    })
    .clicked()
}

fn issue_row(ui: &mut Ui, cx: &mut Ctx, rid: Id, issue: &Issue, selected: bool) -> bool {
    let s = cx.s;
    let p = pal(ui);
    w::list_row(ui, egui::Id::unique(("issue-row", rid, issue.number)), selected, |ui| {
        w::split_row(
            ui,
            |ui| {
                linked_task_pill(ui, s, rid, issue.number);
                for a in issue.assignees.iter().take(3) {
                    w::avatar(ui, &a.login, 20.0);
                }
            },
            |ui| {
                w::icon(ui, icons::COMMENT, 13.0, p.success);
                ui.vertical(|ui| {
                    ui.add(
                        egui::Label::new(RichText::new(&issue.title).font(theme::semibold(13.5)).color(p.text))
                            .truncate(),
                    );
                    let repo = s.repo(Some(rid)).map(|r| r.name.as_str()).unwrap_or("");
                    let author = issue.author.as_ref().map(|a| a.login.as_str()).unwrap_or("");
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(format!(
                                "{repo} #{} · {author} · {}",
                                issue.number,
                                ago_iso(&issue.updated_at)
                            ))
                            .size(12.0)
                            .color(p.faint),
                        );
                        for l in issue.labels.iter().take(4) {
                            w::label_chip(ui, &l.name, &l.color);
                        }
                    });
                });
            },
        );
    })
    .clicked()
}

/// Tasks Craft Pilot ran for this issue/PR, with Claude's final summaries (agent reviews).
fn agent_work(ui: &mut Ui, cx: &mut Ctx, repo: Id, number: i64, title: &str) {
    let s = cx.s;
    let tasks = agent_tasks(s, repo, number);
    if tasks.is_empty() {
        return;
    }
    w::section_label(ui, title);
    ui.add_space(4.0);
    for t in tasks {
        w::card(ui, |ui| {
            ui.horizontal(|ui| {
                w::task_pill(ui, t.status);
                if ui
                    .link(format!(
                        "Task #{} · {}",
                        t.id,
                        t.workflow
                            .as_deref()
                            .map(|k| s.workflow_name(k))
                            .unwrap_or("no workflow")
                    ))
                    .clicked()
                {
                    cx.go(Nav::Task(t.id));
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    w::faint(ui, util::ago(t.updated_at))
                });
            });
            if let Some(r) = &t.result {
                ui.add_space(6.0);
                w::prose(ui, r);
            } else if let Some(e) = &t.error {
                ui.add_space(6.0);
                w::error_banner(ui, &cp_core::truncate(e, 300));
            }
        });
        ui.add_space(8.0);
    }
    ui.add_space(6.0);
}

fn related_issues(ui: &mut Ui, cx: &mut Ctx, repo_id: Id, pr: &PullRequest) {
    let s = cx.s;
    let Some(g) = s.github.get(&repo_id) else {
        return;
    };
    let mentioned: Vec<&Issue> = g
        .issues
        .iter()
        .filter(|i| pr.body.contains(&format!("#{}", i.number)) || pr.title.contains(&format!("#{}", i.number)))
        .collect();
    if mentioned.is_empty() {
        return;
    }
    w::section_label(ui, "Mentioned issues");
    ui.add_space(4.0);
    for i in mentioned {
        if ui.link(format!("#{} {}", i.number, i.title)).clicked() {
            cx.go(Nav::Issue(repo_id, i.number));
        }
    }
    ui.add_space(12.0);
}

/// GitHub timestamps are RFC 3339 strings.
fn ago_iso(ts: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(ts)
        .map(|d| util::ago(d.timestamp_millis()))
        .unwrap_or_default()
}
