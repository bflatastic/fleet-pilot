//! Git and worktree operations through the `git` CLI.
//!
//! Mutating operations take a `log` that receives every command run, so callers can keep an
//! auditable record. Nothing here force-removes, resets or checks out over existing work.

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, bail};

/// One executed git command, for the audit log.
#[derive(Debug, Clone)]
pub struct GitRun {
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl GitRun {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }
    pub fn command_line(&self) -> String {
        format!("git {}", self.args.join(" "))
    }
    /// Combined output, trimmed, for logs.
    pub fn output(&self) -> String {
        let mut out = self.stdout.trim().to_string();
        if !self.stderr.trim().is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(self.stderr.trim());
        }
        out
    }
}

pub type GitLog = Vec<GitRun>;

/// Runs `git <args>` in `cwd`. Errors only if git cannot be started.
pub fn run(cwd: &Path, args: &[&str]) -> Result<GitRun> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0");
    cp_core::sys::hide_window(&mut cmd);
    let out = cmd.output().context("running git (is Git installed and on PATH?)")?;
    Ok(GitRun {
        args: args.iter().map(|s| s.to_string()).collect(),
        cwd: cwd.to_path_buf(),
        code: out.status.code(),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// Runs a read-only git command and returns trimmed stdout, or an error with git's message.
fn read(cwd: &Path, args: &[&str]) -> Result<String> {
    let r = run(cwd, args)?;
    if r.ok() {
        Ok(r.stdout.trim().to_string())
    } else {
        bail!("{} failed: {}", r.command_line(), r.output())
    }
}

/// Runs a mutating git command, records it in `log`, errors on failure.
fn exec(cwd: &Path, args: &[&str], log: &mut GitLog) -> Result<GitRun> {
    let r = run(cwd, args)?;
    log.push(r.clone());
    if r.ok() {
        Ok(r)
    } else {
        bail!("{} failed: {}", r.command_line(), r.output())
    }
}

pub fn version() -> Result<String> {
    read(Path::new("."), &["--version"])
}

#[derive(Debug, Clone, PartialEq)]
pub struct Worktree {
    pub path: String,
    pub head: String,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub prunable: bool,
}

#[derive(Debug, Clone, Default)]
pub struct RepoInfo {
    pub root: String,
    pub remote_url: Option<String>,
    pub github: Option<String>,
    pub default_branch: String,
    pub current_branch: Option<String>,
    pub branches: Vec<String>,
    pub worktrees: Vec<Worktree>,
    pub dirty_files: usize,
}

/// Reads everything the Repositories page shows. Read-only.
pub fn inspect(path: &Path) -> Result<RepoInfo> {
    let root = read(path, &["rev-parse", "--show-toplevel"]).context("not a git repository")?;
    let root_path = PathBuf::from(&root);
    let remote_url = read(&root_path, &["remote", "get-url", "origin"]).ok();
    let github = remote_url.as_deref().and_then(parse_github_slug);
    let branches: Vec<String> = read(&root_path, &["branch", "--format=%(refname:short)"])?
        .lines()
        .map(str::to_string)
        .collect();
    let current_branch = read(&root_path, &["branch", "--show-current"])
        .ok()
        .filter(|b| !b.is_empty());
    let default_branch = default_branch(&root_path, &branches, current_branch.as_deref());
    let worktrees = parse_worktrees(&read(&root_path, &["worktree", "list", "--porcelain"])?);
    let dirty_files = status(&root_path)?.len();
    Ok(RepoInfo {
        root,
        remote_url,
        github,
        default_branch,
        current_branch,
        branches,
        worktrees,
        dirty_files,
    })
}

fn default_branch(root: &Path, branches: &[String], current: Option<&str>) -> String {
    if let Ok(head) = read(root, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        && let Some(b) = head.strip_prefix("origin/")
    {
        return b.to_string();
    }
    ["main", "master", "develop"]
        .into_iter()
        .find(|b| branches.iter().any(|x| x == b))
        .map(str::to_string)
        .or_else(|| current.map(str::to_string))
        .unwrap_or_else(|| "main".into())
}

/// `git status --porcelain` entries (uncommitted changes, including untracked files).
pub fn status(path: &Path) -> Result<Vec<String>> {
    Ok(read(path, &["status", "--porcelain"])?
        .lines()
        .map(str::to_string)
        .collect())
}

/// `owner/name` from an HTTPS or SSH GitHub remote URL.
pub fn parse_github_slug(url: &str) -> Option<String> {
    let url = url.trim();
    let rest = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("http://github.com/"))
        .or_else(|| url.strip_prefix("git@github.com:"))
        .or_else(|| url.strip_prefix("ssh://git@github.com/"))?;
    let rest = rest.trim_end_matches('/').trim_end_matches(".git");
    let mut parts = rest.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    (!owner.is_empty() && !name.is_empty() && parts.next().is_none()).then(|| format!("{owner}/{name}"))
}

pub fn parse_worktrees(porcelain: &str) -> Vec<Worktree> {
    porcelain
        .split("\n\n")
        .filter_map(|block| {
            let mut wt = Worktree {
                path: String::new(),
                head: String::new(),
                branch: None,
                detached: false,
                locked: false,
                prunable: false,
            };
            for line in block.lines() {
                let (key, value) = line.split_once(' ').unwrap_or((line, ""));
                match key {
                    "worktree" => wt.path = value.to_string(),
                    "HEAD" => wt.head = value.to_string(),
                    "branch" => wt.branch = Some(value.trim_start_matches("refs/heads/").to_string()),
                    "detached" => wt.detached = true,
                    "locked" => wt.locked = true,
                    "prunable" => wt.prunable = true,
                    _ => {}
                }
            }
            (!wt.path.is_empty()).then_some(wt)
        })
        .collect()
}

/// Branches agents must never work on directly.
pub fn is_protected(branch: &str, default_branch: &str) -> bool {
    let b = branch.trim().trim_start_matches("refs/heads/");
    b == default_branch || matches!(b, "main" | "master")
}

/// Ref for a fetched pull request head.
pub fn pr_ref(number: i64) -> String {
    format!("refs/craft-pilot/pr-{number}")
}

/// Brings the base for a new task branch up to date and returns the ref to branch from.
/// Network failures fall back to the local branch (and are still logged).
pub fn prepare_base(repo: &Path, default_branch: &str, pr: Option<i64>, log: &mut GitLog) -> Result<String> {
    if let Some(n) = pr {
        let refspec = format!("+pull/{n}/head:{}", pr_ref(n));
        exec(repo, &["fetch", "origin", &refspec], log).context("fetching the pull request head")?;
        return Ok(pr_ref(n));
    }
    let remote_ref = format!("origin/{default_branch}");
    let fetched = exec(repo, &["fetch", "origin", default_branch], log).is_ok();
    let has_remote = run(repo, &["rev-parse", "--verify", "--quiet", &remote_ref])?.ok();
    Ok(if fetched || has_remote {
        remote_ref
    } else {
        default_branch.to_string()
    })
}

/// Creates an isolated worktree at `path` on a new branch from `base`. If the branch already
/// exists (e.g. a retried task) it is checked out as-is, keeping its commits.
pub fn create_worktree(
    repo: &Path,
    path: &Path,
    branch: &str,
    base: &str,
    default_branch: &str,
    log: &mut GitLog,
) -> Result<()> {
    if is_protected(branch, default_branch) {
        bail!("refusing to create a worktree on protected branch `{branch}`");
    }
    if path.exists() {
        bail!("worktree path {} already exists", path.display());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("creating {}", parent.display()))?;
    }
    let path_str = path.to_string_lossy();
    let branch_exists = run(
        repo,
        &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")],
    )?
    .ok();
    if branch_exists {
        exec(repo, &["worktree", "add", &path_str, branch], log)?;
    } else {
        exec(repo, &["worktree", "add", "-b", branch, &path_str, base], log)?;
    }
    Ok(())
}

/// Removes a worktree. Without `force`, git refuses when it has uncommitted changes, which is
/// exactly the protection we want; callers must get explicit approval before passing `force`.
/// The branch is kept so no commits are lost.
pub fn remove_worktree(repo: &Path, path: &Path, force: bool, log: &mut GitLog) -> Result<()> {
    let path_str = path.to_string_lossy();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&path_str);
    exec(repo, &args, log)?;
    Ok(())
}

pub fn prune_worktrees(repo: &Path, log: &mut GitLog) -> Result<()> {
    exec(repo, &["worktree", "prune"], log).map(drop)
}

/// True when a shell command an agent ran is a git or gh invocation worth auditing.
pub fn is_git_command(command: &str) -> bool {
    command
        .split(['&', ';', '|', '\n'])
        .map(str::trim)
        .any(|part| part.starts_with("git ") || part.starts_with("gh ") || part == "git")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_parsing() {
        assert_eq!(
            parse_github_slug("https://github.com/owner/repo.git").as_deref(),
            Some("owner/repo")
        );
        assert_eq!(parse_github_slug("git@github.com:a/b.git").as_deref(), Some("a/b"));
        assert_eq!(parse_github_slug("ssh://git@github.com/a/b").as_deref(), Some("a/b"));
        assert_eq!(parse_github_slug("https://gitlab.com/a/b.git"), None);
        assert_eq!(parse_github_slug("https://github.com/a"), None);
    }

    #[test]
    fn worktree_porcelain() {
        let p =
            "worktree C:/r\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/w/1\nHEAD def\ndetached\nlocked reason\n\n";
        let w = parse_worktrees(p);
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].branch.as_deref(), Some("main"));
        assert!(w[1].detached && w[1].locked && w[1].branch.is_none());
    }

    #[test]
    fn protection_and_commands() {
        assert!(is_protected("main", "develop"));
        assert!(is_protected("develop", "develop"));
        assert!(!is_protected("cp/1-fix", "main"));
        assert!(is_git_command("cd x && git push origin cp/1"));
        assert!(is_git_command("gh pr create --fill"));
        assert!(!is_git_command("cargo test"));
        assert!(!is_git_command("echo gitlab"));
    }

    fn init_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test"],
            vec!["config", "commit.gpgsign", "false"],
        ] {
            assert!(run(p, &args).unwrap().ok());
        }
        std::fs::write(p.join("a.txt"), "hello").unwrap();
        assert!(run(p, &["add", "."]).unwrap().ok());
        assert!(run(p, &["commit", "-q", "-m", "init"]).unwrap().ok());
        dir
    }

    #[test]
    fn worktree_lifecycle_preserves_dirty_work() {
        let repo = init_repo();
        let wt_parent = tempfile::tempdir().unwrap();
        let wt = wt_parent.path().join("task-1");
        let mut log = GitLog::new();

        assert!(create_worktree(repo.path(), &wt, "main", "main", "main", &mut log).is_err());
        create_worktree(repo.path(), &wt, "cp/1-fix", "main", "main", &mut log).unwrap();
        assert!(wt.join("a.txt").exists());

        let info = inspect(repo.path()).unwrap();
        assert_eq!(info.default_branch, "main");
        assert_eq!(info.worktrees.len(), 2);
        assert!(info.branches.contains(&"cp/1-fix".to_string()));

        // Uncommitted work in the worktree blocks a non-forced removal.
        std::fs::write(wt.join("b.txt"), "wip").unwrap();
        assert_eq!(status(&wt).unwrap().len(), 1);
        assert!(remove_worktree(repo.path(), &wt, false, &mut log).is_err());
        assert!(wt.join("b.txt").exists());
        remove_worktree(repo.path(), &wt, true, &mut log).unwrap();
        assert!(!wt.exists());

        // Re-creating reuses the existing branch instead of failing.
        create_worktree(repo.path(), &wt, "cp/1-fix", "main", "main", &mut log).unwrap();
        assert!(log.iter().all(|r| r.args[0] == "worktree"));
        assert!(log.iter().any(|r| !r.ok()), "failed attempts are logged too");
    }
}
