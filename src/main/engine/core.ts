// Pure logic: queue ordering, dependencies, duplicates, transitions, rule composition, prompts.
// No I/O here, so everything is unit-tested in tests/core.test.ts.

import type { Id, Repo, Task, TaskSource, TaskStatus } from '../../shared/model'
import { isTerminal } from '../../shared/model'

export const now = () => Date.now()

/** `Fix login crash!` -> `fix-login-crash` (git-safe). */
export function slugify(text: string, maxLen: number): string {
  let out = ''
  for (const ch of text) {
    if (/[A-Za-z0-9]/.test(ch)) out += ch.toLowerCase()
    else if (out && !out.endsWith('-')) out += '-'
    if (out.length >= maxLen) break
  }
  out = out.replace(/^-+|-+$/g, '')
  return out || 'task'
}

export function truncate(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}

// ----- queue ------------------------------------------------------------------------------

/** Higher priority first, then manual position, then age. */
export function queueOrder(a: Task, b: Task): number {
  return b.priority - a.priority || a.position - b.position || a.createdAt - b.createdAt || a.id - b.id
}

/** Unfinished dependencies of `taskId`. `deps` holds `[task, dependsOn]` pairs. */
export function openDependencies(taskId: Id, deps: [Id, Id][], tasks: Task[]): Id[] {
  const status = new Map(tasks.map((t) => [t.id, t.status]))
  return deps.filter(([t, d]) => t === taskId && status.get(d) !== 'completed').map(([, d]) => d)
}

/** Next task to start, or null when nothing is runnable or there is no free slot. */
export function nextRunnable(tasks: Task[], deps: [Id, Id][], running: number, maxConcurrent: number, busySessions: Set<string>): Task | null {
  if (running >= maxConcurrent) return null
  const candidates = tasks
    .filter((t) => t.status === 'queued')
    .filter((t) => !t.assignedSession || !busySessions.has(t.assignedSession))
    .filter((t) => openDependencies(t.id, deps, tasks).length === 0)
    .sort(queueOrder)
  return candidates[0] ?? null
}

/** True if adding `task -> dependsOn` would create a cycle (including self-dependency). */
export function wouldCycle(deps: [Id, Id][], task: Id, dependsOn: Id): boolean {
  if (task === dependsOn) return true
  const stack = [dependsOn]
  const seen = new Set<Id>()
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === task) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const [t, d] of deps) if (t === cur) stack.push(d)
  }
  return false
}

/** An unfinished task already tracking the same issue/PR in the same repo. */
export function findDuplicate(tasks: Task[], repoId: Id | null, source: TaskSource, number: number | null): Task | null {
  if (source === 'manual' || number == null) return null
  return tasks.find((t) => !isTerminal(t.status) && t.repoId === repoId && t.source === source && t.sourceNumber === number) ?? null
}

const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  draft: ['queued', 'cancelled'],
  queued: ['running', 'paused', 'cancelled', 'draft'],
  running: ['blocked', 'paused', 'completed', 'failed', 'cancelled', 'queued'],
  blocked: ['running', 'paused', 'failed', 'cancelled', 'completed'],
  paused: ['queued', 'cancelled'],
  completed: ['queued', 'draft'],
  failed: ['queued', 'draft'],
  cancelled: ['queued', 'draft'],
}

export const canTransition = (from: TaskStatus, to: TaskStatus) => from !== to && TRANSITIONS[from].includes(to)

/** Moves `id` to `newIndex` in `order` and returns the `[id, position]` pairs that changed. */
export function reorder(order: [Id, number][], id: Id, newIndex: number): [Id, number][] {
  const ids = order.map(([i]) => i)
  const cur = ids.indexOf(id)
  if (cur < 0) return []
  ids.splice(cur, 1)
  ids.splice(Math.min(newIndex, ids.length), 0, id)
  const old = new Map(order)
  return ids.map((i, idx): [Id, number] => [i, (idx + 1) * 10]).filter(([i, p]) => old.get(i) !== p)
}

export { applicableRules, compose, render, templateVars, VARIABLES, type Vars } from '../../shared/rules'

/** First message of a task session. Neutral on purpose: *how* to work comes from the rules. */
export function taskMessage(task: Task, repo: Repo | null, branch: string | null, cwd: string, previousError: string | null): string {
  let m = `# Task: ${task.title}\n\n`
  if (repo) m += `- Repository: ${repo.name}${repo.github ? ` (github.com/${repo.github})` : ''}\n`
  m += `- Working directory: \`${cwd}\`${branch ? ` (isolated git worktree on branch \`${branch}\`)` : ''}\n`
  if (task.sourceNumber != null && task.source !== 'manual') {
    m += `- GitHub ${task.source === 'pr' ? 'pull request' : 'issue'} #${task.sourceNumber}${task.sourceUrl ? `: ${task.sourceUrl}` : ''}\n`
  }
  if (task.description.trim()) m += `\n## ${task.source === 'manual' ? 'Instructions' : 'Description'}\n\n${task.description.trim()}\n`
  if (previousError?.trim()) m += `\n## Previous attempt\n\nA previous attempt at this task failed with:\n\n\`\`\`\n${previousError.trim()}\n\`\`\`\n`
  return m
}

/** Shell commands whose result is worth a "build result" activity entry. */
export function isBuildCommand(cmd: string): boolean {
  const patterns = ['cargo build', 'cargo test', 'cargo check', 'cargo clippy', 'cargo nextest', 'npm run build', 'npm test', 'npm run test', 'pnpm build', 'pnpm test', 'pnpm run build', 'pnpm run test', 'yarn build', 'yarn test', 'go build', 'go test', 'pytest', 'dotnet build', 'dotnet test', 'gradle', 'mvn ', 'make ', 'nx run', 'vitest']
  return patterns.some((p) => cmd.includes(p))
}

/** When a Claude limit lifts, for messages: "resets Tue 09:00". */
export const resetText = (ms: number | null) =>
  ms ? `resets ${new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}` : 'reset time unknown'

export const isMergeCommand = (cmd: string) => cmd.includes('gh pr merge')

/**
 * GitHub repositories (`owner/name`) a command passes to `gh` with `--repo` or `-R`, written out or
 * through a shell variable (`R=owner/name; gh pr merge 7 --repo "$R"`).
 */
export function commandRepos(cmd: string): string[] {
  const slug = String.raw`[\w.-]+/[\w.-]+`
  const vars = new Map(Array.from(cmd.matchAll(new RegExp(String.raw`\b(\w+)=["']?(${slug})`, 'g')), (m) => [m[1]!, m[2]!]))
  const named = Array.from(cmd.matchAll(new RegExp(String.raw`(?:--repo|-R)[ =]["']?(?:\$\{?(\w+)|(${slug}))`, 'g')), (m) => m[2] ?? vars.get(m[1]!))
  return [...new Set(named.filter((r) => r != null))]
}

/** What to tell the developer about pull requests an agent merged in one repository. */
export function mergeNotice(repo: string, prs: { number: number; title: string }[]): { title: string; body: string } {
  if (prs.length === 1) return { title: `Merged ${repo}#${prs[0]!.number}`, body: prs[0]!.title }
  return { title: `Merged ${prs.length} pull requests in ${repo}`, body: prs.map((p) => `#${p.number}`).join(', ') }
}

/** True when a shell command is a git or gh invocation worth auditing. */
export function isGitCommand(cmd: string): boolean {
  return cmd
    .split(/[&;|\n]/)
    .map((p) => p.trim())
    .some((p) => p.startsWith('git ') || p.startsWith('gh ') || p === 'git')
}
