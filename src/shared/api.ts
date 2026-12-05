// The contract between the engine (main process) and the UI (renderer).

import type { NewAttachment } from './attachments'
import type { Issue, PrDetail, PullRequest, RemoteRepo, WriteOp } from './github'
import type {
  Activity,
  AgentKind,
  AgentProfile,
  ClaudeAccount,
  GitAudit,
  Id,
  Millis,
  NonStop,
  Project,
  Question,
  Repo,
  Rule,
  RuleScope,
  RuleVersion,
  Script,
  Segment,
  Session,
  Settings,
  Task,
  TaskEvent,
  TaskSource,
  TranscriptEntry,
  Workflow,
} from './model'

export type Loadable<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed'; error: string }

export interface Worktree {
  path: string
  head: string
  branch: string | null
  detached: boolean
  locked: boolean
  prunable: boolean
}

export interface RepoInfo {
  root: string
  remoteUrl: string | null
  github: string | null
  defaultBranch: string
  currentBranch: string | null
  branches: string[]
  worktrees: Worktree[]
  dirtyFiles: number
}

export interface GithubState {
  issues: Issue[]
  prs: PullRequest[]
  loading: boolean
  error: string | null
  fetchedAt: Millis | null
}

export interface ProcStat {
  /** Percent of one core summed over the process tree. */
  cpu: number
  memory: number
  processes: number
}

export interface ResourcePoint {
  at: Millis
  cpu: number
  mem: number
  agentsCpu: number
}

export interface Resources {
  available: boolean
  cpu: number
  memUsed: number
  memTotal: number
  cores: number
  history: ResourcePoint[]
  perSession: Record<string, ProcStat>
}

export type EnvCheck = { ok: true; detail: string } | { ok: false; detail: string } | null

export interface EnvStatus {
  claude: EnvCheck
  /** Not ok just means Codex or Gemini can't be picked; nothing else depends on them. */
  codex: EnvCheck
  gemini: EnvCheck
  gh: EnvCheck
  git: EnvCheck
}

/** The drive that holds the task worktrees. */
export interface Disk {
  free: number
  total: number
  /** Build output is being deleted from idle worktrees right now. */
  freeing: boolean
}

/** Less free space than this is worth a warning: a large build fills it within the hour. */
export const LOW_DISK_BYTES = 10 * 1024 ** 3

/** Everything the UI renders. Transcripts are fetched separately (they can be large). */
export interface AppState {
  dataDir: string
  /** The folder GitHub repositories are cloned into (the setting, or its default). */
  cloneRoot: string
  /** `owner/name` of clones in progress. */
  cloning: string[]
  settings: Settings
  env: EnvStatus
  /** Claude sign-ins with their plan and usage; the first is this computer's own. */
  accounts: ClaudeAccount[]
  projects: Project[]
  repos: Repo[]
  repoInfo: Record<Id, Loadable<RepoInfo>>
  tasks: Task[]
  deps: [Id, Id][]
  taskEvents: Record<Id, TaskEvent[]>
  /** Most recent first. */
  sessions: Session[]
  segments: Segment[]
  /** Most recent first. */
  questions: Question[]
  rules: Rule[]
  ruleVersions: Record<Id, RuleVersion[]>
  workflows: Workflow[]
  /** Most recent first. */
  activity: Activity[]
  /** Most recent first. */
  gitAudit: GitAudit[]
  github: Record<Id, GithubState>
  prDetails: Record<string, Loadable<PrDetail>>
  resources: Resources
  /** Null until first measured, or where the system cannot say. */
  disk: Disk | null
  remote: RemoteStatus
  stalled: string[]
  /** Sessions told to stop (Stop, Pause or Cancel) whose process has not exited yet. */
  stopping: string[]
  /** Messages waiting for a busy session, per session id, oldest first. Kept across restarts. */
  queued: Record<string, QueuedMessage[]>
  /** Messages that repeat, per session id. Kept across restarts. */
  repeated: Record<string, RepeatedMessage[]>
  /** Commands that run on a schedule. Kept across restarts. */
  scripts: Script[]
  /** Repositories worked on non-stop, by id. Kept across restarts. */
  nonStop: Record<Id, NonStop>
  /** GitHub writes under way. */
  githubWrites: { repoId: Id; kind: WriteOp['kind']; number: number }[]
  /** iPhone apps paired with this computer (see src/main/remote.ts). */
  devices: Device[]
  /** The code an iPhone app pairs with, while Settings shows it. */
  pairing: Pairing | null
}

/** A paired iPhone app. Its token is stored only as a hash and never sent back. */
export interface Device {
  id: string
  name: string
  pairedAt: Millis
  /** It gets notifications. */
  push: boolean
}

export interface Pairing {
  /** Six digits, good for one pairing until `expires`. */
  code: string
  expires: Millis
}

/** What the iPhone app opens when the QR code in Settings is scanned. */
export const pairingLink = (url: string, code: string) => `fleetpilot://pair?url=${encodeURIComponent(url)}&code=${code}`

/** The address and code in a scanned `pairingLink`; null for any other QR code. */
export function parsePairingLink(text: string): { url: string; code: string } | null {
  try {
    const link = new URL(text)
    const url = link.searchParams.get('url')
    const code = link.searchParams.get('code')
    return link.protocol === 'fleetpilot:' && link.host === 'pair' && url && code && /^\d{6}$/.test(code) ? { url, code } : null
  } catch {
    return null
  }
}

/** Phone access, when the `remoteAccess` setting is on. */
export interface RemoteStatus {
  /** The local port being served; 0 while off. */
  port: number
  /** This computer's Tailscale address, when Tailscale is installed and signed in. */
  url: string | null
  /** Tailscale forwards that address to Fleet Pilot (set up by the app when phone access starts). */
  served: boolean
  /** Where to switch HTTPS on for the Tailscale network, when that is what stopped the setup. */
  enableUrl: string | null
  error: string | null
}

/** A message found by searching the conversations. */
export interface SearchHit {
  session: string
  /** The transcript entry, to show it in its conversation. */
  entry: Id
  at: Millis
  /** Written by the developer, not an agent. */
  mine: boolean
  /** The part of the message around the match, on one line. */
  snippet: string
}

/** Which changes of a session's folder to show: everything its branch added to the default branch, or only what is not committed yet. */
export type ChangeScope = 'all' | 'uncommitted'

export interface Changes {
  /** What the diff is against: the default branch, or "the last commit". */
  against: string
  /** git's unified diff (see shared/diff.ts). */
  diff: string
  /** The diff was too long and is cut short. */
  truncated: boolean
}

/** Where a session's terminal opens: the folder the session works in, or the repository's own checkout. */
export type TerminalPlace = 'task' | 'project'

export interface TerminalInfo {
  id: string
  cwd: string
  /** What it has printed so far (the last part of a long run), for a page that opens it later. */
  output: string
  /** How much it had printed in all when `output` was taken: events from here on are news. */
  end: number
}

/** What a terminal printed, or `exit` once its shell has ended. */
export interface TerminalEvent {
  id: string
  data?: string
  /** How much the terminal had printed before `data`. */
  at?: number
  exit?: true
}

export interface QueuedMessage {
  id: number
  text: string
  at: Millis
}

/** A message sent to a session again and again: a recurring check, say. */
export interface RepeatedMessage {
  id: number
  text: string
  everyMinutes: number
  /** When it is due next. It is sent then, or as soon after as the session is free. */
  next: Millis
}

/** How often a message or a script may repeat: from every five minutes to once a week. */
export const REPEAT_MINUTES = { min: 5, max: 7 * 24 * 60 }

/** Most issues or pull requests one batch task takes: more would crowd the agent's context. */
export const BATCH_MAX = 50

export const prKey = (repoId: Id, number: number) => `${repoId}:${number}`

export interface NewTask {
  title: string
  description: string
  repoId: Id | null
  workflow: string | null
  priority: number
  source: TaskSource
  sourceNumber: number | null
  sourceUrl: string | null
  /** Skip the approval step. */
  approved: boolean
  dependsOn: Id[]
  /** Left out: the `agent` setting. */
  agent?: AgentKind
}

/** `always`: for a blocked action, rule prefixes to allow from now on (see shared/commands.ts). */
export type Answer = { kind: 'allow'; always?: string[] } | { kind: 'deny'; message: string } | { kind: 'choices'; answers: [string, string][] }

export type Command =
  | { type: 'addRepo'; path: string; projectId: Id | null }
  /** Clone `owner/name` (or a GitHub URL) into the clone folder, then register it. */
  | { type: 'cloneRepo'; repo: string; projectId: Id | null }
  /** Start a new app: an empty repository in the clone folder, private on GitHub when `github`, and a task that builds it. */
  | { type: 'createApp'; name: string; description: string; github: boolean; projectId: Id | null }
  | { type: 'removeRepo'; id: Id }
  | { type: 'refreshRepo'; id: Id }
  | { type: 'setRepoProject'; repoId: Id; projectId: Id | null }
  | { type: 'addProject'; name: string }
  | { type: 'deleteProject'; id: Id }
  | { type: 'removeWorktree'; repoId: Id; path: string; force: boolean }
  | { type: 'createTask'; task: NewTask }
  | { type: 'updateTask'; id: Id; title: string; description: string; workflow: string | null; priority: number; repoId: Id | null }
  | { type: 'approveTask' | 'pauseTask' | 'resumeTask' | 'cancelTask' | 'retryTask' | 'deleteTask' | 'loadTaskEvents'; id: Id }
  | { type: 'moveTask'; id: Id; toIndex: number }
  | { type: 'setPriority'; id: Id; priority: number }
  | { type: 'addDependency' | 'removeDependency'; task: Id; dependsOn: Id }
  | { type: 'assignTask'; id: Id; session: string | null }
  | { type: 'startSession'; repoId: Id | null; title: string; prompt: string; workflow: string | null; useWorktree: boolean; agent?: AgentKind }
  /** Sent now if the session is idle; queued while Claude is busy with a turn. */
  | { type: 'sendMessage'; session: string; text: string }
  /** Deliver a queued message immediately; Claude folds it into the running turn. */
  | { type: 'sendQueuedNow'; session: string; id: number }
  | { type: 'removeQueued'; session: string; id: number }
  /** From now on send `text` to the session every so often (the first time one interval from now). */
  | { type: 'repeatMessage'; session: string; text: string; everyMinutes: number }
  | { type: 'removeRepeated'; session: string; id: number }
  /** Runs `command` in the repository's folder now, then every so often. From a phone only with the terminal allowed there. */
  | { type: 'addScript'; repoId: Id; name: string; command: string; everyMinutes: number }
  | { type: 'enableScript'; id: Id; on: boolean }
  | { type: 'runScript' | 'removeScript'; id: Id }
  | { type: 'renameSession'; id: string; title: string }
  | { type: 'stopSession' | 'deleteSession'; id: string }
  /** Start a session of another agent in this session's folder, told what was said so far. A task goes with it. */
  | { type: 'handOff'; session: string; agent: AgentKind }
  /** Keep a session at the top of the list, or put it out of the list. */
  | { type: 'pinSession' | 'archiveSession'; id: string; on: boolean }
  | { type: 'answer'; questionId: Id; answer: Answer }
  | { type: 'addRule'; scope: RuleScope; repoId: Id | null; workflow: string | null; name: string; body: string }
  | { type: 'saveRule'; id: Id; name: string; enabled: boolean; body: string; note: string }
  | { type: 'deleteRule' | 'loadRuleVersions'; id: Id }
  | { type: 'importRepoRules'; repoId: Id }
  | { type: 'importRuleFile'; path: string; scope: RuleScope; repoId: Id | null; workflow: string | null }
  | { type: 'addWorkflow'; name: string; description: string }
  /** Who codes and who reviews in a workflow (see Workflow). */
  | { type: 'setWorkflowAgents'; key: string; coder: AgentProfile | null; reviewer: AgentProfile | null; reviewRounds: number }
  | { type: 'refreshGithub'; repoId: Id | null }
  | { type: 'loadPrDetail'; repoId: Id; number: number }
  | { type: 'importFromGithub'; repoId: Id; number: number; isPr: boolean; workflow: string | null; startNow: boolean }
  /** One task, started now, for many issues or pull requests of a repository, read from one file. */
  | { type: 'batchTask'; repoId: Id; numbers: number[]; isPr: boolean; workflow: string | null }
  /** Work on a repository's issues and pull requests until told to stop; both `false` stops. */
  | { type: 'setNonStop'; repoId: Id; issues: string | false; prs: string | false }
  | { type: 'githubWrite'; repoId: Id; op: WriteOp }
  /** `token` is what `claude setup-token` printed for that account. It is stored encrypted and never sent back. */
  | { type: 'addAccount'; name: string; token: string }
  /** `checkAccount` asks Claude Code for the account's plan and usage (a one-word turn on the smallest model). */
  | { type: 'removeAccount' | 'switchAccount' | 'checkAccount'; id: string }
  /** Only the given fields change. */
  | { type: 'updateSettings'; settings: Partial<Settings> }
  | { type: 'setSchedulerPaused'; paused: boolean }
  /** Delete build output (`target`, `node_modules`, …) from the worktrees of tasks no agent is working in. */
  | { type: 'freeSpace' }
  /** Show a code an iPhone app can pair with (at the computer only), or stop showing it. */
  | { type: 'startPairing' | 'cancelPairing' }
  | { type: 'removeDevice'; id: string }

/** `window.api` in the page: over HTTP to the engine (renderer/src/lib/web-api.ts), with the desktop window's native parts. */
export interface Api {
  send(cmd: Command): void
  /** The engine's state as JSON patches (shared/state-patch.ts): the first one is the whole state. */
  onState(cb: (patch: string) => void): () => void
  transcript(sessionId: string): Promise<TranscriptEntry[]>
  onTranscript(cb: (e: TranscriptEntry) => void): () => void
  /** Stores an image or file to attach and resolves with its name, which the message then carries (see shared/attachments.ts). */
  attach(a: NewAttachment): Promise<string>
  /** Where the page loads a stored image from. */
  attachmentUrl(name: string): string
  /** An attached file: shown in its folder on the computer, downloaded on a phone. */
  openAttachment(name: string): void
  /** Messages in any conversation that contain `query` (three letters or more), newest first. */
  search(query: string): Promise<SearchHit[]>
  /** What a session changed in its folder. Rejects when the folder is gone or is not a git repository. */
  changes(session: string, scope: ChangeScope): Promise<Changes>
  /** What a pull request changes, read from GitHub. */
  prDiff(repoId: Id, number: number): Promise<Changes>
  /** A shell in a session's folder (see src/main/engine/terminal.ts). It keeps running when the page closes. */
  terminal: {
    /** Starts the session's terminal in that place, or joins the one already running. */
    open(session: string, place: TerminalPlace, cols: number, rows: number): Promise<TerminalInfo>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    /** Ends the shell and whatever runs in it. */
    close(id: string): void
    onEvent(cb: (e: TerminalEvent) => void): () => void
  }
  /** Repositories the signed-in `gh` account can reach. Rejects when gh is missing or signed out. */
  githubRepos(): Promise<RemoteRepo[]>
  pickFolder(title?: string): Promise<string | null>
  pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null>
  openPath(path: string): void
  openExternal(url: string): void
  copy(text: string): void
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    isMaximized(): Promise<boolean>
    onMaximized(cb: (maximized: boolean) => void): () => void
  }
}
