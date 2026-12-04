// Pure logic: queue ordering, dependencies, duplicates, transitions, rule composition, prompts.
// No I/O here, so everything is unit-tested in tests/core.test.ts.

import { withoutImages } from '../../shared/attachments'
import type { Check, Issue, PrNote, PullRequest } from '../../shared/github'
import { checkLabel, checkState, checkUrl, hasConflicts, summarizeChecks } from '../../shared/github'
import type { Id, Repo, Task, TaskSource, TaskStatus, TranscriptEntry } from '../../shared/model'
import { isTerminal, WORKFLOW_FEATURE, WORKFLOW_FIX, WORKFLOW_TRIAGE } from '../../shared/model'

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

/** How long non-stop work leaves an item alone after a task on it ended, even when it changed since. */
export const NONSTOP_COOLDOWN = 30 * 60_000

/** An open issue or pull request, as non-stop work sees it. */
export interface Candidate {
  number: number
  isPr: boolean
  updatedAt: string
}

/**
 * What non-stop work takes on next in one repository, at most `count`. It skips what a task is on,
 * and what a task already finished unless it changed on GitHub since (and the cooldown passed), so
 * a pull request waiting for a person is not worked on again and again. A failed task gets one
 * more try after the cooldown; a second failure waits for a change too. Newest and oldest take
 * turns, pull requests and issues too: new ones are picked up soon, and the backlog still clears.
 */
export function nextUp(items: Candidate[], tasks: Task[], repoId: Id, nowMs: number, count: number): Candidate[] {
  const due = items.filter((x) => {
    const mine = tasks.filter((t) => t.repoId === repoId && t.source === (x.isPr ? 'pr' : 'issue') && t.sourceNumber === x.number)
    if (mine.some((t) => !isTerminal(t.status))) return false
    const ended = (t: Task) => t.finishedAt ?? t.updatedAt
    const last = Math.max(0, ...mine.map(ended))
    const changed = Date.parse(x.updatedAt)
    // A failure is often the machine's (a full disk, a restart), not the item's: one more try.
    const failures = mine.filter((t) => t.status === 'failed' && ended(t) > changed).length
    const retry = failures === 1 && mine.find((t) => ended(t) === last)?.status === 'failed'
    return !mine.length || (nowMs - last > NONSTOP_COOLDOWN && (changed > last || retry))
  })
  const newest = (isPr: boolean) => due.filter((x) => x.isPr === isPr).sort((a, b) => b.number - a.number)
  const lanes = [newest(true), newest(false), newest(true).reverse(), newest(false).reverse()]
  const out: Candidate[] = []
  for (let i = 0; out.length < Math.min(count, due.length); i++) {
    const next = lanes[i % lanes.length]!.find((x) => !out.includes(x))
    if (next) out.push(next)
  }
  return out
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

/** How a triage reply names the issues ready for work, and the workflow each line hands them to (see `handOn`). */
const HAND_ON: [string, string][] = [['FIX:', WORKFLOW_FIX], ['FEATURE:', WORKFLOW_FEATURE]]

/** First message of a task session. Neutral on purpose: *how* to work comes from the rules. */
/** `reviewer`: who reviews the commits before they are pushed, when the task's workflow has one. */
export function taskMessage(task: Task, repo: Repo | null, branch: string | null, cwd: string, previousError: string | null, reviewer: string | null = null): string {
  let m = `# Task: ${task.title}\n\n`
  if (repo) m += `- Repository: ${repo.name}${repo.github ? ` (github.com/${repo.github})` : ''}\n`
  m += `- Working directory: \`${cwd}\`${branch ? ` (isolated git worktree on branch \`${branch}\`)` : ''}\n`
  if (task.sourceNumber != null && task.source !== 'manual') {
    m += `- GitHub ${task.source === 'pr' ? 'pull request' : 'issue'} #${task.sourceNumber}${task.sourceUrl ? `: ${task.sourceUrl}` : ''}\n`
  }
  if (task.description.trim()) m += `\n## ${task.source === 'manual' ? 'Instructions' : 'Description'}\n\n${task.description.trim()}\n`
  if (previousError?.trim()) m += `\n## Previous attempt\n\nA previous attempt at this task failed with:\n\n\`\`\`\n${previousError.trim()}\n\`\`\`\n`
  if (reviewer) m += `\n## Review\n\n${reviewer} reviews your work before it leaves this computer. Commit it on the branch, but do not push, open a pull request or merge yet: you will be told when the review has passed.\n`
  if (task.workflow === WORKFLOW_TRIAGE) m += `\n## Hand-off\n\nEnd your reply with two lines that name the issues clear enough to work on now: bugs on \`FIX: #12 #15\` and feature requests on \`FEATURE: #20\`, with \`none\` where there are none. Each one named gets its own task.\n`
  return m
}

/** The issues a triage reply hands on, per workflow: from its last `FIX:` and `FEATURE:` lines. */
export function handOn(reply: string | null): [string, number[]][] {
  const lines = (reply ?? '').split('\n').reverse().map((l) => l.replace(/^[^A-Za-z]+/, '').toUpperCase())
  return HAND_ON.map(([tag, workflow]) => {
    const line = lines.find((l) => l.startsWith(tag)) ?? ''
    return [workflow, [...new Set([...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))]]
  })
}

/** How much of each description a digest keeps. */
const DIGEST_BODY = 800

/**
 * Many issues or pull requests in one Markdown file, so one agent works through them in one pass
 * instead of a session (and a round of GitHub calls) each.
 */
export function digest(repo: string, items: (Issue | PullRequest)[]): string {
  const entry = (x: Issue | PullRequest) => {
    const facts = [x.author && `by @${x.author.login}`, `updated ${x.updatedAt.slice(0, 10)}`, x.labels.length > 0 && `labels: ${x.labels.map((l) => l.name).join(', ')}`]
    if ('headRefName' in x) {
      const c = summarizeChecks(x.statusCheckRollup)
      const checks = Object.entries(c).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ')
      facts.push(
        `${x.headRefName} → ${x.baseRefName}`,
        x.isDraft && 'draft',
        !x.partial && `checks: ${checks || 'none'}`,
        hasConflicts(x) && 'has conflicts',
        x.reviewDecision && `review: ${x.reviewDecision.toLowerCase().replace(/_/g, ' ')}`,
        !x.partial && `+${x.additions} −${x.deletions} in ${x.changedFiles} files`,
      )
    }
    const body = x.body?.trim() ? truncate(x.body.trim(), DIGEST_BODY) : 'partial' in x && x.partial ? '(description not loaded)' : '(no description)'
    return `## #${x.number} ${x.title}\n\n${x.url}\n${facts.filter(Boolean).join(' · ')}\n\n${body}\n`
  }
  const kind = `${items.some((x) => 'headRefName' in x) ? 'pull request' : 'issue'}${items.length === 1 ? '' : 's'}`
  return `# ${items.length} ${kind} in ${repo}\n\n${items.map(entry).join('\n')}`
}

/** The instructions of a task that works through a digest (see `digest`). `what`: `12 issues`. */
export const batchMessage = (what: string, file: string) =>
  `All ${what} are in one file, so you can work through them in one pass instead of one session each:\n\n\`${file}\`\n\nRead it first, and open an item on GitHub only when the file lacks what you need. Group duplicates and related items and handle each group together, as the workflow directives say. Finish with what you did for each item, and what is left for the developer.`

/** The last line a reviewer ends with when nothing has to change. */
export const APPROVED = 'APPROVED'

/** What the reviewing agent is asked, each round. `base`: what the branch is compared with. */
export function reviewMessage(base: string, round: number, rounds: number): string {
  const what = round === 1 ? 'the commits on this branch' : 'the commits on this branch again: the author has answered your last findings with new commits'
  return [
    `Review ${what} (round ${round} of ${rounds}). See them with \`git log ${base}..HEAD\` and \`git diff ${base}...HEAD\`.`,
    'Look for bugs, regressions, security problems, missing error handling and missing tests. Do not change any files: only review.',
    'List the findings that must change, most severe first, each with its file and line and why it matters. Leave out style preferences.',
    `End your reply with a last line that is exactly \`${APPROVED}\` when nothing has to change, or \`CHANGES REQUESTED\` otherwise.`,
  ].join('\n\n')
}

/** Whether a reviewer's reply approves: its last line says so and nothing else. */
export function approves(reply: string | null): boolean {
  const last = (reply ?? '').trim().split('\n').pop() ?? ''
  return last.replace(/[^A-Za-z ]/g, '').trim().toUpperCase() === APPROVED
}

/** The reviewer's findings, for the coder, without the verdict line. */
export const fixMessage = (reviewer: string, findings: string, round: number, rounds: number) =>
  `${reviewer} reviewed your commits (round ${round} of ${rounds}) and asks for changes:\n\n${findings.trim().replace(/\n*[^A-Za-z\n]*CHANGES REQUESTED[^A-Za-z\n]*$/i, '')}\n\nFix what is right and commit. Where you disagree, say why in your reply. Do not push yet: the review runs again.`

/** The review passed: the coder finishes the task as its workflow says. */
export const shipMessage = (reviewer: string, overruled = false) =>
  `${overruled ? `${reviewer} still had findings, and the developer decided to ship your changes as they are.` : `${reviewer} approved your changes.`} Now finish the task: push the branch, open or update its pull request, wait for the checks and fix any that fail, then land it as the workflow directives say.`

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

/** How much of a conversation goes along when another agent takes the work over, in all and per message. */
const HANDOFF_BUDGET = 16_000
const HANDOFF_EACH = 3_000

/**
 * What an agent that takes over a session is told: the first request in full, then as much of the
 * latest exchange as fits. Tool calls and images are left out: the folder holds the work itself.
 */
export function handoffMessage(entries: Pick<TranscriptEntry, 'kind' | 'text'>[], from: string): string {
  const said = entries
    .filter((e) => e.kind === 'user' || e.kind === 'assistant')
    .map((e) => ({ who: e.kind === 'user' ? 'Developer' : from, text: truncate(withoutImages(e.text).trim(), HANDOFF_EACH) }))
    .filter((m) => m.text)
  const [first, ...rest] = said
  const recent: typeof said = []
  let room = HANDOFF_BUDGET - (first?.text.length ?? 0)
  for (const m of rest.reverse()) {
    if (m.text.length > room) break
    room -= m.text.length
    recent.unshift(m)
  }
  const skipped = rest.length - recent.length
  const quote = (m: (typeof said)[number]) => `**${m.who}:**\n${m.text}`
  return [
    `You are taking over this work from ${from}, another coding agent, in the same folder. This is what was said so far.`,
    ...(first ? [quote(first)] : []),
    ...(skipped ? [`(${skipped === 1 ? 'One message is' : `${skipped} messages are`} left out here.)`] : []),
    ...recent.map(quote),
    'Carry on from here. Look at the state of the folder first (`git status`, `git log`): the work done so far is there.',
  ].join('\n\n')
}

// ----- PR Watch ---------------------------------------------------------------------------

/** What PR Watch last saw of a pull request, so only a change wakes its session, and only once. */
export interface PrWatchMark {
  /** Failing check runs, by name and link: a new push or a re-run fails as a new one. */
  failed: string[]
  conflict: boolean
  /** The newest comment or review already told (ms). */
  seen: number
  /** The pull request's `updatedAt` when its comments were last read: they are read again only when it moves. */
  updatedAt: string
  wakes: number
}

export interface PrWatchChange {
  /** Every failing check, when one of them is new. */
  failing: Check[]
  /** It started to conflict with its base branch. */
  conflict: boolean
  notes: PrNote[]
}

const checkId = (c: Check) => `${checkLabel(c)} ${checkUrl(c) ?? ''}`

/**
 * Compares a pull request with what was seen of it last time. `notes` is null when its comments
 * were not read this time. Checks or mergeability GitHub does not know yet keep the last answer.
 */
export function watchPr(pr: PullRequest, notes: PrNote[] | null, mark: PrWatchMark): { mark: PrWatchMark; change: PrWatchChange | null } {
  const failing = pr.statusCheckRollup?.filter((c) => checkState(c) === 'failed') ?? null
  const failed = failing?.map(checkId) ?? mark.failed
  const mergeable = pr.mergeable?.toUpperCase()
  const conflict = mergeable === 'CONFLICTING' || mergeable === 'MERGEABLE' ? mergeable === 'CONFLICTING' : mark.conflict
  const fresh = (notes ?? []).filter((n) => Date.parse(n.at) > mark.seen)
  const next = { ...mark, failed, conflict, seen: Math.max(mark.seen, ...fresh.map((n) => Date.parse(n.at))), updatedAt: notes ? pr.updatedAt : mark.updatedAt }
  const newFailure = failed.some((id) => !mark.failed.includes(id))
  const newConflict = conflict && !mark.conflict
  const change = newFailure || newConflict || fresh.length ? { failing: newFailure ? failing! : [], conflict: newConflict, notes: fresh } : null
  return { mark: next, change }
}

const count = (n: number, one: string, many = `${one}s`) => `${n === 1 ? 'a' : n} ${n === 1 ? one : many}`
const authors = (notes: PrNote[]) => [...new Set(notes.map((n) => `@${n.author}`))].join(', ')

/** One line for the activity feed: "1 failing check (test), a merge conflict, 2 new comments (@ana)". */
export const prWatchSummary = (c: PrWatchChange) =>
  [
    c.failing.length ? `${count(c.failing.length, 'failing check')} (${c.failing.map(checkLabel).join(', ')})` : '',
    c.conflict ? 'a merge conflict' : '',
    c.notes.length ? `${count(c.notes.length, 'new review or comment', 'new reviews and comments')} (${authors(c.notes)})` : '',
  ].filter(Boolean).join(', ')

const NOTES_SHOWN = 6
const REVIEW_STATE: Record<string, string> = { CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed' }

/** What a session woken by PR Watch is told: what changed, with names and links, and what to do. */
export function prWatchMessage(pr: PullRequest, c: PrWatchChange): string {
  const parts = [`PR Watch: your pull request #${pr.number} (${pr.title}) changed since your last turn. ${pr.url}`]
  if (c.failing.length) parts.push(['Failing checks:', ...c.failing.map((x) => `- ${checkLabel(x)}${checkUrl(x) ? `: ${checkUrl(x)}` : ''}`)].join('\n'))
  if (c.conflict) parts.push(`It now conflicts with \`${pr.baseRefName}\`: bring \`${pr.headRefName}\` up to date with it and resolve the conflicts.`)
  if (c.notes.length) {
    const shown = c.notes.slice(-NOTES_SHOWN)
    const more = c.notes.length - shown.length
    parts.push(
      [
        'New reviews and comments:',
        ...(more ? [`- (${more} earlier ones are left out; read them on the pull request)`] : []),
        ...shown.map((n) => `- @${n.author}${n.review ? ` ${REVIEW_STATE[n.review] ?? n.review.toLowerCase().replace(/_/g, ' ')}` : ''}: "${truncate(n.body.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim(), 240)}" ${n.url}`),
      ].join('\n'),
    )
  }
  parts.push(`Look into it, fix what is yours to fix on \`${pr.headRefName}\`, push, and wait for the checks. Answer review comments on the pull request when they need a reply. If something needs the developer instead, say so and stop.`)
  return parts.join('\n\n')
}
