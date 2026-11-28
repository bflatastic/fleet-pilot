//! GitHub access through the GitHub CLI (`gh`), reusing the developer's existing `gh auth`.
//!
//! Read operations are free to call; write operations (merge, close, comment, approve) are
//! only invoked by the engine after the developer explicitly confirmed them in the UI.

use std::process::Command;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Login {
    #[serde(default)]
    pub login: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Label {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Issue {
    pub number: i64,
    pub title: String,
    pub body: String,
    pub state: String,
    pub url: String,
    pub author: Option<Login>,
    pub labels: Vec<Label>,
    pub assignees: Vec<Login>,
    pub updated_at: String,
    pub created_at: String,
}

/// A CI check: either a GitHub Actions `CheckRun` or a commit `StatusContext`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Check {
    pub name: Option<String>,
    pub context: Option<String>,
    pub workflow_name: Option<String>,
    pub status: Option<String>,
    pub conclusion: Option<String>,
    pub state: Option<String>,
    pub details_url: Option<String>,
    pub target_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckState {
    Passed,
    Failed,
    Pending,
}

impl Check {
    pub fn label(&self) -> String {
        let name = self
            .name
            .clone()
            .or_else(|| self.context.clone())
            .unwrap_or_else(|| "check".into());
        match &self.workflow_name {
            Some(w) if !w.is_empty() && *w != name => format!("{w} / {name}"),
            _ => name,
        }
    }

    pub fn url(&self) -> Option<&str> {
        self.details_url.as_deref().or(self.target_url.as_deref())
    }

    pub fn state(&self) -> CheckState {
        let v = self
            .conclusion
            .as_deref()
            .filter(|c| !c.is_empty())
            .or(self.state.as_deref())
            .unwrap_or("");
        match v.to_ascii_uppercase().as_str() {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => CheckState::Passed,
            "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" | "STALE" => {
                CheckState::Failed
            }
            _ => CheckState::Pending,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CheckSummary {
    pub passed: usize,
    pub failed: usize,
    pub pending: usize,
}

impl CheckSummary {
    pub fn of(checks: &[Check]) -> Self {
        checks.iter().fold(Self::default(), |mut s, c| {
            match c.state() {
                CheckState::Passed => s.passed += 1,
                CheckState::Failed => s.failed += 1,
                CheckState::Pending => s.pending += 1,
            }
            s
        })
    }
    pub fn total(&self) -> usize {
        self.passed + self.failed + self.pending
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PullRequest {
    pub number: i64,
    pub title: String,
    pub body: String,
    pub url: String,
    pub author: Option<Login>,
    pub labels: Vec<Label>,
    pub head_ref_name: String,
    pub base_ref_name: String,
    pub is_draft: bool,
    /// MERGEABLE, CONFLICTING or UNKNOWN.
    pub mergeable: String,
    /// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or empty.
    pub review_decision: Option<String>,
    pub status_check_rollup: Option<Vec<Check>>,
    pub additions: i64,
    pub deletions: i64,
    pub changed_files: i64,
    pub updated_at: String,
}

impl PullRequest {
    pub fn checks(&self) -> &[Check] {
        self.status_check_rollup.as_deref().unwrap_or_default()
    }
    pub fn has_conflicts(&self) -> bool {
        self.mergeable.eq_ignore_ascii_case("CONFLICTING")
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrFile {
    pub path: String,
    pub additions: i64,
    pub deletions: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Review {
    pub author: Option<Login>,
    pub state: String,
    pub submitted_at: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IssueRef {
    pub number: i64,
    pub title: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrDetail {
    pub files: Vec<PrFile>,
    pub reviews: Vec<Review>,
    pub closing_issues_references: Vec<IssueRef>,
    /// CLEAN, BLOCKED, BEHIND, DIRTY (conflicts), UNSTABLE, ...
    pub merge_state_status: String,
    pub status_check_rollup: Option<Vec<Check>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

impl MergeMethod {
    pub const ALL: [MergeMethod; 3] = [MergeMethod::Squash, MergeMethod::Merge, MergeMethod::Rebase];
    pub fn flag(self) -> &'static str {
        match self {
            Self::Merge => "--merge",
            Self::Squash => "--squash",
            Self::Rebase => "--rebase",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Merge => "Merge commit",
            Self::Squash => "Squash and merge",
            Self::Rebase => "Rebase and merge",
        }
    }
}

/// A GitHub write operation. Constructed by the UI only after explicit confirmation.
#[derive(Debug, Clone, PartialEq)]
pub enum WriteOp {
    MergePr {
        number: i64,
        method: MergeMethod,
        delete_branch: bool,
    },
    ApprovePr {
        number: i64,
        body: String,
    },
    ClosePr {
        number: i64,
        comment: String,
    },
    CloseIssue {
        number: i64,
        comment: String,
    },
    Comment {
        number: i64,
        is_pr: bool,
        body: String,
    },
}

impl WriteOp {
    pub fn args(&self, repo: &str) -> Vec<String> {
        let s = |v: &str| v.to_string();
        let mut a: Vec<String> = match self {
            Self::MergePr {
                number,
                method,
                delete_branch,
            } => {
                let mut a = vec![s("pr"), s("merge"), number.to_string(), s(method.flag())];
                if *delete_branch {
                    a.push(s("--delete-branch"));
                }
                a
            }
            Self::ApprovePr { number, body } => {
                let mut a = vec![s("pr"), s("review"), number.to_string(), s("--approve")];
                if !body.trim().is_empty() {
                    a.extend([s("--body"), body.clone()]);
                }
                a
            }
            Self::ClosePr { number, comment } | Self::CloseIssue { number, comment } => {
                let kind = if matches!(self, Self::ClosePr { .. }) {
                    "pr"
                } else {
                    "issue"
                };
                let mut a = vec![s(kind), s("close"), number.to_string()];
                if !comment.trim().is_empty() {
                    a.extend([s("--comment"), comment.clone()]);
                }
                a
            }
            Self::Comment { number, is_pr, body } => {
                vec![
                    s(if *is_pr { "pr" } else { "issue" }),
                    s("comment"),
                    number.to_string(),
                    s("--body"),
                    body.clone(),
                ]
            }
        };
        a.extend([s("--repo"), s(repo)]);
        a
    }

    pub fn describe(&self) -> String {
        match self {
            Self::MergePr { number, method, .. } => format!("{} PR #{number}", method.label()),
            Self::ApprovePr { number, .. } => format!("Approve PR #{number}"),
            Self::ClosePr { number, .. } => format!("Close PR #{number}"),
            Self::CloseIssue { number, .. } => format!("Close issue #{number}"),
            Self::Comment { number, is_pr, .. } => {
                format!("Comment on {} #{number}", if *is_pr { "PR" } else { "issue" })
            }
        }
    }
}

fn gh(args: &[String]) -> Result<String> {
    let mut cmd = Command::new("gh");
    cmd.args(args).env("GH_PROMPT_DISABLED", "1").env("NO_COLOR", "1");
    cp_core::sys::hide_window(&mut cmd);
    let out = cmd
        .output()
        .context("running gh (is the GitHub CLI installed and on PATH?)")?;
    if !out.status.success() {
        bail!(
            "gh {}: {}",
            args.first().map(String::as_str).unwrap_or(""),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn gh_json<T: for<'de> Deserialize<'de>>(args: &[&str]) -> Result<T> {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let raw = gh(&args)?;
    serde_json::from_str(&raw).with_context(|| format!("parsing gh {} output", args.join(" ")))
}

const ISSUE_FIELDS: &str = "number,title,body,state,url,author,labels,assignees,updatedAt,createdAt";
const PR_FIELDS: &str = "number,title,body,url,author,labels,headRefName,baseRefName,isDraft,mergeable,reviewDecision,statusCheckRollup,additions,deletions,changedFiles,updatedAt";

pub fn list_issues(repo: &str, limit: usize) -> Result<Vec<Issue>> {
    gh_json(&[
        "issue",
        "list",
        "--repo",
        repo,
        "--state",
        "open",
        "--limit",
        &limit.to_string(),
        "--json",
        ISSUE_FIELDS,
    ])
}

pub fn list_prs(repo: &str, limit: usize) -> Result<Vec<PullRequest>> {
    gh_json(&[
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        "open",
        "--limit",
        &limit.to_string(),
        "--json",
        PR_FIELDS,
    ])
}

pub fn pr_detail(repo: &str, number: i64) -> Result<PrDetail> {
    gh_json(&[
        "pr",
        "view",
        &number.to_string(),
        "--repo",
        repo,
        "--json",
        "files,reviews,closingIssuesReferences,mergeStateStatus,statusCheckRollup",
    ])
}

pub fn execute(repo: &str, op: &WriteOp) -> Result<String> {
    gh(&op.args(repo)).map(|s| s.trim().to_string())
}

/// `gh auth status` summary for the environment check.
pub fn auth_status() -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.args(["auth", "status"]);
    cp_core::sys::hide_window(&mut cmd);
    match cmd.output() {
        Ok(o) if o.status.success() => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            Ok(text
                .lines()
                .find(|l| l.contains("Logged in"))
                .unwrap_or("Authenticated")
                .trim()
                .trim_start_matches('✓')
                .trim()
                .to_string())
        }
        Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().to_string()),
        Err(e) => Err(format!("GitHub CLI not found ({e})")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pr_list() {
        let raw = r#"[{"number":12,"title":"Fix","body":"","url":"https://github.com/a/b/pull/12","author":{"login":"me","is_bot":false},
            "labels":[{"id":"x","name":"bug","color":"d73a4a"}],"headRefName":"fix","baseRefName":"main","isDraft":false,
            "mergeable":"CONFLICTING","reviewDecision":"","statusCheckRollup":[
              {"__typename":"CheckRun","name":"build","workflowName":"CI","status":"COMPLETED","conclusion":"SUCCESS","detailsUrl":"u"},
              {"__typename":"CheckRun","name":"test","workflowName":"CI","status":"COMPLETED","conclusion":"FAILURE"},
              {"__typename":"StatusContext","context":"vercel","state":"PENDING","targetUrl":"t"}],
            "additions":5,"deletions":1,"changedFiles":2,"updatedAt":"2026-11-28T10:00:00Z"}]"#;
        let prs: Vec<PullRequest> = serde_json::from_str(raw).unwrap();
        let pr = &prs[0];
        assert!(pr.has_conflicts());
        assert_eq!(pr.labels[0].name, "bug");
        let sum = CheckSummary::of(pr.checks());
        assert_eq!(
            sum,
            CheckSummary {
                passed: 1,
                failed: 1,
                pending: 1
            }
        );
        assert_eq!(pr.checks()[0].label(), "CI / build");
        assert_eq!(pr.checks()[2].url(), Some("t"));
    }

    #[test]
    fn parses_null_rollup_and_issue() {
        let pr: PullRequest =
            serde_json::from_str(r#"{"number":1,"statusCheckRollup":null,"reviewDecision":null}"#).unwrap();
        assert!(pr.checks().is_empty());
        let issue: Issue =
            serde_json::from_str(r#"{"number":3,"title":"t","author":{"login":"x"},"labels":[]}"#).unwrap();
        assert_eq!(issue.author.unwrap().login, "x");
    }

    #[test]
    fn write_op_args() {
        let op = WriteOp::MergePr {
            number: 7,
            method: MergeMethod::Squash,
            delete_branch: true,
        };
        assert_eq!(
            op.args("a/b"),
            ["pr", "merge", "7", "--squash", "--delete-branch", "--repo", "a/b"]
        );
        let op = WriteOp::CloseIssue {
            number: 3,
            comment: String::new(),
        };
        assert_eq!(op.args("a/b"), ["issue", "close", "3", "--repo", "a/b"]);
        let op = WriteOp::Comment {
            number: 3,
            is_pr: true,
            body: "hi".into(),
        };
        assert_eq!(op.args("a/b"), ["pr", "comment", "3", "--body", "hi", "--repo", "a/b"]);
        assert_eq!(
            WriteOp::ApprovePr {
                number: 2,
                body: " ".into()
            }
            .describe(),
            "Approve PR #2"
        );
    }
}
