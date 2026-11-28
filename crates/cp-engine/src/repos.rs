//! Repositories, projects, worktree cleanup and rules management.

use std::path::{Path, PathBuf};

use cp_core::*;

use crate::{Engine, Loadable, Msg, Refs};

/// Project documentation that can be imported as repository rules.
const RULE_FILES: &[&str] = &[
    "CLAUDE.md",
    "AGENTS.md",
    ".github/copilot-instructions.md",
    "CONTRIBUTING.md",
    ".cursorrules",
];

fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    norm(a) == norm(b)
}

impl Engine {
    pub(crate) fn add_repo(&mut self, path: PathBuf, project_id: Option<Id>) {
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let result = cp_git::inspect(&path).map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::RepoAdded {
                path,
                project_id,
                result,
            });
        });
    }

    pub(crate) fn on_repo_added(
        &mut self,
        path: PathBuf,
        project_id: Option<Id>,
        result: Result<cp_git::RepoInfo, String>,
    ) {
        let info = match result {
            Ok(info) => info,
            Err(e) => {
                let msg = format!("Could not add {}: {e}", path.display());
                self.log(ActivityKind::Error, Level::Error, msg, Refs::default());
                return;
            }
        };
        let root = PathBuf::from(&info.root)
            .to_string_lossy()
            .replace('/', std::path::MAIN_SEPARATOR_STR);
        if self.state.read().repos.iter().any(|r| same_path(&r.path, &root)) {
            self.log(
                ActivityKind::System,
                Level::Warning,
                format!("{root} is already registered"),
                Refs::default(),
            );
            return;
        }
        let name = Path::new(&root)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.clone());
        let repo = Repo {
            id: 0,
            project_id,
            name,
            path: root,
            github: info.github.clone(),
            default_branch: info.default_branch.clone(),
            created_at: now_ms(),
        };
        let Some(repo) = self.db(self.store.insert_repo(&repo)) else {
            return;
        };
        let id = repo.id;
        let name = repo.name.clone();
        self.mutate(|s| {
            s.repos.push(repo);
            s.repos.sort_by_key(|r| r.name.to_lowercase());
            s.repo_info.insert(id, Loadable::Ready(info));
        });
        self.log(
            ActivityKind::System,
            Level::Success,
            format!("Registered repository {name}"),
            Refs {
                repo: Some(id),
                ..Default::default()
            },
        );
        self.refresh_github(Some(id));
    }

    pub(crate) fn inspect_repo(&mut self, id: Id) {
        let Some(path) = self.state.read().repo(Some(id)).map(|r| r.path.clone()) else {
            return;
        };
        self.mutate(|s| {
            s.repo_info.entry(id).or_insert(Loadable::Loading);
        });
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let result = cp_git::inspect(Path::new(&path)).map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::RepoInspected { repo_id: id, result });
        });
    }

    pub(crate) fn on_repo_inspected(&mut self, id: Id, result: Result<cp_git::RepoInfo, String>) {
        let changed = match &result {
            Ok(info) => self.mutate(|s| {
                let repo = s.repos.iter_mut().find(|r| r.id == id)?;
                if repo.github != info.github || repo.default_branch != info.default_branch {
                    repo.github = info.github.clone();
                    repo.default_branch = info.default_branch.clone();
                    return Some(repo.clone());
                }
                None
            }),
            Err(_) => None,
        };
        if let Some(repo) = changed {
            self.db(self.store.update_repo(&repo));
        }
        self.mutate(|s| {
            s.repo_info.insert(
                id,
                match result {
                    Ok(info) => Loadable::Ready(info),
                    Err(e) => Loadable::Failed(e),
                },
            );
        });
    }

    pub(crate) fn remove_repo(&mut self, id: Id) {
        let busy = self
            .state
            .read()
            .tasks
            .iter()
            .any(|t| t.repo_id == Some(id) && (t.status.is_active() || self.preparing.contains(&t.id)));
        if busy {
            self.log(
                ActivityKind::System,
                Level::Warning,
                "Stop this repository's running tasks before removing it",
                Refs::default(),
            );
            return;
        }
        let Some(name) = self.state.read().repo(Some(id)).map(|r| r.name.clone()) else {
            return;
        };
        if self.db(self.store.delete_repo(id)).is_some() {
            self.mutate(|s| {
                s.repos.retain(|r| r.id != id);
                s.repo_info.remove(&id);
                s.github.remove(&id);
                s.rules.retain(|r| r.repo_id != Some(id));
                for t in s.tasks.iter_mut().filter(|t| t.repo_id == Some(id)) {
                    t.repo_id = None;
                }
            });
            self.log(
                ActivityKind::Manual,
                Level::Info,
                format!("Removed repository {name} (files on disk untouched)"),
                Refs::default(),
            );
        }
    }

    pub(crate) fn set_repo_project(&mut self, repo_id: Id, project_id: Option<Id>) {
        let updated = self.mutate(|s| {
            let r = s.repos.iter_mut().find(|r| r.id == repo_id)?;
            r.project_id = project_id;
            Some(r.clone())
        });
        if let Some(r) = updated {
            self.db(self.store.update_repo(&r));
        }
    }

    pub(crate) fn add_project(&mut self, name: String) {
        let name = name.trim().to_string();
        if name.is_empty()
            || self
                .state
                .read()
                .projects
                .iter()
                .any(|p| p.name.eq_ignore_ascii_case(&name))
        {
            return;
        }
        if let Some(p) = self.db(self.store.insert_project(&name)) {
            self.mutate(|s| {
                s.projects.push(p);
                s.projects.sort_by_key(|p| p.name.to_lowercase());
            });
        }
    }

    pub(crate) fn delete_project(&mut self, id: Id) {
        if self.db(self.store.delete_project(id)).is_some() {
            self.mutate(|s| {
                s.projects.retain(|p| p.id != id);
                for r in s.repos.iter_mut().filter(|r| r.project_id == Some(id)) {
                    r.project_id = None;
                }
            });
        }
    }

    pub(crate) fn remove_worktree(&mut self, repo_id: Id, path: String, force: bool) {
        let in_use = {
            let s = self.state.read();
            s.live_sessions().any(|x| same_path(&x.cwd, &path))
                || s.tasks.iter().any(|t| {
                    (t.status.is_active() || self.preparing.contains(&t.id))
                        && t.worktree.as_deref().is_some_and(|w| same_path(w, &path))
                })
        };
        if in_use {
            self.log(
                ActivityKind::Git,
                Level::Warning,
                "That worktree is in use by a running session",
                Refs::default(),
            );
            return;
        }
        let Some(repo_path) = self.state.read().repo(Some(repo_id)).map(|r| r.path.clone()) else {
            return;
        };
        if same_path(&repo_path, &path) {
            return; // never remove the main checkout
        }
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let mut log = cp_git::GitLog::new();
            let result = cp_git::remove_worktree(Path::new(&repo_path), Path::new(&path), force, &mut log)
                .and_then(|_| cp_git::prune_worktrees(Path::new(&repo_path), &mut log))
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(Msg::GitDone {
                repo_id,
                what: format!("Remove worktree {path}"),
                log,
                result,
            });
        });
    }

    pub(crate) fn on_git_done(&mut self, repo_id: Id, what: String, log: cp_git::GitLog, result: Result<(), String>) {
        self.audit(Some(repo_id), "app", &log);
        let refs = Refs {
            repo: Some(repo_id),
            ..Default::default()
        };
        match result {
            Ok(()) => {
                // Forget worktree paths that no longer exist so a retry creates a fresh one.
                let gone: Vec<Id> = self
                    .state
                    .read()
                    .tasks
                    .iter()
                    .filter(|t| t.worktree.as_deref().is_some_and(|w| !Path::new(w).exists()))
                    .map(|t| t.id)
                    .collect();
                for id in gone {
                    self.update_task(id, |t| t.worktree = None);
                }
                self.log(ActivityKind::Git, Level::Success, what, refs);
            }
            Err(e) => self.log(ActivityKind::Git, Level::Error, format!("{what} failed: {e}"), refs),
        }
        self.inspect_repo(repo_id);
    }

    // ----- rules ------------------------------------------------------------------------

    pub(crate) fn save_rule(&mut self, id: Id, name: String, enabled: bool, body: String, note: String) {
        let name = if name.trim().is_empty() {
            "Untitled rule".to_string()
        } else {
            name.trim().to_string()
        };
        if self.db(self.store.update_rule_meta(id, &name, enabled)).is_none() {
            return;
        }
        let note = if note.trim().is_empty() {
            "Edited".to_string()
        } else {
            note
        };
        let Some(rule) = self.db(self.store.save_rule_body(id, &body, &note)) else {
            return;
        };
        let versions = self
            .state
            .read()
            .rule_versions
            .contains_key(&id)
            .then(|| self.store.rule_versions(id).ok())
            .flatten();
        self.mutate(|s| {
            if let Some(r) = s.rules.iter_mut().find(|r| r.id == id) {
                *r = rule;
            }
            if let Some(v) = versions {
                s.rule_versions.insert(id, v);
            }
        });
    }

    fn upsert_imported_rule(
        &mut self,
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<String>,
        name: String,
        body: String,
        enabled: bool,
    ) -> bool {
        let existing = self
            .state
            .read()
            .rules
            .iter()
            .find(|r| r.scope == scope && r.repo_id == repo_id && r.workflow == workflow && r.name == name)
            .map(|r| (r.id, r.enabled));
        match existing {
            Some((id, was_enabled)) => {
                self.save_rule(id, name, was_enabled, body, "Re-imported".into());
                true
            }
            None => match self.db(self
                .store
                .insert_rule(scope, repo_id, workflow.as_deref(), &name, &body, "Imported"))
            {
                Some(mut rule) => {
                    if !enabled {
                        self.db(self.store.update_rule_meta(rule.id, &rule.name, false));
                        rule.enabled = false;
                    }
                    self.mutate(|s| s.rules.push(rule));
                    true
                }
                None => false,
            },
        }
    }

    pub(crate) fn import_repo_rules(&mut self, repo_id: Id) {
        let Some(repo) = self.state.read().repo(Some(repo_id)).cloned() else {
            return;
        };
        let mut imported = Vec::new();
        for file in RULE_FILES {
            let path = Path::new(&repo.path).join(file);
            let Ok(body) = std::fs::read_to_string(&path) else {
                continue;
            };
            if body.trim().is_empty() {
                continue;
            }
            // Claude Code already loads CLAUDE.md from the worktree, so that copy starts disabled
            // to avoid sending it twice; it is still versioned and visible here.
            let enabled = *file != "CLAUDE.md";
            if self.upsert_imported_rule(
                RuleScope::Repo,
                Some(repo_id),
                None,
                format!("Imported: {file}"),
                body,
                enabled,
            ) {
                imported.push(*file);
            }
        }
        let refs = Refs {
            repo: Some(repo_id),
            ..Default::default()
        };
        if imported.is_empty() {
            self.log(
                ActivityKind::System,
                Level::Warning,
                format!("No CLAUDE.md, AGENTS.md or similar files found in {}", repo.name),
                refs,
            );
        } else {
            self.log(
                ActivityKind::System,
                Level::Success,
                format!("Imported {} into {} rules", imported.join(", "), repo.name),
                refs,
            );
        }
    }

    pub(crate) fn import_rule_file(
        &mut self,
        path: &Path,
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<String>,
    ) {
        match std::fs::read_to_string(path) {
            Ok(body) => {
                let file = path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                if self.upsert_imported_rule(scope, repo_id, workflow, format!("Imported: {file}"), body, true) {
                    self.log(
                        ActivityKind::System,
                        Level::Success,
                        format!("Imported rule from {file}"),
                        Refs::default(),
                    );
                }
            }
            Err(e) => self.log(
                ActivityKind::Error,
                Level::Error,
                format!("Could not read {}: {e}", path.display()),
                Refs::default(),
            ),
        }
    }

    pub(crate) fn add_workflow(&mut self, key: String, name: String, description: String) {
        let name = name.trim().to_string();
        if name.is_empty() {
            return;
        }
        let key = if key.trim().is_empty() {
            slugify(&name, 40)
        } else {
            slugify(&key, 40)
        };
        if self.state.read().workflows.iter().any(|w| w.key == key) {
            self.log(
                ActivityKind::System,
                Level::Warning,
                format!("A workflow with key `{key}` already exists"),
                Refs::default(),
            );
            return;
        }
        let wf = Workflow {
            key: key.clone(),
            name: name.clone(),
            description,
        };
        if self.db(self.store.upsert_workflow(&wf)).is_none() {
            return;
        }
        let rule = self.db(self.store.insert_rule(
            RuleScope::Workflow,
            None,
            Some(&key),
            &format!("{name} directives"),
            "",
            "Created",
        ));
        self.mutate(|s| {
            s.workflows.push(wf);
            if let Some(r) = rule {
                s.rules.push(r);
            }
        });
    }
}
