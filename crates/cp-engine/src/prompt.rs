//! Builds the first message of a task session and the template variables rules can use.

use cp_core::rules::Vars;
use cp_core::{Repo, Task, TaskSource};

/// Variables available to every rule as `{{name}}`.
pub const VARIABLES: &[(&str, &str)] = &[
    ("task.id", "Task number in Craft Pilot"),
    ("task.title", "Task title"),
    ("task.source", "manual, issue or pr"),
    ("task.number", "GitHub issue / PR number (empty for manual tasks)"),
    ("task.url", "GitHub URL of the issue / PR"),
    ("workflow", "Workflow key, e.g. bug-fix"),
    ("repo", "Repository name"),
    ("repo.path", "Main checkout path"),
    ("repo.github", "owner/name on GitHub"),
    ("repo.default_branch", "Default branch"),
    ("branch", "Branch the session works on"),
    ("worktree", "Working directory of the session"),
];

pub fn vars(task: Option<&Task>, repo: Option<&Repo>, branch: Option<&str>, cwd: &str, workflow: Option<&str>) -> Vars {
    let mut v = Vars::new();
    let mut set = |k: &str, val: String| {
        v.insert(k.to_string(), val);
    };
    if let Some(t) = task {
        set("task.id", t.id.to_string());
        set("task.title", t.title.clone());
        set("task.source", t.source.as_str().to_string());
        set(
            "task.number",
            t.source_number.map(|n| n.to_string()).unwrap_or_default(),
        );
        set("task.url", t.source_url.clone().unwrap_or_default());
    }
    if let Some(r) = repo {
        set("repo", r.name.clone());
        set("repo.path", r.path.clone());
        set("repo.github", r.github.clone().unwrap_or_default());
        set("repo.default_branch", r.default_branch.clone());
    }
    set("workflow", workflow.unwrap_or_default().to_string());
    set("branch", branch.unwrap_or_default().to_string());
    set("worktree", cwd.to_string());
    v
}

/// The first user message for a task session. Neutral on purpose: *how* to do the work comes
/// from the developer's rules and workflow directives, not from hardcoded instructions.
pub fn task_message(
    task: &Task,
    repo: Option<&Repo>,
    branch: Option<&str>,
    cwd: &str,
    previous_error: Option<&str>,
) -> String {
    let mut m = format!("# Task: {}\n\n", task.title);
    if let Some(r) = repo {
        m.push_str(&format!("- Repository: {}", r.name));
        if let Some(gh) = &r.github {
            m.push_str(&format!(" (github.com/{gh})"));
        }
        m.push('\n');
    }
    m.push_str(&format!("- Working directory: `{cwd}`"));
    if let Some(b) = branch {
        m.push_str(&format!(" (isolated git worktree on branch `{b}`)"));
    }
    m.push('\n');
    match (task.source, task.source_number) {
        (TaskSource::Issue, Some(n)) => m.push_str(&format!("- GitHub issue #{n}")),
        (TaskSource::PullRequest, Some(n)) => m.push_str(&format!("- GitHub pull request #{n}")),
        _ => {}
    }
    if task.source_number.is_some() {
        if let Some(url) = &task.source_url {
            m.push_str(&format!(": {url}"));
        }
        m.push('\n');
    }
    if !task.description.trim().is_empty() {
        let heading = match task.source {
            TaskSource::Manual => "Instructions",
            _ => "Description",
        };
        m.push_str(&format!("\n## {heading}\n\n{}\n", task.description.trim()));
    }
    if let Some(err) = previous_error.filter(|e| !e.trim().is_empty()) {
        m.push_str(&format!(
            "\n## Previous attempt\n\nA previous attempt at this task failed with:\n\n```\n{}\n```\n",
            err.trim()
        ));
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_task_message() {
        let mut t = Task::new("#12 Crash on save", Some(1));
        t.source = TaskSource::Issue;
        t.source_number = Some(12);
        t.source_url = Some("https://github.com/a/b/issues/12".into());
        t.description = "Steps to reproduce".into();
        let repo = Repo {
            id: 1,
            project_id: None,
            name: "b".into(),
            path: "C:/b".into(),
            github: Some("a/b".into()),
            default_branch: "main".into(),
            created_at: 0,
        };
        let m = task_message(&t, Some(&repo), Some("cp/1-crash"), "C:/wt/1", Some("boom"));
        assert!(m.contains("GitHub issue #12: https://github.com/a/b/issues/12"));
        assert!(m.contains("branch `cp/1-crash`"));
        assert!(m.contains("## Description"));
        assert!(m.contains("boom"));
        let v = vars(Some(&t), Some(&repo), Some("cp/1-crash"), "C:/wt/1", Some("bug-fix"));
        assert_eq!(v["task.number"], "12");
        assert_eq!(v["repo.github"], "a/b");
        assert!(VARIABLES.iter().all(|(k, _)| v.contains_key(*k)));
    }
}
