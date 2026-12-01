// SQLite persistence via Node's built-in `node:sqlite` (no native module to rebuild for Electron).

import { DatabaseSync } from 'node:sqlite'

import type {
  Activity,
  ActivityKind,
  AgentKind,
  EntryKind,
  GitAudit,
  Id,
  Level,
  NonStop,
  Project,
  Question,
  QuestionKind,
  QuestionStatus,
  Repo,
  ReviewState,
  Rule,
  RuleScope,
  RuleVersion,
  Script,
  Segment,
  SegmentState,
  Session,
  SessionStatus,
  Settings,
  Task,
  TaskEvent,
  TaskSource,
  TaskStatus,
  TranscriptEntry,
  Workflow,
} from '../../shared/model'
import type { QueuedMessage, RepeatedMessage } from '../../shared/api'
import { DEFAULT_SETTINGS, NO_PIPELINE, WORKFLOW_NEW_APP, WORKFLOW_PROJECT } from '../../shared/model'
import { now } from './core'

type Row = Record<string, unknown>
type Param = string | number | null

const n = (v: unknown) => (v == null ? null : Number(v))
const s = (v: unknown) => (v == null ? null : String(v))
const b = (v: boolean) => (v ? 1 : 0)

const SCHEMA_V1 = `
CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE repos (
  id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE, github TEXT, default_branch TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  repo_id INTEGER REFERENCES repos(id) ON DELETE SET NULL, workflow TEXT, source TEXT NOT NULL, source_number INTEGER,
  source_url TEXT, priority INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  assigned_session TEXT, session_id TEXT, branch TEXT, worktree TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT,
  result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
CREATE TABLE task_deps (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, PRIMARY KEY (task_id, depends_on));
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL,
  status TEXT NOT NULL, note TEXT NOT NULL);
CREATE INDEX task_events_task ON task_events(task_id);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, task_id INTEGER, repo_id INTEGER, title TEXT NOT NULL, cwd TEXT NOT NULL, model TEXT NOT NULL,
  status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, last_activity INTEGER NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  turns INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '', rules_used TEXT NOT NULL DEFAULT '[]',
  pid INTEGER, error TEXT);
CREATE TABLE transcript (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, tool TEXT,
  text TEXT NOT NULL, is_error INTEGER NOT NULL DEFAULT 0);
CREATE INDEX transcript_session ON transcript(session_id, id);
CREATE TABLE segments (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, task_id INTEGER, label TEXT NOT NULL, state TEXT NOT NULL,
  start INTEGER NOT NULL, "end" INTEGER);
CREATE INDEX segments_time ON segments(start);
CREATE TABLE questions (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, task_id INTEGER, repo_id INTEGER, kind TEXT NOT NULL,
  tool_name TEXT NOT NULL, request_id TEXT NOT NULL, input TEXT NOT NULL, context TEXT NOT NULL,
  created_at INTEGER NOT NULL, status TEXT NOT NULL, answer TEXT, resolved_at INTEGER);
CREATE TABLE workflows (key TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, position INTEGER NOT NULL);
CREATE TABLE rules (
  id INTEGER PRIMARY KEY, scope TEXT NOT NULL, repo_id INTEGER REFERENCES repos(id) ON DELETE CASCADE, workflow TEXT,
  name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL, version INTEGER NOT NULL,
  body TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE rule_versions (
  rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE, version INTEGER NOT NULL, body TEXT NOT NULL,
  note TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (rule_id, version));
CREATE TABLE activity (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL,
  session_id TEXT, task_id INTEGER, repo_id INTEGER);
CREATE TABLE git_audit (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, repo_id INTEGER, actor TEXT NOT NULL, command TEXT NOT NULL,
  cwd TEXT NOT NULL, exit_code INTEGER, output TEXT NOT NULL);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

/** Workflow slots. Only names are seeded; the directives are the developer's to write. */
const WORKFLOWS: [string, string, string][] = [
  ['issue-triage', 'Issue triage', 'Assess, label and plan GitHub issues.'],
  ['bug-fix', 'Bug fix', 'Reproduce and fix a reported defect.'],
  ['feature', 'Feature implementation', 'Implement new functionality.'],
  ['pr-review', 'PR review', 'Review a pull request and summarise findings.'],
  ['security-review', 'Defensive security review', 'Review code for vulnerabilities and hardening gaps.'],
  ['testing', 'Testing', 'Add or repair automated tests.'],
  ['documentation', 'Documentation', 'Write or update documentation.'],
  ['maintenance', 'Code maintenance', 'Refactors, dependency updates and cleanup.'],
]

const PROJECT_WORK = `- Before changing anything, find out where the project stands: read its README, its agent instructions (CLAUDE.md, AGENTS.md), any roadmap, TODO or plan file, the open issues and pull requests, and the latest commits.
- Do what the task asks. When it only says to continue, take the next unfinished item from the project's own plan. If there is no plan, say what you would do next and ask before building it.
- Work in small steps you can check: build and run the tests after each one, and run the app when the change can be seen.
- Keep the project's plan current: mark what is done, and note what comes next and what is left unverified, so the next session can pick up from the repository alone.
- Finish with a pull request from \`{{branch}}\` that says what changed, how it was checked and what is still open. When the repository has no GitHub remote, leave the work committed on \`{{branch}}\` and say so.`

const NEW_APP = `- This repository is new and nearly empty. Build the first working version of the app the task describes.
- Start by writing the plan into the repository: what the app does, the stack and why, and the milestones (README.md and ROADMAP.md). Prefer a mainstream, well-supported stack unless the task names one. Ask when a choice would be hard to undo and the task leaves it open.
- Get a thin slice running end to end first, then widen it. The first version must build, start and pass its tests from a clean checkout, with the commands in the README.
- Add what a project needs from the first day: .gitignore, formatting and lint settings, a test command, CI when the repository is on GitHub, and a CLAUDE.md with the commands and conventions for later sessions.
- Do not add accounts, payments, analytics or paid services unless the task asks for them. Never commit secrets: read them from the environment and list their names in an example file.
- Finish with a pull request from \`{{branch}}\` that says what works, how to run it and what the roadmap lists next. When the repository has no GitHub remote, leave the work committed on \`{{branch}}\` and say so.`

/**
 * Workflows that do come with directives, because they are about how to work rather than about one
 * team's standards: general work on a project, and starting one. Editable like any rule.
 */
const PROJECT_WORKFLOWS: [string, string, string, string][] = [
  [WORKFLOW_PROJECT, 'Project work', 'Build or continue a project, following its own plan.', PROJECT_WORK],
  [WORKFLOW_NEW_APP, 'New app', 'Build the first version of a new app in an empty repository.', NEW_APP],
]

const GIT_SAFETY = `- Never commit directly to \`main\` (or \`master\`). You are working in an isolated git worktree on branch \`{{branch}}\`; commit there.
- Merge a pull request only when its checks pass, it has been tested and nothing crashes, and the workflow directives say to land it. Fleet Pilot's merge policy decides whether a merge needs the developer's approval.
- Preserve existing uncommitted work. Do not reset, clean, stash-drop or force-checkout over changes you did not make.
- Ask before destructive git operations (force push, branch deletion, history rewrites, \`git reset --hard\`, \`git clean\`).
- Do not push to remote branches you did not create for this task.`

const TASK_COLS =
  'id, title, description, repo_id, workflow, source, source_number, source_url, priority, position, status, assigned_session, session_id, branch, worktree, attempts, error, result, created_at, updated_at, started_at, finished_at, agent, review'
const SESSION_COLS =
  'id, task_id, repo_id, title, cwd, model, status, started_at, ended_at, last_activity, cost_usd, input_tokens, output_tokens, turns, instructions, rules_used, pid, error, agent, thread, pinned, archived'
const marks = (cols: string) => cols.split(', ').map(() => '?').join(', ')
const QUESTION_COLS =
  'id, session_id, task_id, repo_id, kind, tool_name, request_id, input, context, created_at, status, answer, resolved_at'
const RULE_COLS = 'id, scope, repo_id, workflow, name, enabled, position, version, body, updated_at'

const taskRow = (r: Row): Task => ({
  id: Number(r.id),
  title: String(r.title),
  description: String(r.description),
  repoId: n(r.repo_id),
  workflow: s(r.workflow),
  source: r.source as TaskSource,
  sourceNumber: n(r.source_number),
  sourceUrl: s(r.source_url),
  priority: Number(r.priority),
  position: Number(r.position),
  status: r.status as TaskStatus,
  assignedSession: s(r.assigned_session),
  sessionId: s(r.session_id),
  branch: s(r.branch),
  worktree: s(r.worktree),
  attempts: Number(r.attempts),
  error: s(r.error),
  result: s(r.result),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  startedAt: n(r.started_at),
  finishedAt: n(r.finished_at),
  agent: r.agent as AgentKind,
  review: r.review == null ? null : safeJson<ReviewState | null>(String(r.review), null),
})

const taskParams = (t: Task): Param[] => [
  t.title, t.description, t.repoId, t.workflow, t.source, t.sourceNumber, t.sourceUrl, t.priority, t.position, t.status,
  t.assignedSession, t.sessionId, t.branch, t.worktree, t.attempts, t.error, t.result, t.createdAt, t.updatedAt,
  t.startedAt, t.finishedAt, t.agent, t.review && JSON.stringify(t.review),
]

const sessionRow = (r: Row): Session => ({
  id: String(r.id),
  taskId: n(r.task_id),
  repoId: n(r.repo_id),
  title: String(r.title),
  cwd: String(r.cwd),
  model: String(r.model),
  status: r.status as SessionStatus,
  startedAt: Number(r.started_at),
  endedAt: n(r.ended_at),
  lastActivity: Number(r.last_activity),
  costUsd: Number(r.cost_usd),
  inputTokens: Number(r.input_tokens),
  outputTokens: Number(r.output_tokens),
  turns: Number(r.turns),
  instructions: String(r.instructions),
  // Databases written by the 0.1 (Rust) app store `rule_id`.
  rulesUsed: safeJson<Record<string, unknown>[]>(String(r.rules_used), []).map((x) => ({
    ruleId: Number(x.ruleId ?? x.rule_id),
    version: Number(x.version),
    name: String(x.name ?? ''),
  })),
  pid: n(r.pid),
  error: s(r.error),
  pinned: Number(r.pinned) === 1,
  archived: Number(r.archived) === 1,
  agent: r.agent as AgentKind,
  thread: s(r.thread),
})

const questionRow = (r: Row): Question => ({
  id: Number(r.id),
  sessionId: String(r.session_id),
  taskId: n(r.task_id),
  repoId: n(r.repo_id),
  kind: r.kind as QuestionKind,
  toolName: String(r.tool_name),
  requestId: String(r.request_id),
  input: safeJson(String(r.input), null),
  context: String(r.context),
  createdAt: Number(r.created_at),
  status: r.status as QuestionStatus,
  answer: s(r.answer),
  resolvedAt: n(r.resolved_at),
})

const ruleRow = (r: Row): Rule => ({
  id: Number(r.id),
  scope: r.scope as RuleScope,
  repoId: n(r.repo_id),
  workflow: s(r.workflow),
  name: String(r.name),
  enabled: Number(r.enabled) === 1,
  position: Number(r.position),
  version: Number(r.version),
  body: String(r.body),
  updatedAt: Number(r.updated_at),
})

const repoRow = (r: Row): Repo => ({
  id: Number(r.id),
  projectId: n(r.project_id),
  name: String(r.name),
  path: String(r.path),
  github: s(r.github),
  defaultBranch: String(r.default_branch),
  createdAt: Number(r.created_at),
})

const segmentRow = (r: Row): Segment => ({
  id: Number(r.id),
  sessionId: String(r.session_id),
  taskId: n(r.task_id),
  label: String(r.label),
  state: r.state as SegmentState,
  start: Number(r.start),
  end: n(r.end),
})

function safeJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export class Store {
  private db: DatabaseSync
  private closed = false

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  close() {
    this.closed = true
    this.db.close()
  }

  // After shutdown, late async results (git, gh) are ignored instead of throwing.
  private all(sql: string, ...p: Param[]): Row[] {
    return this.closed ? [] : (this.db.prepare(sql).all(...p) as Row[])
  }
  private get(sql: string, ...p: Param[]): Row | undefined {
    return this.closed ? undefined : (this.db.prepare(sql).get(...p) as Row | undefined)
  }
  private run(sql: string, ...p: Param[]): number {
    return this.closed ? 0 : Number(this.db.prepare(sql).run(...p).lastInsertRowid)
  }
  private tx<T>(f: () => T): T {
    this.db.exec('BEGIN')
    try {
      const r = f()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private migrate() {
    const version = Number(this.get('PRAGMA user_version')?.user_version ?? 0)
    const t = now()
    const addRule = (scope: RuleScope, workflow: string | null, name: string, body: string) => {
      const id = this.run(
        'INSERT INTO rules(scope, workflow, name, enabled, position, version, body, updated_at) VALUES (?, ?, ?, 1, (SELECT COALESCE(MAX(position), 0) + 10 FROM rules), 1, ?, ?)',
        scope, workflow, name, body, t,
      )
      this.run("INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?, 1, ?, 'Default', ?)", id, body, t)
    }
    if (version < 1) {
      this.tx(() => {
        this.db.exec(SCHEMA_V1)
        WORKFLOWS.forEach(([key, name, desc], i) => this.run('INSERT INTO workflows(key, name, description, position) VALUES (?, ?, ?, ?)', key, name, desc, i))
        addRule('global', null, 'Git safety', GIT_SAFETY)
        for (const [key, name] of WORKFLOWS) addRule('workflow', key, `${name} directives`, '')
        this.db.exec('PRAGMA user_version = 1')
      })
    }
    if (version < 2) {
      this.tx(() => {
        PROJECT_WORKFLOWS.forEach(([key, name, desc, body], i) => {
          // Listed first: these are the everyday ones. A workflow the developer already made under the same key is kept as it is.
          this.run('INSERT OR IGNORE INTO workflows(key, name, description, position) VALUES (?, ?, ?, ?)', key, name, desc, i - PROJECT_WORKFLOWS.length)
          if (!this.get("SELECT 1 FROM rules WHERE scope = 'workflow' AND workflow = ?", key)) addRule('workflow', key, `${name} directives`, body)
        })
        this.db.exec('PRAGMA user_version = 2')
      })
    }
    if (version < 3) {
      this.tx(() => {
        // Everything so far was Claude's.
        this.db.exec(`ALTER TABLE tasks ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude';
          ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude';
          ALTER TABLE sessions ADD COLUMN thread TEXT;
          PRAGMA user_version = 3`)
      })
    }
    if (version < 4) {
      this.tx(() => {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
          PRAGMA user_version = 4`)
      })
    }
    if (version < 5) {
      this.tx(() => {
        this.db.exec(`ALTER TABLE workflows ADD COLUMN pipeline TEXT NOT NULL DEFAULT '{}';
          ALTER TABLE tasks ADD COLUMN review TEXT;
          PRAGMA user_version = 5`)
      })
    }
  }

  // ----- projects & repos -----------------------------------------------------------

  projects(): Project[] {
    return this.all('SELECT id, name, created_at FROM projects ORDER BY name COLLATE NOCASE').map((r) => ({ id: Number(r.id), name: String(r.name), createdAt: Number(r.created_at) }))
  }
  insertProject(name: string): Project {
    const createdAt = now()
    return { id: this.run('INSERT INTO projects(name, created_at) VALUES (?, ?)', name, createdAt), name, createdAt }
  }
  deleteProject(id: Id) {
    this.run('DELETE FROM projects WHERE id = ?', id)
  }

  repos(): Repo[] {
    return this.all('SELECT * FROM repos ORDER BY name COLLATE NOCASE').map(repoRow)
  }
  insertRepo(r: Omit<Repo, 'id'>): Repo {
    const id = this.run(
      'INSERT INTO repos(project_id, name, path, github, default_branch, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      r.projectId, r.name, r.path, r.github, r.defaultBranch, r.createdAt,
    )
    return { ...r, id }
  }
  updateRepo(r: Repo) {
    this.run('UPDATE repos SET project_id = ?, name = ?, github = ?, default_branch = ? WHERE id = ?', r.projectId, r.name, r.github, r.defaultBranch, r.id)
  }
  deleteRepo(id: Id) {
    this.run('DELETE FROM repos WHERE id = ?', id)
  }

  // ----- tasks ------------------------------------------------------------------------

  tasks(): Task[] {
    return this.all(`SELECT ${TASK_COLS} FROM tasks ORDER BY id`).map(taskRow)
  }
  /** Inserts at the end of the queue; returns the task with id and position set. */
  insertTask(t: Task): Task {
    const position = Number(this.get('SELECT COALESCE(MAX(position), 0) + 10 AS p FROM tasks')?.p ?? 10)
    const task = { ...t, position }
    const cols = TASK_COLS.split(', ').slice(1).join(', ')
    task.id = this.run(`INSERT INTO tasks(${cols}) VALUES (${marks(cols)})`, ...taskParams(task))
    return task
  }
  updateTask(t: Task) {
    const cols = TASK_COLS.split(', ').slice(1).map((c) => `${c} = ?`).join(', ')
    this.run(`UPDATE tasks SET ${cols} WHERE id = ?`, ...taskParams(t), t.id)
  }
  deleteTask(id: Id) {
    this.run('DELETE FROM tasks WHERE id = ?', id)
  }
  addTaskEvent(taskId: Id, status: TaskStatus, note: string): TaskEvent {
    const at = now()
    return { id: this.run('INSERT INTO task_events(task_id, at, status, note) VALUES (?, ?, ?, ?)', taskId, at, status, note), taskId, at, status, note }
  }
  taskEvents(taskId: Id): TaskEvent[] {
    return this.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY at, id', taskId).map((r) => ({
      id: Number(r.id),
      taskId: Number(r.task_id),
      at: Number(r.at),
      status: r.status as TaskStatus,
      note: String(r.note),
    }))
  }
  deps(): [Id, Id][] {
    return this.all('SELECT task_id, depends_on FROM task_deps').map((r) => [Number(r.task_id), Number(r.depends_on)])
  }
  addDep(task: Id, dependsOn: Id) {
    this.run('INSERT OR IGNORE INTO task_deps(task_id, depends_on) VALUES (?, ?)', task, dependsOn)
  }
  removeDep(task: Id, dependsOn: Id) {
    this.run('DELETE FROM task_deps WHERE task_id = ? AND depends_on = ?', task, dependsOn)
  }

  // ----- sessions, transcript, timeline -----------------------------------------------

  sessions(limit: number): Session[] {
    return this.all(`SELECT ${SESSION_COLS} FROM sessions ORDER BY started_at DESC LIMIT ?`, limit).map(sessionRow)
  }
  /** A session and what hangs on it. Tasks and the activity log may still name it: to them it is gone. */
  deleteSession(id: string) {
    this.tx(() => {
      for (const table of ['transcript', 'segments', 'questions']) this.run(`DELETE FROM ${table} WHERE session_id = ?`, id)
      this.run('DELETE FROM sessions WHERE id = ?', id)
    })
  }
  upsertSession(x: Session) {
    this.run(
      `INSERT INTO sessions(${SESSION_COLS}) VALUES (${marks(SESSION_COLS)})
       ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, repo_id = excluded.repo_id, title = excluded.title,
       cwd = excluded.cwd, model = excluded.model, status = excluded.status, ended_at = excluded.ended_at,
       last_activity = excluded.last_activity, cost_usd = excluded.cost_usd, input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens, turns = excluded.turns, instructions = excluded.instructions,
       rules_used = excluded.rules_used, pid = excluded.pid, error = excluded.error, thread = excluded.thread,
       pinned = excluded.pinned, archived = excluded.archived`,
      x.id, x.taskId, x.repoId, x.title, x.cwd, x.model, x.status, x.startedAt, x.endedAt, x.lastActivity, x.costUsd,
      x.inputTokens, x.outputTokens, x.turns, x.instructions, JSON.stringify(x.rulesUsed), x.pid, x.error, x.agent, x.thread, b(x.pinned), b(x.archived),
    )
  }
  /** What the developer and the agents wrote that contains `text` (letter case aside), newest first. */
  searchMessages(text: string, limit: number): { id: Id; sessionId: string; at: number; kind: EntryKind; text: string }[] {
    // `%` and `_` in what is searched for are meant as themselves.
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`
    return this.all("SELECT id, session_id, at, kind, text FROM transcript WHERE kind IN ('user', 'assistant') AND text LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?", like, limit).map((r) => ({
      id: Number(r.id),
      sessionId: String(r.session_id),
      at: Number(r.at),
      kind: r.kind as EntryKind,
      text: String(r.text),
    }))
  }

  transcript(sessionId: string, limit: number): TranscriptEntry[] {
    return this.all('SELECT * FROM transcript WHERE session_id = ? ORDER BY id DESC LIMIT ?', sessionId, limit)
      .reverse()
      .map((r) => ({
        id: Number(r.id),
        sessionId: String(r.session_id),
        at: Number(r.at),
        kind: r.kind as EntryKind,
        tool: s(r.tool),
        text: String(r.text),
        isError: Number(r.is_error) === 1,
      }))
  }
  addTranscript(e: Omit<TranscriptEntry, 'id'>): Id {
    return this.run('INSERT INTO transcript(session_id, at, kind, tool, text, is_error) VALUES (?, ?, ?, ?, ?, ?)', e.sessionId, e.at, e.kind, e.tool, e.text, b(e.isError))
  }
  segmentsSince(since: number): Segment[] {
    return this.all('SELECT * FROM segments WHERE COALESCE("end", start) >= ? OR "end" IS NULL ORDER BY start', since).map(segmentRow)
  }
  insertSegment(g: Omit<Segment, 'id'>): Id {
    return this.run('INSERT INTO segments(session_id, task_id, label, state, start, "end") VALUES (?, ?, ?, ?, ?, ?)', g.sessionId, g.taskId, g.label, g.state, g.start, g.end)
  }
  closeSegment(id: Id, end: number, state: SegmentState) {
    this.run('UPDATE segments SET "end" = ?, state = ? WHERE id = ?', end, state, id)
  }
  /** Marks sessions that were live when the app last exited as stopped, and returns them. */
  recoverAfterRestart(): { id: string; taskId: Id | null }[] {
    const t = now()
    this.run(`UPDATE segments SET "end" = ?, state = 'paused' WHERE "end" IS NULL`, t)
    // Prompts died with their process; a blocked action and a review's outcome are still the developer's to decide.
    this.run(`UPDATE questions SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND kind NOT IN ('blocked', 'review')`, t)
    const live = this.all(`SELECT id, task_id FROM sessions WHERE status IN ('starting', 'working', 'waiting')`).map((r) => ({ id: String(r.id), taskId: r.task_id == null ? null : Number(r.task_id) }))
    this.run(
      `UPDATE sessions SET status = 'stopped', ended_at = ?, error = 'Fleet Pilot exited while the session was running'
       WHERE status IN ('starting', 'working', 'waiting')`,
      t,
    )
    return live
  }

  // ----- questions --------------------------------------------------------------------

  /** Tasks whose review waits for the developer's decision: they stay as they are across a restart. */
  reviewDecisions(): Id[] {
    return this.all(`SELECT task_id FROM questions WHERE status = 'pending' AND kind = 'review' AND task_id IS NOT NULL`).map((r) => Number(r.task_id))
  }

  questions(limit: number): Question[] {
    return this.all(`SELECT ${QUESTION_COLS} FROM questions ORDER BY created_at DESC LIMIT ?`, limit).map(questionRow)
  }
  insertQuestion(q: Omit<Question, 'id'>): Id {
    return this.run(
      `INSERT INTO questions(${QUESTION_COLS.split(', ').slice(1).join(', ')}) VALUES (${Array(12).fill('?').join(', ')})`,
      q.sessionId, q.taskId, q.repoId, q.kind, q.toolName, q.requestId, JSON.stringify(q.input ?? null), q.context,
      q.createdAt, q.status, q.answer, q.resolvedAt,
    )
  }
  updateQuestion(q: Question) {
    this.run('UPDATE questions SET status = ?, answer = ?, resolved_at = ? WHERE id = ?', q.status, q.answer, q.resolvedAt, q.id)
  }

  // ----- rules & workflows ------------------------------------------------------------

  workflows(): Workflow[] {
    return this.all('SELECT key, name, description, pipeline FROM workflows ORDER BY position, name').map((r) => ({
      key: String(r.key),
      name: String(r.name),
      description: String(r.description),
      ...NO_PIPELINE,
      ...safeJson<Partial<Workflow>>(String(r.pipeline), {}),
    }))
  }
  upsertWorkflow(w: Workflow) {
    this.run(
      `INSERT INTO workflows(key, name, description, pipeline, position) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM workflows))
       ON CONFLICT(key) DO UPDATE SET name = excluded.name, description = excluded.description, pipeline = excluded.pipeline`,
      w.key, w.name, w.description, JSON.stringify({ coder: w.coder, reviewer: w.reviewer, reviewRounds: w.reviewRounds }),
    )
  }
  rules(): Rule[] {
    return this.all(`SELECT ${RULE_COLS} FROM rules ORDER BY position, id`).map(ruleRow)
  }
  rule(id: Id): Rule | null {
    const r = this.get(`SELECT ${RULE_COLS} FROM rules WHERE id = ?`, id)
    return r ? ruleRow(r) : null
  }
  insertRule(scope: RuleScope, repoId: Id | null, workflow: string | null, name: string, body: string, note: string): Rule {
    const t = now()
    const id = this.tx(() => {
      const position = Number(this.get('SELECT COALESCE(MAX(position), 0) + 10 AS p FROM rules')?.p ?? 10)
      const id = this.run(
        'INSERT INTO rules(scope, repo_id, workflow, name, enabled, position, version, body, updated_at) VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?)',
        scope, repoId, workflow, name, position, body, t,
      )
      this.run('INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?, 1, ?, ?, ?)', id, body, note, t)
      return id
    })
    return this.rule(id)!
  }
  /** Saves a new version when the body changed; returns the (possibly unchanged) rule. */
  saveRuleBody(id: Id, body: string, note: string): Rule {
    this.tx(() => {
      const cur = this.get('SELECT version, body FROM rules WHERE id = ?', id)
      if (!cur) throw new Error('rule not found')
      if (String(cur.body) !== body) {
        const next = Number(cur.version) + 1
        const t = now()
        this.run('INSERT INTO rule_versions(rule_id, version, body, note, created_at) VALUES (?, ?, ?, ?, ?)', id, next, body, note, t)
        this.run('UPDATE rules SET version = ?, body = ?, updated_at = ? WHERE id = ?', next, body, t, id)
      }
    })
    return this.rule(id)!
  }
  updateRuleMeta(id: Id, name: string, enabled: boolean) {
    this.run('UPDATE rules SET name = ?, enabled = ? WHERE id = ?', name, b(enabled), id)
  }
  deleteRule(id: Id) {
    this.run('DELETE FROM rules WHERE id = ?', id)
  }
  ruleVersions(ruleId: Id): RuleVersion[] {
    return this.all('SELECT * FROM rule_versions WHERE rule_id = ? ORDER BY version DESC', ruleId).map((r) => ({
      ruleId: Number(r.rule_id),
      version: Number(r.version),
      body: String(r.body),
      note: String(r.note),
      createdAt: Number(r.created_at),
    }))
  }

  // ----- activity & audit -------------------------------------------------------------

  activity(limit: number): Activity[] {
    return this.all('SELECT * FROM activity ORDER BY id DESC LIMIT ?', limit).map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      kind: r.kind as ActivityKind,
      level: r.level as Level,
      message: String(r.message),
      sessionId: s(r.session_id),
      taskId: n(r.task_id),
      repoId: n(r.repo_id),
    }))
  }
  insertActivity(a: Omit<Activity, 'id'>): Id {
    return this.run('INSERT INTO activity(at, kind, level, message, session_id, task_id, repo_id) VALUES (?, ?, ?, ?, ?, ?, ?)', a.at, a.kind, a.level, a.message, a.sessionId, a.taskId, a.repoId)
  }
  gitAudit(limit: number): GitAudit[] {
    return this.all('SELECT * FROM git_audit ORDER BY id DESC LIMIT ?', limit).map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      repoId: n(r.repo_id),
      actor: String(r.actor),
      command: String(r.command),
      cwd: String(r.cwd),
      exitCode: n(r.exit_code),
      output: String(r.output),
    }))
  }
  insertGitAudit(a: Omit<GitAudit, 'id'>): Id {
    return this.run('INSERT INTO git_audit(at, repo_id, actor, command, cwd, exit_code, output) VALUES (?, ?, ?, ?, ?, ?, ?)', a.at, a.repoId, a.actor, a.command, a.cwd, a.exitCode, a.output)
  }

  // ----- settings ---------------------------------------------------------------------

  /** Known keys only, defaults for the rest; snake_case keys from the 0.1 (Rust) app are accepted. */
  settings(): Settings {
    const raw = this.get("SELECT value FROM kv WHERE key = 'settings'")?.value
    const parsed = Object.fromEntries(
      Object.entries(raw ? safeJson<Record<string, unknown>>(String(raw), {}) : {}).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]),
    )
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS }
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in parsed && typeof parsed[k] === typeof out[k]) out[k] = parsed[k]
    return out as unknown as Settings
  }
  /** Small named values kept as JSON (queued messages, push keys and subscriptions). */
  kv<T>(key: string, fallback: T): T {
    const raw = this.get('SELECT value FROM kv WHERE key = ?', key)?.value
    return raw ? safeJson<T>(String(raw), fallback) : fallback
  }
  setKv(key: string, value: unknown) {
    this.run('INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
  }
  /** Messages queued for busy sessions, so closing the app doesn't lose them. */
  queued = () => this.kv<Record<string, QueuedMessage[]>>('queued', {})
  saveQueued = (x: Record<string, QueuedMessage[]>) => this.setKv('queued', x)
  /** Messages that repeat, per session. */
  repeated = () => this.kv<Record<string, RepeatedMessage[]>>('repeated', {})
  saveRepeated = (x: Record<string, RepeatedMessage[]>) => this.setKv('repeated', x)
  /** Scheduled scripts. One cut off by closing the app is not running any more. */
  scripts = () => this.kv<Script[]>('scripts', []).map((x) => ({ ...x, running: false }))
  saveScripts = (x: Script[]) => this.setKv('scripts', x)
  nonStop = () => this.kv<Record<Id, NonStop>>('nonStop', {})
  saveNonStop = (x: Record<Id, NonStop>) => this.setKv('nonStop', x)
  saveSettings(x: Settings) {
    this.run("INSERT INTO kv(key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(x))
  }
}
