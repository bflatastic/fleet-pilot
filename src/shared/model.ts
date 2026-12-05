// Domain model shared by the main process (engine) and the renderer (UI).
// Timestamps are Unix epoch milliseconds. Enums are string unions stored as-is in SQLite.

export type Id = number
export type Millis = number

export const TASK_STATUSES = ['draft', 'queued', 'running', 'blocked', 'paused', 'completed', 'failed', 'cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  draft: 'Awaiting approval',
  queued: 'Queued',
  running: 'Running',
  blocked: 'Needs input',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}
export const isTerminal = (s: TaskStatus) => s === 'completed' || s === 'failed' || s === 'cancelled'
/** A session is (or should be) attached to the task. */
export const isActive = (s: TaskStatus) => s === 'running' || s === 'blocked'
export const isWaiting = (s: TaskStatus) => s === 'draft' || s === 'queued' || s === 'paused'

export type TaskSource = 'manual' | 'issue' | 'pr'

/** The coding agents Fleet Pilot can drive, by what their sessions are called. */
export const AGENT_LABEL = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' } as const
export type AgentKind = keyof typeof AGENT_LABEL
export const AGENT_OPTIONS = Object.entries(AGENT_LABEL) as [AgentKind, string][]
/** The agents that can be picked: Claude, those whose CLI was found, and the one already chosen. */
export const agentChoices = (env: Record<AgentKind, { ok: boolean } | null>, chosen: AgentKind) => AGENT_OPTIONS.filter(([a]) => a === 'claude' || a === chosen || env[a]?.ok)
/** Their command-line tools. */
export const AGENT_CLI: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Antigravity CLI' }
/** The commands they are started with when Settings gives no path. */
export const AGENT_BIN: Record<AgentKind, string> = { claude: 'claude', codex: 'codex', gemini: 'agy' }
/** Claude Code's model aliases, offered where a model is picked. */
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable']
/** Reasoning efforts each CLI takes; none for Gemini, whose model and effort are the CLI's own. */
export const AGENT_EFFORTS: Record<AgentKind, string[]> = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'], gemini: [] }

/** Who does one step of a workflow. An empty model or effort leaves it to Settings (Claude) or the CLI. */
export interface AgentProfile {
  agent: AgentKind
  model: string
  effort: string
}

/** Where a task with a reviewer stands. Sessions are named by id. */
export interface ReviewState {
  coder: string
  reviewer: string | null
  /** Reviews started so far. */
  round: number
  /** The reviewer approved, or the developer chose to ship anyway: the coder is shipping (push, pull request, checks). */
  approved: boolean
  /** Rounds allowed, when the developer asked for more than the workflow's. */
  limit?: number
}

/** What the developer decides when the review rounds run out with changes still asked for. */
export type ReviewDecision = 'again' | 'ship' | 'stop'

export const SESSION_STATUS_LABEL = {
  starting: 'Starting',
  working: 'Working',
  waiting: 'Needs input',
  ended: 'Finished',
  stopped: 'Stopped',
  failed: 'Failed',
} as const
export type SessionStatus = keyof typeof SESSION_STATUS_LABEL
export const isLive = (s: SessionStatus) => s === 'starting' || s === 'working' || s === 'waiting'

/** Running sessions that working non-stop started: an issue or PR task in a repository that is on non-stop. */
export function nonStopSessions(s: { tasks: Task[]; sessions: Session[]; nonStop: Record<Id, unknown> }) {
  const tasks = new Set(s.tasks.filter((t) => t.repoId != null && s.nonStop[t.repoId] && t.source !== 'manual').map((t) => t.id))
  return s.sessions.filter((x) => x.taskId != null && tasks.has(x.taskId) && isLive(x.status))
}

export type SegmentState = 'running' | 'blocked' | 'paused' | 'completed' | 'failed'
/** `blocked`: a command Claude Code's auto mode refused. The session carried on; the developer decides whether to allow it. */
export type QuestionKind = 'question' | 'permission' | 'plan' | 'blocked' | 'review'
export const QUESTION_KIND_LABEL: Record<QuestionKind, string> = { question: 'Question', permission: 'Permission', plan: 'Plan approval', blocked: 'Blocked action', review: 'Review needs you' }
export type QuestionStatus = 'pending' | 'answered' | 'expired'
export type RuleScope = 'global' | 'repo' | 'workflow'

export const ACTIVITY_KINDS = ['session', 'task', 'question', 'decision', 'build', 'github', 'git', 'error', 'manual', 'system'] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]
export type Level = 'info' | 'success' | 'warning' | 'error'
export type EntryKind = 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system' | 'result' | 'error'

export const MERGE_POLICY_LABEL = {
  allow: 'Agents merge on their own',
  ask: 'Ask me in the Inbox',
  deny: 'Never (I merge in Fleet Pilot)',
} as const
export type MergePolicy = keyof typeof MERGE_POLICY_LABEL

export interface Project {
  id: Id
  name: string
  createdAt: Millis
}

export interface Repo {
  id: Id
  projectId: Id | null
  name: string
  path: string
  /** `owner/name` on GitHub, when origin points there. */
  github: string | null
  defaultBranch: string
  createdAt: Millis
}

export interface Task {
  id: Id
  title: string
  description: string
  repoId: Id | null
  workflow: string | null
  /** The agent that works on it. A task continued in an existing session uses that session's agent. */
  agent: AgentKind
  source: TaskSource
  sourceNumber: number | null
  sourceUrl: string | null
  /** 0 low, 1 normal, 2 high, 3 urgent. */
  priority: number
  /** Manual queue order (lower first among equal priority). */
  position: number
  status: TaskStatus
  /** Continue in this existing session instead of a new one. */
  assignedSession: string | null
  sessionId: string | null
  branch: string | null
  worktree: string | null
  attempts: number
  error: string | null
  result: string | null
  createdAt: Millis
  updatedAt: Millis
  startedAt: Millis | null
  finishedAt: Millis | null
  /** Set once the coder of a workflow with a reviewer first finishes. */
  review: ReviewState | null
}

export interface TaskEvent {
  id: Id
  taskId: Id
  at: Millis
  status: TaskStatus
  note: string
}

export interface RuleRef {
  ruleId: Id
  version: number
  name: string
}

export interface Session {
  /** Also the Claude Code session id, so `--resume` works. */
  id: string
  agent: AgentKind
  /** The agent's own id for the conversation, when it isn't `id` (a Codex thread). Resuming needs it. */
  thread: string | null
  taskId: Id | null
  repoId: Id | null
  title: string
  cwd: string
  model: string
  status: SessionStatus
  startedAt: Millis
  endedAt: Millis | null
  lastActivity: Millis
  costUsd: number
  inputTokens: number
  outputTokens: number
  turns: number
  instructions: string
  rulesUsed: RuleRef[]
  pid: number | null
  error: string | null
  /** Kept at the top of the list. */
  pinned: boolean
  /** Out of the list until looked for; a new message brings it back. */
  archived: boolean
}

export interface Segment {
  id: Id
  sessionId: string
  taskId: Id | null
  label: string
  state: SegmentState
  start: Millis
  end: Millis | null
}

export interface TranscriptEntry {
  id: Id
  sessionId: string
  at: Millis
  kind: EntryKind
  tool: string | null
  text: string
  isError: boolean
}

export interface Question {
  id: Id
  sessionId: string
  taskId: Id | null
  repoId: Id | null
  kind: QuestionKind
  toolName: string
  requestId: string
  /** Raw tool input from Claude Code (needed to answer). */
  input: unknown
  context: string
  createdAt: Millis
  status: QuestionStatus
  answer: string | null
  resolvedAt: Millis | null
}

export interface ChoiceOption {
  label: string
  description: string
}
export interface Choice {
  question: string
  header: string
  multiSelect: boolean
  options: ChoiceOption[]
}

/** Structured AskUserQuestion prompts in a question's input. */
export function questionChoices(q: Pick<Question, 'input'>): Choice[] {
  const list = (q.input as { questions?: unknown[] } | null)?.questions
  if (!Array.isArray(list)) return []
  return list.map((raw) => {
    const c = (raw ?? {}) as Record<string, unknown>
    const opts = Array.isArray(c.options) ? (c.options as Record<string, unknown>[]) : []
    return {
      question: String(c.question ?? ''),
      header: String(c.header ?? ''),
      multiSelect: c.multiSelect === true,
      options: opts.map((o) => ({ label: String(o?.label ?? ''), description: String(o?.description ?? '') })),
    }
  })
}

/** One-line description of a question for lists and notifications. */
export function questionSummary(q: Pick<Question, 'kind' | 'input' | 'toolName'>): string {
  if (q.kind === 'question') return questionChoices(q)[0]?.question || 'The agent has a question'
  if (q.kind === 'plan') return 'Approve the proposed plan'
  if (q.kind === 'review') return `${q.toolName} still asks for changes`
  const input = (q.input ?? {}) as Record<string, unknown>
  const detail = ['command', 'file_path', 'url', 'pattern'].map((k) => input[k]).find((v) => typeof v === 'string') as string | undefined
  if (q.kind === 'blocked') return `Blocked ${q.toolName}: ${detail?.split('\n')[0] ?? ''}`
  return detail ? `Allow ${q.toolName}: ${detail.split('\n')[0]}` : `Allow ${q.toolName}?`
}

/** How a script's last run went. `code` is null when it was stopped (a time limit, Fleet Pilot closing). */
export interface ScriptRun {
  at: Millis
  ms: number
  code: number | null
  /** The end of what it printed. */
  output: string
}

/** A command run in a repository's folder on a schedule, like a service: rebasing branches, collecting issues… */
export interface Script {
  id: Id
  repoId: Id
  name: string
  command: string
  everyMinutes: number
  enabled: boolean
  /** When it runs next. */
  next: Millis
  running: boolean
  last: ScriptRun | null
}

/**
 * Non-stop work on a repository: its open issues and pull requests become tasks, as slots free up,
 * until it is turned off. Each kind names the workflow its tasks run (`''`: none), or is `false`: left alone.
 */
export interface NonStop {
  issues: string | false
  prs: string | false
}

/** Built-in workflows the app itself starts tasks with. */
export const WORKFLOW_PROJECT = 'project-work'
export const WORKFLOW_NEW_APP = 'new-app'
/** A triage task's verdict (see `handOn`) starts tasks in the fix and feature workflows. */
export const WORKFLOW_TRIAGE = 'issue-triage'
export const WORKFLOW_FIX = 'bug-fix'
export const WORKFLOW_FEATURE = 'feature'
/** Reviews someone's pull request: PR Watch leaves its findings to the author rather than waking it. */
export const WORKFLOW_PR_REVIEW = 'pr-review'

/** A task branch says what the work is: `bug/12-login-crash`, `feat/…`. Other workflows use `task/`. */
const BRANCH_PREFIX: Record<string, string> = {
  [WORKFLOW_FIX]: 'bug',
  [WORKFLOW_FEATURE]: 'feat',
  [WORKFLOW_NEW_APP]: 'feat',
  [WORKFLOW_TRIAGE]: 'triage',
  [WORKFLOW_PROJECT]: 'work',
  documentation: 'docs',
  maintenance: 'chore',
  testing: 'test',
  'security-review': 'security',
}

/** The branch a task works on: by its workflow, or `pr/<number>-<id>` for a pull request's. */
export const taskBranch = (id: number, slug: string, workflow: string | null, pr: number | null) =>
  pr != null ? `pr/${pr}-${id}` : `${BRANCH_PREFIX[workflow ?? ''] ?? 'task'}/${id}-${slug}`

/** A branch Fleet Pilot made for a task (see `taskBranch`; `cp/…` before 0.8), not one of yours that shares a prefix. */
export const isTaskBranch = (b: string | null | undefined) => !!b && TASK_BRANCH.test(b)
const TASK_BRANCH = new RegExp(`^(${[...new Set(Object.values(BRANCH_PREFIX))].join('|')}|task|pr|cp)/(pr-)?\\d+-`)

export interface Workflow {
  key: string
  name: string
  description: string
  /** Who does the work; null: the agent picked for the task, with the Settings defaults. */
  coder: AgentProfile | null
  /** Reviews the coder's commits before they are pushed; null: no review. */
  reviewer: AgentProfile | null
  /** Reviews that may ask for changes before the task stops and the developer decides. */
  reviewRounds: number
}

export const NO_PIPELINE: Pick<Workflow, 'coder' | 'reviewer' | 'reviewRounds'> = { coder: null, reviewer: null, reviewRounds: 3 }

export interface Rule {
  id: Id
  scope: RuleScope
  repoId: Id | null
  workflow: string | null
  name: string
  enabled: boolean
  position: number
  version: number
  body: string
  updatedAt: Millis
}

export interface RuleVersion {
  ruleId: Id
  version: number
  body: string
  note: string
  createdAt: Millis
}

/**
 * Whether an activity entry interrupts with a toast. Routine entries don't, and neither do the
 * notes about pull requests changing state (failing checks, conflicts) or an agent's build and
 * test commands passing or failing: those arrive by the dozen, and an agent fixes its own failing
 * tests. They stay in Activity and on Issues & PRs.
 */
export const interrupts = (a: Pick<Activity, 'kind' | 'level'>) => a.level !== 'info' && a.kind !== 'build' && !(a.kind === 'github' && a.level === 'warning')

export interface Activity {
  id: Id
  at: Millis
  kind: ActivityKind
  level: Level
  message: string
  sessionId: string | null
  taskId: Id | null
  repoId: Id | null
}

export interface GitAudit {
  id: Id
  at: Millis
  repoId: Id | null
  /** `app` for Fleet Pilot, `agent:<session>` for Claude. */
  actor: string
  command: string
  cwd: string
  exitCode: number | null
  output: string
}

/** One of Claude's usage windows, as Claude Code last reported it. */
export interface UsageWindow {
  /** Share of the window's allowance used, 0 to 1. */
  used: number
  resetsAt: Millis | null
  /** Claude's own verdict: `allowed`, `allowed_warning` or `rejected`. */
  status: string
}

/** Claude Code's names for the windows, in display order. Others are shown by their own name. */
const USAGE_WINDOW_LABEL: Record<string, string> = { five_hour: '5-hour session', seven_day: 'Weekly', seven_day_opus: 'Weekly, Opus', seven_day_sonnet: 'Weekly, Sonnet' }

export const usageLabel = (name: string) => USAGE_WINDOW_LABEL[name] ?? name.replace(/_/g, ' ')

/** A Claude sign-in agents can run under, with the plan and usage Claude Code reported for it. */
export interface ClaudeAccount {
  /** `default` is this computer's own Claude Code sign-in. */
  id: string
  name: string
  /** `Max 20x`, `Pro`…; null until Claude Code said. */
  plan: string | null
  email: string | null
  windows: Record<string, UsageWindow>
  /** When usage was last reported. */
  usageAt: Millis | null
  /** Claude refused work on this account; it is expected back at this time. */
  limitedUntil: Millis | null
  /** Per window, the warning level (see USAGE_WARN_AT) already announced since it last reset. */
  warned: Record<string, number>
  /** Fleet Pilot is asking Claude Code about this account right now. */
  checking: boolean
}

export const DEFAULT_ACCOUNT: ClaudeAccount = { id: 'default', name: 'This computer', plan: null, email: null, windows: {}, usageAt: null, limitedUntil: null, warned: {}, checking: false }

/** Shares of a usage window at which the developer is warned. */
export const USAGE_WARN_AT = [0.8, 0.95]
/** The warning level a share has reached; 0 below the first. */
export const usageLevel = (used: number) => USAGE_WARN_AT.filter((t) => used >= t).pop() ?? 0

export const isLimited = (a: Pick<ClaudeAccount, 'limitedUntil'>, nowMs: Millis) => a.limitedUntil != null && a.limitedUntil > nowMs

/** The account new sessions run under. */
export const activeAccount = (s: { accounts: ClaudeAccount[]; settings: Pick<Settings, 'account'> }) => s.accounts.find((a) => a.id === s.settings.account) ?? s.accounts[0]!

/** `max_20x` -> `Max 20x`. `tier` is the finer name, when Claude Code gives one. */
export const planLabel = (type: string, tier: string) => (tier || type).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) || null

/** An account's windows that have not reset yet, in display order: `[name, label, window]`. */
export function usageWindows(a: Pick<ClaudeAccount, 'windows'>, nowMs: Millis): [string, string, UsageWindow][] {
  const order = Object.keys(USAGE_WINDOW_LABEL)
  const rank = (k: string) => (order.indexOf(k) + 1 || order.length + 1)
  return Object.entries(a.windows)
    .filter(([, w]) => w.resetsAt == null || w.resetsAt > nowMs)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([k, w]) => [k, usageLabel(k), w])
}

export interface Settings {
  /** Empty = `claude` on PATH. A `.js`/`.mjs` path runs with Node (used by tests). */
  claudePath: string
  /** Empty = `codex` on PATH. */
  codexPath: string
  /** Empty = `agy` (the Antigravity CLI, which runs Gemini) on PATH. */
  geminiPath: string
  /** The agent new tasks and sessions use unless another is picked. */
  agent: AgentKind
  /** The Claude account new sessions run under (see ClaudeAccount). */
  account: string
  /** When the active account reaches its limit, carry on under another one that has room. */
  autoSwitchAccount: boolean
  maxConcurrent: number
  /** CARGO_BUILD_JOBS for agents; 0 = cargo default. */
  buildJobs: number
  model: string
  /** Claude Code permission mode. Empty defers to the developer's own Claude Code settings. */
  permissionMode: string
  effort: string
  maxBudgetUsd: number
  maxSessionMinutes: number
  stallMinutes: number
  requireApproval: boolean
  lowPriorityAgents: boolean
  /** Continue tasks and sessions that closing Fleet Pilot cut off, when it starts again. */
  resumeOnStart: boolean
  notifications: boolean
  schedulerPaused: boolean
  worktreeRoot: string
  /** Free space by itself when the worktree drive has fewer GB left than this. 0 = never. */
  freeSpaceBelowGb: number
  /** Where repositories picked from GitHub are cloned. Empty = Documents\GitHub. */
  cloneRoot: string
  /** Command prefixes (`gh pr close`) the developer chose to always allow, on top of the built-in rules. */
  extraAllow: string[]
  /** A command auto mode's classifier blocked runs anyway unless it is critical (see `isCritical`). */
  runBlocked: boolean
  /** Serve the UI to the developer's other devices (see src/main/remote.ts). */
  remoteAccess: boolean
  /** Session terminals may be used over phone access too. Only the computer itself can change this. */
  remoteTerminal: boolean
  theme: 'dark' | 'light' | 'system'
  githubRefreshMinutes: number
  mergePolicy: MergePolicy
  /** PR Watch: wake the session behind a pull request when its checks fail, it conflicts, or someone reviews it. */
  prWatch: boolean
}

/** How often PR Watch wakes a session about one pull request before it leaves the rest to the developer. */
export const PR_WATCH_WAKES = 5

export const DEFAULT_SETTINGS: Settings = {
  claudePath: '',
  codexPath: '',
  geminiPath: '',
  agent: 'claude',
  account: DEFAULT_ACCOUNT.id,
  autoSwitchAccount: false,
  maxConcurrent: 2,
  buildJobs: 0,
  model: '',
  // Agents run on their own; the git guard still blocks pushes to main and asks before destructive git.
  permissionMode: 'auto',
  effort: '',
  maxBudgetUsd: 0,
  maxSessionMinutes: 0,
  stallMinutes: 10,
  requireApproval: true,
  lowPriorityAgents: true,
  resumeOnStart: true,
  notifications: true,
  schedulerPaused: false,
  worktreeRoot: '',
  freeSpaceBelowGb: 0,
  extraAllow: [],
  runBlocked: true,
  remoteAccess: false,
  remoteTerminal: false,
  cloneRoot: '',
  theme: 'dark',
  githubRefreshMinutes: 5,
  mergePolicy: 'allow',
  prWatch: true,
}
