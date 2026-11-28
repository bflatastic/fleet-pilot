//! GitHub sync (issues, PRs, checks) and explicitly-approved write operations.

use cp_core::*;
use cp_github::{CheckSummary, WriteOp};

use crate::{Engine, Loadable, Msg, NewTask, Refs};

impl Engine {
    pub(crate) fn refresh_github(&mut self, only: Option<Id>) {
        let targets: Vec<(Id, String)> = {
            let s = self.state.read();
            s.repos
                .iter()
                .filter(|r| only.is_none_or(|id| r.id == id))
                .filter(|r| !s.github.get(&r.id).is_some_and(|g| g.loading))
                .filter_map(|r| r.github.clone().map(|gh| (r.id, gh)))
                .collect()
        };
        for (repo_id, slug) in targets {
            self.mutate(|s| s.github.entry(repo_id).or_default().loading = true);
            let tx = self.tx.clone();
            tokio::task::spawn_blocking(move || {
                let issues = cp_github::list_issues(&slug, 200).map_err(|e| format!("{e:#}"));
                let prs = cp_github::list_prs(&slug, 100).map_err(|e| format!("{e:#}"));
                let _ = tx.send(Msg::GithubFetched { repo_id, issues, prs });
            });
        }
    }

    pub(crate) fn auto_refresh_github(&mut self) {
        let minutes = self.settings().github_refresh_minutes;
        if minutes == 0 {
            return;
        }
        let cutoff = now_ms() - minutes as i64 * 60_000;
        let due: Vec<Id> = {
            let s = self.state.read();
            s.repos
                .iter()
                .filter(|r| r.github.is_some())
                .filter(|r| {
                    s.github
                        .get(&r.id)
                        .is_none_or(|g| !g.loading && g.fetched_at.is_none_or(|t| t < cutoff))
                })
                .map(|r| r.id)
                .collect()
        };
        for id in due {
            self.refresh_github(Some(id));
        }
    }

    pub(crate) fn on_github_fetched(
        &mut self,
        repo_id: Id,
        issues: Result<Vec<cp_github::Issue>, String>,
        prs: Result<Vec<cp_github::PullRequest>, String>,
    ) {
        let error = [issues.as_ref().err(), prs.as_ref().err()]
            .into_iter()
            .flatten()
            .next()
            .cloned();
        // Report CI / review / conflict changes on PRs we have seen before.
        let mut changes = Vec::new();
        if let Ok(list) = &prs {
            for pr in list {
                let sum = CheckSummary::of(pr.checks());
                let checks = if sum.failed > 0 {
                    "checks failing"
                } else if sum.pending > 0 {
                    "checks running"
                } else if sum.total() > 0 {
                    "checks passing"
                } else {
                    "no checks"
                };
                let review = pr
                    .review_decision
                    .as_deref()
                    .filter(|r| !r.is_empty())
                    .unwrap_or("no review")
                    .to_lowercase()
                    .replace('_', " ");
                let conflict = if pr.has_conflicts() { ", has conflicts" } else { "" };
                let key = format!("{checks}, {review}{conflict}");
                if let Some(old) = self.pr_state.insert((repo_id, pr.number), key.clone())
                    && old != key
                {
                    let level = if sum.failed > 0 || pr.has_conflicts() {
                        Level::Warning
                    } else {
                        Level::Info
                    };
                    changes.push((level, format!("PR #{} {}: {key}", pr.number, truncate(&pr.title, 60))));
                }
            }
        }
        self.mutate(|s| {
            let g = s.github.entry(repo_id).or_default();
            g.loading = false;
            g.error = error.clone();
            if let Ok(i) = issues {
                g.issues = i;
            }
            if let Ok(p) = prs {
                g.prs = p;
            }
            g.fetched_at = Some(now_ms());
        });
        let refs = Refs {
            repo: Some(repo_id),
            ..Default::default()
        };
        for (level, msg) in changes {
            self.log(ActivityKind::GitHub, level, msg, refs.clone());
        }
        if let Some(e) = error {
            tracing::warn!("GitHub refresh failed for repo {repo_id}: {e}");
        }
    }

    pub(crate) fn load_pr_detail(&mut self, repo_id: Id, number: i64) {
        let Some(slug) = self.state.read().repo(Some(repo_id)).and_then(|r| r.github.clone()) else {
            return;
        };
        self.mutate(|s| {
            s.pr_details.insert((repo_id, number), Loadable::Loading);
        });
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let result = cp_github::pr_detail(&slug, number).map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::PrDetail {
                repo_id,
                number,
                result,
            });
        });
    }

    pub(crate) fn import_from_github(
        &mut self,
        repo_id: Id,
        number: i64,
        is_pr: bool,
        workflow: Option<String>,
        start_now: bool,
    ) {
        let item = {
            let s = self.state.read();
            let g = s.github.get(&repo_id);
            if is_pr {
                g.and_then(|g| g.prs.iter().find(|p| p.number == number))
                    .map(|p| (p.title.clone(), p.body.clone(), p.url.clone()))
            } else {
                g.and_then(|g| g.issues.iter().find(|i| i.number == number))
                    .map(|i| (i.title.clone(), i.body.clone(), i.url.clone()))
            }
        };
        let Some((title, body, url)) = item else {
            return;
        };
        self.create_task(NewTask {
            title: format!("#{number} {title}"),
            description: body,
            repo_id: Some(repo_id),
            workflow,
            priority: 1,
            source: if is_pr {
                TaskSource::PullRequest
            } else {
                TaskSource::Issue
            },
            source_number: Some(number),
            source_url: Some(url),
            approved: start_now,
            depends_on: Vec::new(),
        });
    }

    pub(crate) fn github_write(&mut self, repo_id: Id, op: WriteOp) {
        let Some(slug) = self.state.read().repo(Some(repo_id)).and_then(|r| r.github.clone()) else {
            return;
        };
        let what = op.describe();
        if !self.mutate(|s| s.github_writes.insert(what.clone())) {
            return; // the same operation is already running
        }
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let result = cp_github::execute(&slug, &op).map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::GithubWriteDone { repo_id, op, result });
        });
    }

    pub(crate) fn on_github_write_done(&mut self, repo_id: Id, op: WriteOp, result: Result<String, String>) {
        let what = op.describe();
        self.mutate(|s| s.github_writes.remove(&what));
        let (slug, path) = self
            .state
            .read()
            .repo(Some(repo_id))
            .map(|r| (r.github.clone().unwrap_or_default(), r.path.clone()))
            .unwrap_or_default();
        let (code, output) = match &result {
            Ok(out) => (Some(0), out.clone()),
            Err(e) => (Some(1), e.clone()),
        };
        // Bodies can be long; the audit keeps the command shape, not the full text.
        let command = format!(
            "gh {}",
            op.args(&slug)
                .iter()
                .map(|a| truncate(a, 60))
                .collect::<Vec<_>>()
                .join(" ")
        );
        self.push_audit(GitAudit {
            id: 0,
            at: now_ms(),
            repo_id: Some(repo_id),
            actor: "app".into(),
            command,
            cwd: path,
            exit_code: code,
            output: truncate(&output, 2000),
        });
        let refs = Refs {
            repo: Some(repo_id),
            ..Default::default()
        };
        match result {
            Ok(_) => self.log(ActivityKind::GitHub, Level::Success, format!("{what} on {slug}"), refs),
            Err(e) => self.log(ActivityKind::GitHub, Level::Error, format!("{what} failed: {e}"), refs),
        }
        self.refresh_github(Some(repo_id));
    }
}
