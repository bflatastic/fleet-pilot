use cp_core::now_ms;
use rusqlite::{Connection, params};

const V1: &str = r#"
CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
CREATE TABLE repos (
    id INTEGER PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    github TEXT,
    default_branch TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    repo_id INTEGER REFERENCES repos(id) ON DELETE SET NULL,
    workflow TEXT,
    source TEXT NOT NULL,
    source_number INTEGER,
    source_url TEXT,
    priority INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    assigned_session TEXT,
    session_id TEXT,
    branch TEXT,
    worktree TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    result TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
);
CREATE TABLE task_deps (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    depends_on INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, depends_on)
);
CREATE TABLE task_events (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL
);
CREATE INDEX task_events_task ON task_events(task_id);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    task_id INTEGER,
    repo_id INTEGER,
    title TEXT NOT NULL,
    cwd TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_activity INTEGER NOT NULL,
    cost_usd REAL NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 0,
    instructions TEXT NOT NULL DEFAULT '',
    rules_used TEXT NOT NULL DEFAULT '[]',
    pid INTEGER,
    error TEXT
);
CREATE TABLE transcript (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    tool TEXT,
    text TEXT NOT NULL,
    is_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX transcript_session ON transcript(session_id, id);
CREATE TABLE segments (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    task_id INTEGER,
    label TEXT NOT NULL,
    state TEXT NOT NULL,
    start INTEGER NOT NULL,
    end INTEGER
);
CREATE INDEX segments_time ON segments(start);
CREATE TABLE questions (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    task_id INTEGER,
    repo_id INTEGER,
    kind TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    request_id TEXT NOT NULL,
    input TEXT NOT NULL,
    context TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    answer TEXT,
    resolved_at INTEGER
);
CREATE TABLE workflows (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    position INTEGER NOT NULL
);
CREATE TABLE rules (
    id INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    repo_id INTEGER REFERENCES repos(id) ON DELETE CASCADE,
    workflow TEXT,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL,
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE rule_versions (
    rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (rule_id, version)
);
CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    session_id TEXT,
    task_id INTEGER,
    repo_id INTEGER
);
CREATE TABLE git_audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    repo_id INTEGER,
    actor TEXT NOT NULL,
    command TEXT NOT NULL,
    cwd TEXT NOT NULL,
    exit_code INTEGER,
    output TEXT NOT NULL
);
CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

/// Workflow slots. Only names are seeded: the directives themselves are the developer's to write.
const WORKFLOWS: &[(&str, &str, &str)] = &[
    ("issue-triage", "Issue triage", "Assess, label and plan GitHub issues."),
    ("bug-fix", "Bug fix", "Reproduce and fix a reported defect."),
    ("feature", "Feature implementation", "Implement new functionality."),
    (
        "pr-review",
        "PR review",
        "Review a pull request and summarise findings.",
    ),
    (
        "security-review",
        "Defensive security review",
        "Review code for vulnerabilities and hardening gaps.",
    ),
    ("testing", "Testing", "Add or repair automated tests."),
    ("documentation", "Documentation", "Write or update documentation."),
    (
        "maintenance",
        "Code maintenance",
        "Refactors, dependency updates and cleanup.",
    ),
];

const GIT_SAFETY: &str = "\
- Never commit directly to `main` (or `master`). You are working in an isolated git worktree on branch `{{branch}}`; commit there.
- Never merge pull requests. Merging is the developer's decision and happens in Craft Pilot.
- Preserve existing uncommitted work. Do not reset, clean, stash-drop or force-checkout over changes you did not make.
- Ask before destructive git operations (force push, branch deletion, history rewrites, `git reset --hard`, `git clean`).
- Do not push to remote branches you did not create for this task.";

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version < 1 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(V1)?;
        let now = now_ms();
        for (i, (key, name, desc)) in WORKFLOWS.iter().enumerate() {
            tx.execute(
                "INSERT INTO workflows(key, name, description, position) VALUES (?1, ?2, ?3, ?4)",
                params![key, name, desc, i as i64],
            )?;
        }
        let mut position = 10;
        let mut add_rule = |scope: &str, workflow: Option<&str>, name: &str, body: &str| -> rusqlite::Result<()> {
            tx.execute(
                "INSERT INTO rules(scope, workflow, name, enabled, position, version, body, updated_at) VALUES (?1, ?2, ?3, 1, ?4, 1, ?5, ?6)",
                params![scope, workflow, name, position, body, now],
            )?;
            tx.execute(
                "INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?1, 1, ?2, 'Default', ?3)",
                params![tx.last_insert_rowid(), body, now],
            )?;
            position += 10;
            Ok(())
        };
        add_rule("global", None, "Git safety", GIT_SAFETY)?;
        for (key, name, _) in WORKFLOWS {
            add_rule("workflow", Some(key), &format!("{name} directives"), "")?;
        }
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
    }
    Ok(())
}
