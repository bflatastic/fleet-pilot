//! SQLite persistence. One connection behind a mutex: writes are tiny and local, WAL keeps reads fast.

use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use cp_core::*;
use rusqlite::{Connection, OptionalExtension, Row, params};

mod schema;

pub struct Store {
    conn: Mutex<Connection>,
}

const TASK_COLS: &str = "id, title, description, repo_id, workflow, source, source_number, source_url, priority, position, status, assigned_session, session_id, branch, worktree, attempts, error, result, created_at, updated_at, started_at, finished_at";
const SESSION_COLS: &str = "id, task_id, repo_id, title, cwd, model, status, started_at, ended_at, last_activity, cost_usd, input_tokens, output_tokens, turns, instructions, rules_used, pid, error";
const QUESTION_COLS: &str = "id, session_id, task_id, repo_id, kind, tool_name, request_id, input, context, created_at, status, answer, resolved_at";
const RULE_COLS: &str = "id, scope, repo_id, workflow, name, enabled, position, version, body, updated_at";

fn task_row(r: &Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get(0)?,
        title: r.get(1)?,
        description: r.get(2)?,
        repo_id: r.get(3)?,
        workflow: r.get(4)?,
        source: TaskSource::parse(&r.get::<_, String>(5)?).unwrap_or(TaskSource::Manual),
        source_number: r.get(6)?,
        source_url: r.get(7)?,
        priority: r.get(8)?,
        position: r.get(9)?,
        status: TaskStatus::parse(&r.get::<_, String>(10)?).unwrap_or(TaskStatus::Draft),
        assigned_session: r.get(11)?,
        session_id: r.get(12)?,
        branch: r.get(13)?,
        worktree: r.get(14)?,
        attempts: r.get(15)?,
        error: r.get(16)?,
        result: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
        started_at: r.get(20)?,
        finished_at: r.get(21)?,
    })
}

fn session_row(r: &Row) -> rusqlite::Result<Session> {
    let rules: String = r.get(15)?;
    Ok(Session {
        id: r.get(0)?,
        task_id: r.get(1)?,
        repo_id: r.get(2)?,
        title: r.get(3)?,
        cwd: r.get(4)?,
        model: r.get(5)?,
        status: SessionStatus::parse(&r.get::<_, String>(6)?).unwrap_or(SessionStatus::Failed),
        started_at: r.get(7)?,
        ended_at: r.get(8)?,
        last_activity: r.get(9)?,
        cost_usd: r.get(10)?,
        input_tokens: r.get(11)?,
        output_tokens: r.get(12)?,
        turns: r.get(13)?,
        instructions: r.get(14)?,
        rules_used: serde_json::from_str(&rules).unwrap_or_default(),
        pid: r.get(16)?,
        error: r.get(17)?,
    })
}

fn question_row(r: &Row) -> rusqlite::Result<Question> {
    let input: String = r.get(7)?;
    Ok(Question {
        id: r.get(0)?,
        session_id: r.get(1)?,
        task_id: r.get(2)?,
        repo_id: r.get(3)?,
        kind: QuestionKind::parse(&r.get::<_, String>(4)?).unwrap_or(QuestionKind::Permission),
        tool_name: r.get(5)?,
        request_id: r.get(6)?,
        input: serde_json::from_str(&input).unwrap_or(serde_json::Value::Null),
        context: r.get(8)?,
        created_at: r.get(9)?,
        status: QuestionStatus::parse(&r.get::<_, String>(10)?).unwrap_or(QuestionStatus::Expired),
        answer: r.get(11)?,
        resolved_at: r.get(12)?,
    })
}

fn rule_row(r: &Row) -> rusqlite::Result<Rule> {
    Ok(Rule {
        id: r.get(0)?,
        scope: RuleScope::parse(&r.get::<_, String>(1)?).unwrap_or(RuleScope::Global),
        repo_id: r.get(2)?,
        workflow: r.get(3)?,
        name: r.get(4)?,
        enabled: r.get(5)?,
        position: r.get(6)?,
        version: r.get(7)?,
        body: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn repo_row(r: &Row) -> rusqlite::Result<Repo> {
    Ok(Repo {
        id: r.get(0)?,
        project_id: r.get(1)?,
        name: r.get(2)?,
        path: r.get(3)?,
        github: r.get(4)?,
        default_branch: r.get(5)?,
        created_at: r.get(6)?,
    })
}

fn activity_row(r: &Row) -> rusqlite::Result<Activity> {
    Ok(Activity {
        id: r.get(0)?,
        at: r.get(1)?,
        kind: ActivityKind::parse(&r.get::<_, String>(2)?).unwrap_or(ActivityKind::System),
        level: Level::parse(&r.get::<_, String>(3)?).unwrap_or(Level::Info),
        message: r.get(4)?,
        session_id: r.get(5)?,
        task_id: r.get(6)?,
        repo_id: r.get(7)?,
    })
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("opening database {}", path.display()))?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        schema::migrate(&conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        // A poisoned lock only means another thread panicked mid-call; SQLite itself stays consistent.
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        Ok(f(&conn)?)
    }

    fn query<T>(&self, sql: &str, p: impl rusqlite::Params, map: fn(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
        self.with(|c| c.prepare(sql)?.query_map(p, map)?.collect())
    }

    // ----- projects & repos -------------------------------------------------------------

    pub fn projects(&self) -> Result<Vec<Project>> {
        self.query(
            "SELECT id, name, created_at FROM projects ORDER BY name COLLATE NOCASE",
            [],
            |r| {
                Ok(Project {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    created_at: r.get(2)?,
                })
            },
        )
    }

    pub fn insert_project(&self, name: &str) -> Result<Project> {
        let now = now_ms();
        let id = self.with(|c| {
            c.execute(
                "INSERT INTO projects(name, created_at) VALUES (?1, ?2)",
                params![name, now],
            )?;
            Ok(c.last_insert_rowid())
        })?;
        Ok(Project {
            id,
            name: name.into(),
            created_at: now,
        })
    }

    pub fn delete_project(&self, id: Id) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM projects WHERE id = ?1", [id]).map(drop))
    }

    pub fn repos(&self) -> Result<Vec<Repo>> {
        self.query(
            "SELECT id, project_id, name, path, github, default_branch, created_at FROM repos ORDER BY name COLLATE NOCASE",
            [],
            repo_row,
        )
    }

    pub fn insert_repo(&self, repo: &Repo) -> Result<Repo> {
        let id = self.with(|c| {
            c.execute(
                "INSERT INTO repos(project_id, name, path, github, default_branch, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![repo.project_id, repo.name, repo.path, repo.github, repo.default_branch, repo.created_at],
            )?;
            Ok(c.last_insert_rowid())
        })?;
        Ok(Repo { id, ..repo.clone() })
    }

    pub fn update_repo(&self, repo: &Repo) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE repos SET project_id = ?2, name = ?3, github = ?4, default_branch = ?5 WHERE id = ?1",
                params![repo.id, repo.project_id, repo.name, repo.github, repo.default_branch],
            )
            .map(drop)
        })
    }

    pub fn delete_repo(&self, id: Id) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM repos WHERE id = ?1", [id]).map(drop))
    }

    // ----- tasks ------------------------------------------------------------------------

    pub fn tasks(&self) -> Result<Vec<Task>> {
        self.query(&format!("SELECT {TASK_COLS} FROM tasks ORDER BY id"), [], task_row)
    }

    /// Inserts the task at the end of the queue and returns it with its id/position set.
    pub fn insert_task(&self, task: &Task) -> Result<Task> {
        self.with(|c| {
            let position: i64 = c.query_row("SELECT COALESCE(MAX(position), 0) + 10 FROM tasks", [], |r| r.get(0))?;
            let mut t = task.clone();
            t.position = position;
            c.execute(
                &format!("INSERT INTO tasks({TASK_COLS}) VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)"),
                params![
                    t.title, t.description, t.repo_id, t.workflow, t.source.as_str(), t.source_number, t.source_url,
                    t.priority, t.position, t.status.as_str(), t.assigned_session, t.session_id, t.branch, t.worktree,
                    t.attempts, t.error, t.result, t.created_at, t.updated_at, t.started_at, t.finished_at
                ],
            )?;
            t.id = c.last_insert_rowid();
            Ok(t)
        })
    }

    pub fn update_task(&self, t: &Task) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE tasks SET title = ?2, description = ?3, repo_id = ?4, workflow = ?5, source = ?6, source_number = ?7,
                 source_url = ?8, priority = ?9, position = ?10, status = ?11, assigned_session = ?12, session_id = ?13,
                 branch = ?14, worktree = ?15, attempts = ?16, error = ?17, result = ?18, updated_at = ?19,
                 started_at = ?20, finished_at = ?21 WHERE id = ?1",
                params![
                    t.id, t.title, t.description, t.repo_id, t.workflow, t.source.as_str(), t.source_number, t.source_url,
                    t.priority, t.position, t.status.as_str(), t.assigned_session, t.session_id, t.branch, t.worktree,
                    t.attempts, t.error, t.result, t.updated_at, t.started_at, t.finished_at
                ],
            )
            .map(drop)
        })
    }

    pub fn delete_task(&self, id: Id) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM tasks WHERE id = ?1", [id]).map(drop))
    }

    pub fn add_task_event(&self, task_id: Id, status: TaskStatus, note: &str) -> Result<TaskEvent> {
        let at = now_ms();
        let id = self.with(|c| {
            c.execute(
                "INSERT INTO task_events(task_id, at, status, note) VALUES (?1, ?2, ?3, ?4)",
                params![task_id, at, status.as_str(), note],
            )?;
            Ok(c.last_insert_rowid())
        })?;
        Ok(TaskEvent {
            id,
            task_id,
            at,
            status,
            note: note.into(),
        })
    }

    pub fn task_events(&self, task_id: Id) -> Result<Vec<TaskEvent>> {
        self.with(|c| {
            c.prepare("SELECT id, task_id, at, status, note FROM task_events WHERE task_id = ?1 ORDER BY at, id")?
                .query_map([task_id], |r| {
                    Ok(TaskEvent {
                        id: r.get(0)?,
                        task_id: r.get(1)?,
                        at: r.get(2)?,
                        status: TaskStatus::parse(&r.get::<_, String>(3)?).unwrap_or(TaskStatus::Draft),
                        note: r.get(4)?,
                    })
                })?
                .collect()
        })
    }

    pub fn deps(&self) -> Result<Vec<(Id, Id)>> {
        self.query("SELECT task_id, depends_on FROM task_deps", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
    }

    pub fn add_dep(&self, task: Id, depends_on: Id) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT OR IGNORE INTO task_deps(task_id, depends_on) VALUES (?1, ?2)",
                [task, depends_on],
            )
            .map(drop)
        })
    }

    pub fn remove_dep(&self, task: Id, depends_on: Id) -> Result<()> {
        self.with(|c| {
            c.execute(
                "DELETE FROM task_deps WHERE task_id = ?1 AND depends_on = ?2",
                [task, depends_on],
            )
            .map(drop)
        })
    }

    // ----- sessions, transcript, timeline -----------------------------------------------

    pub fn sessions(&self, limit: usize) -> Result<Vec<Session>> {
        self.query(
            &format!("SELECT {SESSION_COLS} FROM sessions ORDER BY started_at DESC LIMIT ?1"),
            [limit as i64],
            session_row,
        )
    }

    pub fn upsert_session(&self, s: &Session) -> Result<()> {
        let rules = serde_json::to_string(&s.rules_used).unwrap_or_else(|_| "[]".into());
        self.with(|c| {
            c.execute(
                &format!(
                    "INSERT INTO sessions({SESSION_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
                     ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, repo_id = excluded.repo_id, title = excluded.title,
                     cwd = excluded.cwd, model = excluded.model, status = excluded.status, ended_at = excluded.ended_at,
                     last_activity = excluded.last_activity, cost_usd = excluded.cost_usd, input_tokens = excluded.input_tokens,
                     output_tokens = excluded.output_tokens, turns = excluded.turns, instructions = excluded.instructions,
                     rules_used = excluded.rules_used, pid = excluded.pid, error = excluded.error"
                ),
                params![
                    s.id, s.task_id, s.repo_id, s.title, s.cwd, s.model, s.status.as_str(), s.started_at, s.ended_at,
                    s.last_activity, s.cost_usd, s.input_tokens, s.output_tokens, s.turns, s.instructions, rules, s.pid, s.error
                ],
            )
            .map(drop)
        })
    }

    pub fn transcript(&self, session_id: &str, limit: usize) -> Result<Vec<TranscriptEntry>> {
        self.with(|c| {
            let mut rows: Vec<TranscriptEntry> = c
                .prepare("SELECT id, session_id, at, kind, tool, text, is_error FROM transcript WHERE session_id = ?1 ORDER BY id DESC LIMIT ?2")?
                .query_map(params![session_id, limit as i64], |r| {
                    Ok(TranscriptEntry {
                        id: r.get(0)?,
                        session_id: r.get(1)?,
                        at: r.get(2)?,
                        kind: EntryKind::parse(&r.get::<_, String>(3)?).unwrap_or(EntryKind::System),
                        tool: r.get(4)?,
                        text: r.get(5)?,
                        is_error: r.get(6)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            rows.reverse();
            Ok(rows)
        })
    }

    pub fn add_transcript(&self, e: &TranscriptEntry) -> Result<Id> {
        self.with(|c| {
            c.execute(
                "INSERT INTO transcript(session_id, at, kind, tool, text, is_error) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![e.session_id, e.at, e.kind.as_str(), e.tool, e.text, e.is_error],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn segments_since(&self, since: Millis) -> Result<Vec<Segment>> {
        self.query(
            "SELECT id, session_id, task_id, label, state, start, end FROM segments WHERE COALESCE(end, start) >= ?1 OR end IS NULL ORDER BY start",
            [since],
            |r| {
                Ok(Segment {
                    id: r.get(0)?,
                    session_id: r.get(1)?,
                    task_id: r.get(2)?,
                    label: r.get(3)?,
                    state: SegmentState::parse(&r.get::<_, String>(4)?).unwrap_or(SegmentState::Completed),
                    start: r.get(5)?,
                    end: r.get(6)?,
                })
            },
        )
    }

    pub fn insert_segment(&self, s: &Segment) -> Result<Id> {
        self.with(|c| {
            c.execute(
                "INSERT INTO segments(session_id, task_id, label, state, start, end) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![s.session_id, s.task_id, s.label, s.state.as_str(), s.start, s.end],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn close_segment(&self, id: Id, end: Millis, state: SegmentState) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE segments SET end = ?2, state = ?3 WHERE id = ?1",
                params![id, end, state.as_str()],
            )
            .map(drop)
        })
    }

    /// Marks sessions/segments that were live when the app last exited as stopped. Returns how many.
    pub fn recover_after_restart(&self) -> Result<usize> {
        let now = now_ms();
        self.with(|c| {
            c.execute("UPDATE segments SET end = ?1, state = 'paused' WHERE end IS NULL", [now])?;
            c.execute("UPDATE questions SET status = 'expired', resolved_at = ?1 WHERE status = 'pending'", [now])?;
            c.execute(
                "UPDATE sessions SET status = 'stopped', ended_at = ?1, error = 'Craft Pilot exited while the session was running'
                 WHERE status IN ('starting', 'working', 'waiting')",
                [now],
            )
        })
    }

    // ----- questions --------------------------------------------------------------------

    pub fn questions(&self, limit: usize) -> Result<Vec<Question>> {
        self.query(
            &format!("SELECT {QUESTION_COLS} FROM questions ORDER BY created_at DESC LIMIT ?1"),
            [limit as i64],
            question_row,
        )
    }

    pub fn insert_question(&self, q: &Question) -> Result<Id> {
        self.with(|c| {
            c.execute(
                &format!("INSERT INTO questions({QUESTION_COLS}) VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"),
                params![
                    q.session_id, q.task_id, q.repo_id, q.kind.as_str(), q.tool_name, q.request_id, q.input.to_string(),
                    q.context, q.created_at, q.status.as_str(), q.answer, q.resolved_at
                ],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn update_question(&self, q: &Question) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE questions SET status = ?2, answer = ?3, resolved_at = ?4 WHERE id = ?1",
                params![q.id, q.status.as_str(), q.answer, q.resolved_at],
            )
            .map(drop)
        })
    }

    // ----- rules & workflows ------------------------------------------------------------

    pub fn workflows(&self) -> Result<Vec<Workflow>> {
        self.query(
            "SELECT key, name, description FROM workflows ORDER BY position, name",
            [],
            |r| {
                Ok(Workflow {
                    key: r.get(0)?,
                    name: r.get(1)?,
                    description: r.get(2)?,
                })
            },
        )
    }

    pub fn upsert_workflow(&self, w: &Workflow) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO workflows(key, name, description, position) VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position), 0) + 1 FROM workflows))
                 ON CONFLICT(key) DO UPDATE SET name = excluded.name, description = excluded.description",
                params![w.key, w.name, w.description],
            )
            .map(drop)
        })
    }

    pub fn rules(&self) -> Result<Vec<Rule>> {
        self.query(
            &format!("SELECT {RULE_COLS} FROM rules ORDER BY position, id"),
            [],
            rule_row,
        )
    }

    pub fn rule(&self, id: Id) -> Result<Option<Rule>> {
        self.with(|c| {
            c.query_row(&format!("SELECT {RULE_COLS} FROM rules WHERE id = ?1"), [id], rule_row)
                .optional()
        })
    }

    /// Creates a rule with version 1.
    pub fn insert_rule(
        &self,
        scope: RuleScope,
        repo_id: Option<Id>,
        workflow: Option<&str>,
        name: &str,
        body: &str,
        note: &str,
    ) -> Result<Rule> {
        let now = now_ms();
        let id = self.with(|c| {
            let tx = c.unchecked_transaction()?;
            let position: i64 = tx.query_row("SELECT COALESCE(MAX(position), 0) + 10 FROM rules", [], |r| r.get(0))?;
            tx.execute(
                "INSERT INTO rules(scope, repo_id, workflow, name, enabled, position, version, body, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, 1, ?6, ?7)",
                params![scope.as_str(), repo_id, workflow, name, position, body, now],
            )?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?1, 1, ?2, ?3, ?4)",
                params![id, body, note, now],
            )?;
            tx.commit()?;
            Ok(id)
        })?;
        Ok(self.rule(id)?.expect("rule just inserted"))
    }

    /// Saves a new version when the body changed; returns the (possibly unchanged) rule.
    pub fn save_rule_body(&self, id: Id, body: &str, note: &str) -> Result<Rule> {
        let now = now_ms();
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            let (version, current): (i64, String) =
                tx.query_row("SELECT version, body FROM rules WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            if current != body {
                let next = version + 1;
                tx.execute(
                    "INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, next, body, note, now],
                )?;
                tx.execute(
                    "UPDATE rules SET version = ?2, body = ?3, updated_at = ?4 WHERE id = ?1",
                    params![id, next, body, now],
                )?;
            }
            tx.commit()
        })?;
        self.rule(id)?.context("rule not found")
    }

    pub fn update_rule_meta(&self, id: Id, name: &str, enabled: bool) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE rules SET name = ?2, enabled = ?3 WHERE id = ?1",
                params![id, name, enabled],
            )
            .map(drop)
        })
    }

    pub fn delete_rule(&self, id: Id) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM rules WHERE id = ?1", [id]).map(drop))
    }

    pub fn rule_versions(&self, rule_id: Id) -> Result<Vec<RuleVersion>> {
        self.with(|c| {
            c.prepare("SELECT rule_id, version, body, note, created_at FROM rule_versions WHERE rule_id = ?1 ORDER BY version DESC")?
                .query_map([rule_id], |r| {
                    Ok(RuleVersion { rule_id: r.get(0)?, version: r.get(1)?, body: r.get(2)?, note: r.get(3)?, created_at: r.get(4)? })
                })?
                .collect()
        })
    }

    // ----- activity & audit -------------------------------------------------------------

    pub fn activity(&self, limit: usize) -> Result<Vec<Activity>> {
        self.query(
            "SELECT id, at, kind, level, message, session_id, task_id, repo_id FROM activity ORDER BY id DESC LIMIT ?1",
            [limit as i64],
            activity_row,
        )
    }

    pub fn insert_activity(&self, a: &Activity) -> Result<Id> {
        self.with(|c| {
            c.execute(
                "INSERT INTO activity(at, kind, level, message, session_id, task_id, repo_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![a.at, a.kind.as_str(), a.level.as_str(), a.message, a.session_id, a.task_id, a.repo_id],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn git_audit(&self, limit: usize) -> Result<Vec<GitAudit>> {
        self.query(
            "SELECT id, at, repo_id, actor, command, cwd, exit_code, output FROM git_audit ORDER BY id DESC LIMIT ?1",
            [limit as i64],
            |r| {
                Ok(GitAudit {
                    id: r.get(0)?,
                    at: r.get(1)?,
                    repo_id: r.get(2)?,
                    actor: r.get(3)?,
                    command: r.get(4)?,
                    cwd: r.get(5)?,
                    exit_code: r.get(6)?,
                    output: r.get(7)?,
                })
            },
        )
    }

    pub fn insert_git_audit(&self, a: &GitAudit) -> Result<Id> {
        self.with(|c| {
            c.execute(
                "INSERT INTO git_audit(at, repo_id, actor, command, cwd, exit_code, output) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![a.at, a.repo_id, a.actor, a.command, a.cwd, a.exit_code, a.output],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    // ----- settings ---------------------------------------------------------------------

    pub fn settings(&self) -> Result<Settings> {
        let raw: Option<String> = self.with(|c| {
            c.query_row("SELECT value FROM kv WHERE key = 'settings'", [], |r| r.get(0))
                .optional()
        })?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    pub fn save_settings(&self, s: &Settings) -> Result<()> {
        let json = serde_json::to_string(s)?;
        self.with(|c| {
            c.execute("INSERT INTO kv(key, value) VALUES ('settings', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [json])
                .map(drop)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_workflows_and_git_safety_rule() {
        let s = Store::open_in_memory().unwrap();
        let wfs = s.workflows().unwrap();
        assert!(wfs.iter().any(|w| w.key == "pr-review"));
        assert!(wfs.iter().any(|w| w.key == "security-review"));
        let rules = s.rules().unwrap();
        assert!(
            rules
                .iter()
                .any(|r| r.scope == RuleScope::Global && r.body.contains("main"))
        );
        // One (empty) template rule per workflow, so each has a place to put directives.
        assert_eq!(
            rules.iter().filter(|r| r.scope == RuleScope::Workflow).count(),
            wfs.len()
        );
    }

    #[test]
    fn task_roundtrip_and_positions() {
        let s = Store::open_in_memory().unwrap();
        let a = s.insert_task(&Task::new("a", None)).unwrap();
        let mut b = s.insert_task(&Task::new("b", None)).unwrap();
        assert!(b.position > a.position);
        b.status = TaskStatus::Queued;
        b.source = TaskSource::Issue;
        b.source_number = Some(12);
        s.update_task(&b).unwrap();
        let all = s.tasks().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[1].status, TaskStatus::Queued);
        assert_eq!(all[1].source_number, Some(12));
        s.add_dep(b.id, a.id).unwrap();
        s.add_dep(b.id, a.id).unwrap();
        assert_eq!(s.deps().unwrap(), vec![(b.id, a.id)]);
        s.add_task_event(b.id, TaskStatus::Queued, "approved").unwrap();
        assert_eq!(s.task_events(b.id).unwrap().len(), 1);
        s.delete_task(a.id).unwrap();
        assert!(s.deps().unwrap().is_empty(), "deps cascade on delete");
    }

    #[test]
    fn rule_versions_only_on_change() {
        let s = Store::open_in_memory().unwrap();
        let r = s
            .insert_rule(RuleScope::Global, None, None, "Style", "v1", "created")
            .unwrap();
        assert_eq!(r.version, 1);
        let r = s.save_rule_body(r.id, "v1", "noop").unwrap();
        assert_eq!(r.version, 1);
        let r = s.save_rule_body(r.id, "v2", "edit").unwrap();
        assert_eq!(r.version, 2);
        let versions = s.rule_versions(r.id).unwrap();
        assert_eq!(versions.iter().map(|v| v.version).collect::<Vec<_>>(), vec![2, 1]);
        assert_eq!(versions[1].body, "v1");
    }

    #[test]
    fn session_and_recovery() {
        let s = Store::open_in_memory().unwrap();
        let sess = Session {
            id: "abc".into(),
            task_id: None,
            repo_id: None,
            title: "t".into(),
            cwd: ".".into(),
            model: String::new(),
            status: SessionStatus::Working,
            started_at: 1,
            ended_at: None,
            last_activity: 1,
            cost_usd: 0.5,
            input_tokens: 1,
            output_tokens: 2,
            turns: 1,
            instructions: String::new(),
            rules_used: vec![RuleRef {
                rule_id: 1,
                version: 3,
                name: "x".into(),
            }],
            pid: Some(42),
            error: None,
        };
        s.upsert_session(&sess).unwrap();
        s.upsert_session(&Session {
            cost_usd: 1.0,
            ..sess.clone()
        })
        .unwrap();
        assert_eq!(s.recover_after_restart().unwrap(), 1);
        let loaded = &s.sessions(10).unwrap()[0];
        assert_eq!(loaded.status, SessionStatus::Stopped);
        assert_eq!(loaded.cost_usd, 1.0);
        assert_eq!(loaded.rules_used[0].version, 3);
    }

    #[test]
    fn settings_persist() {
        let s = Store::open_in_memory().unwrap();
        assert_eq!(s.settings().unwrap(), Settings::default());
        let st = Settings {
            max_concurrent: 4,
            ..Default::default()
        };
        s.save_settings(&st).unwrap();
        assert_eq!(s.settings().unwrap().max_concurrent, 4);
    }
}
