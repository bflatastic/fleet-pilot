import { describe, expect, it } from 'vitest'

import {
  applicableRules,
  approves,
  batchMessage,
  canTransition,
  commandRepos,
  compose,
  digest,
  findDuplicate,
  fixMessage,
  isBuildCommand,
  isGitCommand,
  mergeNotice,
  nextRunnable,
  nextUp,
  NONSTOP_COOLDOWN,
  openDependencies,
  prWatchMessage,
  prWatchSummary,
  type PrWatchMark,
  render,
  reorder,
  slugify,
  taskMessage,
  templateVars,
  handOn,
  handoffMessage,
  truncate,
  VARIABLES,
  watchPr,
  wouldCycle,
} from '../src/main/engine/core'
import type { PrNote, PullRequest } from '../src/shared/github'
import { describeWriteOp, summarizeChecks, toPrNotes, writeOpArgs } from '../src/shared/github'
import type { Repo, Rule, Task, TaskStatus } from '../src/shared/model'
import { nonStopSessions, questionChoices, questionSummary } from '../src/shared/model'
import type { Session } from '../src/shared/model'

function task(id: number, status: TaskStatus, priority = 1, position = id * 10): Task {
  return {
    id, title: `t${id}`, description: '', repoId: 1, workflow: null, source: 'manual', sourceNumber: null, sourceUrl: null, priority, position, status,
    assignedSession: null, sessionId: null, branch: null, worktree: null, attempts: 0, error: null, result: null, createdAt: id, updatedAt: id, startedAt: null, finishedAt: null, agent: 'claude', review: null,
  }
}

describe('nonStopSessions', () => {
  it("picks running sessions of non-stop repos' issue and PR tasks, not manual tasks, other repos or finished sessions", () => {
    const t = (id: number, repoId: number, source: Task['source']) => ({ ...task(id, 'running'), repoId, source })
    const tasks = [t(1, 1, 'issue'), t(2, 1, 'pr'), t(3, 1, 'manual'), t(4, 2, 'issue'), t(5, 1, 'pr')]
    const session = (id: string, taskId: number | null, status: Session['status']) => ({ id, taskId, status }) as Session
    const sessions = [session('a', 1, 'working'), session('b', 2, 'waiting'), session('c', 3, 'working'), session('d', 4, 'working'), session('e', 5, 'ended'), session('f', null, 'working')]
    expect(nonStopSessions({ tasks, sessions, nonStop: { 1: {} } }).map((x) => x.id)).toEqual(['a', 'b'])
    expect(nonStopSessions({ tasks, sessions, nonStop: {} })).toEqual([])
  })
})

describe('text helpers', () => {
  it('tells an agent that takes over what was said: the first request, then the latest that fits', () => {
    const say = (kind: 'user' | 'assistant' | 'tool_use', text: string) => ({ kind, text })
    const short = handoffMessage([say('user', 'Fix the login\n\n![image](attachment:' + 'ab'.repeat(16) + '.png)'), say('tool_use', 'Bash: npm test'), say('assistant', 'Done, tests pass.')], 'Claude')
    expect(short).toBe(
      'You are taking over this work from Claude, another coding agent, in the same folder. This is what was said so far.\n\n**Developer:**\nFix the login\n\n**Claude:**\nDone, tests pass.\n\nCarry on from here. Look at the state of the folder first (`git status`, `git log`): the work done so far is there.',
    )
    // A long conversation keeps its first request and its end; the middle is counted, not quoted.
    const long = handoffMessage([say('user', 'The first request'), ...Array.from({ length: 12 }, (_, i) => say(i % 2 ? 'user' : 'assistant', `message ${i} ${'x'.repeat(2500)}`))], 'Codex')
    expect(long).toContain('**Developer:**\nThe first request')
    expect(long).toContain('message 11 ')
    expect(long).not.toContain('message 0 ')
    expect(long).toMatch(/\(\d+ messages are left out here\.\)/)
    expect(long.length).toBeLessThan(17_000)
    expect(handoffMessage([], 'Claude')).toMatch(/^You are taking over[^]*Carry on from here/)
  })
  it('slugifies', () => {
    expect(slugify('Fix login crash!', 40)).toBe('fix-login-crash')
    expect(slugify('  ##  ', 40)).toBe('task')
    expect(slugify('abcdefghij', 4)).toBe('abcd')
  })
  it('truncates on characters', () => {
    expect(truncate('héllo', 2)).toBe('hé…')
    expect(truncate('hi', 5)).toBe('hi')
  })
})

describe('queue', () => {
  it('picks highest priority then position', () => {
    const tasks = [task(1, 'queued', 1, 10), task(2, 'queued', 2, 30), task(3, 'queued', 2, 20), task(4, 'draft', 3, 0)]
    expect(nextRunnable(tasks, [], 0, 2, new Set())?.id).toBe(3)
  })
  it('respects the concurrency limit', () => {
    expect(nextRunnable([task(1, 'queued')], [], 2, 2, new Set())).toBeNull()
  })
  it('waits for dependencies', () => {
    const deps: [number, number][] = [[1, 2]]
    expect(nextRunnable([task(1, 'queued', 3), task(2, 'running')], deps, 0, 2, new Set())).toBeNull()
    expect(openDependencies(1, deps, [task(1, 'queued'), task(2, 'running')])).toEqual([2])
    expect(nextRunnable([task(1, 'queued', 3), task(2, 'completed')], deps, 0, 2, new Set())?.id).toBe(1)
  })
  it('holds tasks pinned to a busy session', () => {
    const t = { ...task(1, 'queued'), assignedSession: 's1' }
    expect(nextRunnable([t], [], 0, 2, new Set(['s1']))).toBeNull()
    expect(nextRunnable([t], [], 0, 2, new Set())).not.toBeNull()
  })
  it('detects cycles', () => {
    const deps: [number, number][] = [[1, 2], [2, 3]]
    expect(wouldCycle(deps, 3, 1)).toBe(true)
    expect(wouldCycle(deps, 1, 1)).toBe(true)
    expect(wouldCycle(deps, 1, 3)).toBe(false)
  })
  it('finds duplicates only among unfinished tasks', () => {
    const a = { ...task(1, 'queued'), source: 'issue' as const, sourceNumber: 7 }
    expect(findDuplicate([a], 1, 'issue', 7)?.id).toBe(1)
    expect(findDuplicate([a], 2, 'issue', 7)).toBeNull()
    expect(findDuplicate([a], 1, 'pr', 7)).toBeNull()
    expect(findDuplicate([{ ...a, status: 'completed' }], 1, 'issue', 7)).toBeNull()
  })
  it('validates transitions', () => {
    expect(canTransition('draft', 'queued')).toBe(true)
    expect(canTransition('draft', 'running')).toBe(false)
    expect(canTransition('failed', 'queued')).toBe(true)
    expect(canTransition('completed', 'running')).toBe(false)
  })
  it('reorders and renumbers', () => {
    const order: [number, number][] = [[1, 10], [2, 20], [3, 30]]
    expect(reorder(order, 3, 0)).toEqual([[3, 10], [1, 20], [2, 30]])
    expect(reorder(order, 9, 0)).toEqual([])
    expect(reorder(order, 1, 0)).toEqual([])
  })
})

describe('rules', () => {
  const rule = (id: number, scope: Rule['scope'], repoId: number | null, workflow: string | null, body: string): Rule => ({
    id, scope, repoId, workflow, name: `r${id}`, enabled: true, position: id, version: 2, body, updatedAt: 0,
  })
  it('renders known variables and keeps unknown ones', () => {
    expect(render('in {{ repo }} {{nope}} {{', { repo: 'shop' })).toBe('in shop {{nope}} {{')
  })
  it('filters and orders by scope', () => {
    const rules = [rule(1, 'workflow', null, 'bug-fix', 'w'), rule(2, 'repo', 5, null, 'r5'), rule(3, 'repo', 6, null, 'r6'), rule(4, 'global', null, null, 'g'), rule(5, 'global', null, null, '  ')]
    expect(applicableRules(rules, 5, 'bug-fix').map((r) => r.id)).toEqual([4, 2, 1])
    expect(applicableRules(rules, null, null).map((r) => r.id)).toEqual([4])
  })
  it('composes and records versions', () => {
    const c = compose([rule(4, 'global', null, null, 'Hello {{repo}}')], { repo: 'x' })
    expect(c.text).toContain('## Global rules')
    expect(c.text).toContain('Hello x')
    expect(c.used).toEqual([{ ruleId: 4, version: 2, name: 'r4' }])
    expect(compose([], {})).toEqual({ text: '', used: [] })
  })
  it('builds a neutral task message with every template variable', () => {
    const t = { ...task(1, 'queued'), title: '#12 Crash', source: 'issue' as const, sourceNumber: 12, sourceUrl: 'https://github.com/a/b/issues/12', description: 'Steps' }
    const repo: Repo = { id: 1, projectId: null, name: 'b', path: 'C:/b', github: 'a/b', defaultBranch: 'main', createdAt: 0 }
    const m = taskMessage(t, repo, 'cp/1-crash', 'C:/wt/1', 'boom')
    expect(m).toContain('GitHub issue #12: https://github.com/a/b/issues/12')
    expect(m).toContain('branch `cp/1-crash`')
    expect(m).toContain('boom')
    const vars = templateVars(t, repo, 'cp/1-crash', 'C:/wt/1', 'bug-fix')
    expect(VARIABLES.every(([k]) => k in vars)).toBe(true)
    expect(vars['task.number']).toBe('12')
    expect(m).not.toContain('## Hand-off')
    expect(taskMessage({ ...t, workflow: 'issue-triage' }, repo, null, 'C:/b', null)).toContain('## Hand-off')
  })
  it('reads which issues a triage hands on, bugs to be fixed and feature requests to be built', () => {
    expect(handOn('Three are clear.\n\nFIX: #12 #15\nFEATURE: #20')).toEqual([['bug-fix', [12, 15]], ['feature', [20]]])
    expect(handOn('#3 needs info.\n\n**Fix: #4, #4 and #9**\n- feature: none\n\nThat is all.')).toEqual([['bug-fix', [4, 9]], ['feature', []]])
    expect(handOn('FIX: #1\n\nFIX: none')).toEqual([['bug-fix', []], ['feature', []]])
    expect(handOn('Fixed #3 already. Featured #4.')).toEqual([['bug-fix', []], ['feature', []]])
    expect(handOn(null)).toEqual([['bug-fix', []], ['feature', []]])
  })
  it('classifies shell commands', () => {
    expect(isBuildCommand('cargo test -p x')).toBe(true)
    expect(isBuildCommand('git status')).toBe(false)
  })
  it('names the repository and pull requests of an agent merge', () => {
    // The shapes agents really write: a loop, a shell variable, a path that is not a repository.
    expect(commandRepos('cd "C:/Users/x/worktrees/libs/3"; for n in 4201 4204; do gh pr merge $n --repo acme/libs --merge 2>&1; done')).toEqual(['acme/libs'])
    expect(commandRepos('cd /tmp 2>/dev/null; R=acme/tools; M="C:/Users/x"; gh pr merge 7 --repo "$R" && gh pr view 7 -R ${R}')).toEqual(['acme/tools'])
    expect(commandRepos("gh pr merge 1 -R 'a/b.c' && gh pr merge 2 --repo=d/e")).toEqual(['a/b.c', 'd/e'])
    expect(commandRepos('gh pr merge 7 --squash')).toEqual([])
    expect(commandRepos('gh pr merge 7 --repo $UNSET')).toEqual([])
    expect(mergeNotice('acme/libs', [{ number: 4201, title: 'Fix the ruler corner' }])).toEqual({ title: 'Merged acme/libs#4201', body: 'Fix the ruler corner' })
    expect(mergeNotice('a/b', [{ number: 1, title: 'x' }, { number: 2, title: 'y' }])).toEqual({ title: 'Merged 2 pull requests in a/b', body: '#1, #2' })
    expect(isGitCommand('cd x && git push origin cp/1')).toBe(true)
    expect(isGitCommand('echo gitlab')).toBe(false)
  })
})

describe('shared helpers', () => {
  it('parses AskUserQuestion choices', () => {
    const q = { kind: 'question' as const, toolName: 'AskUserQuestion', input: { questions: [{ question: 'Color?', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }] }] } }
    expect(questionChoices(q)[0].options[1].label).toBe('Blue')
    expect(questionSummary(q)).toBe('Color?')
    expect(questionSummary({ kind: 'permission', toolName: 'Bash', input: { command: 'git push\nmore' } })).toBe('Allow Bash: git push')
  })
  it('summarizes checks and builds gh write args', () => {
    expect(summarizeChecks([{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }, { state: 'PENDING' }])).toEqual({ passed: 1, failed: 1, pending: 1 })
    expect(writeOpArgs({ kind: 'merge', number: 7, method: 'squash', deleteBranch: true }, 'a/b')).toEqual(['pr', 'merge', '7', '--squash', '--delete-branch', '--repo', 'a/b'])
    expect(writeOpArgs({ kind: 'closeIssue', number: 3, comment: '' }, 'a/b')).toEqual(['issue', 'close', '3', '--repo', 'a/b'])
    expect(describeWriteOp({ kind: 'approve', number: 2, body: '' })).toBe('Approve PR #2')
  })
})

describe('review', () => {
  it('approves only on a last line that says so and nothing else', () => {
    expect(approves('All good.\n\nAPPROVED')).toBe(true)
    expect(approves('All good.\n\n**Approved.**\n')).toBe(true)
    expect(approves('One thing.\n\nNOT APPROVED')).toBe(false)
    expect(approves('APPROVED\n\nbut src/a.ts:3 is wrong')).toBe(false)
    expect(approves('CHANGES REQUESTED')).toBe(false)
    expect(approves(null)).toBe(false)
  })

  it('hands the findings on without the verdict line', () => {
    expect(fixMessage('Codex', 'a.ts:3 drops the error.\n\n**CHANGES REQUESTED**', 1, 3)).toBe(
      'Codex reviewed your commits (round 1 of 3) and asks for changes:\n\na.ts:3 drops the error.\n\nFix what is right and commit. Where you disagree, say why in your reply. Do not push yet: the review runs again.',
    )
  })
})

describe('digest', () => {
  const base = { body: '', url: 'https://github.com/a/b/x', author: { login: 'maya' }, labels: [], updatedAt: '2026-11-30T10:00:00Z' }
  it('puts what an agent needs about each pull request in one file', () => {
    const pr = {
      ...base, number: 7, title: 'Faster search', body: 'Speeds it up.', labels: [{ name: 'perf', color: '' }], headRefName: 'fast', baseRefName: 'main', isDraft: false,
      mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED', statusCheckRollup: [{ conclusion: 'FAILURE' }, { conclusion: 'SUCCESS' }], additions: 12, deletions: 3, changedFiles: 2,
    }
    const light = { ...pr, number: 8, title: 'Old', body: '', partial: true, labels: [], reviewDecision: null, mergeable: 'UNKNOWN', statusCheckRollup: null }
    expect(digest('a/b', [pr, light])).toBe(
      '# 2 pull requests in a/b\n\n' +
        '## #7 Faster search\n\nhttps://github.com/a/b/x\nby @maya · updated 2026-11-30 · labels: perf · fast → main · checks: 1 passed, 1 failed · has conflicts · review: changes requested · +12 −3 in 2 files\n\nSpeeds it up.\n\n' +
        '## #8 Old\n\nhttps://github.com/a/b/x\nby @maya · updated 2026-11-30 · fast → main\n\n(description not loaded)\n',
    )
  })
  it('and about each issue, its description cut short', () => {
    const text = digest('a/b', [{ ...base, number: 3, title: 'Crash', state: 'OPEN', assignees: [], createdAt: '', body: 'x'.repeat(2000) }])
    expect(text.startsWith('# 1 issue in a/b\n\n## #3 Crash\n')).toBe(true)
    expect(text.length).toBeLessThan(1000)
    expect(batchMessage('1 issue', 'C:/d/a.md')).toContain('\n\n`C:/d/a.md`\n\n')
  })
})

describe('non-stop work', () => {
  const at = Date.parse('2026-12-01T12:00:00Z')
  const item = (number: number, isPr: boolean, updatedAt = '2026-11-01T00:00:00Z') => ({ number, isPr, updatedAt })
  const done = (id: number, n: number, source: 'issue' | 'pr', finishedAt: number, status: TaskStatus = 'completed') => ({ ...task(id, status), source, sourceNumber: n, finishedAt })
  it('takes newest and oldest in turns, pull requests and issues too', () => {
    const items = [1, 2, 3, 4].map((n) => item(n, false)).concat([5, 6, 7].map((n) => item(n, true)))
    expect(nextUp(items, [], 1, at, 7).map((x) => x.number)).toEqual([7, 4, 5, 1, 6, 3, 2])
    expect(nextUp(items, [], 1, at, 2).map((x) => x.number)).toEqual([7, 4])
  })
  it('skips what a task is on, and what one finished until it changes and the cooldown passes', () => {
    const items = [item(1, false), item(2, false, '2026-12-01T11:59:00Z'), item(3, true, '2026-12-01T11:00:00Z'), item(4, false)]
    const tasks = [
      { ...task(1, 'running'), source: 'issue' as const, sourceNumber: 1 },
      // Changed since its task, but that ended only five minutes ago.
      done(2, 2, 'issue', at - 5 * 60_000),
      // Changed since its task, which ended long enough ago.
      done(3, 3, 'pr', at - NONSTOP_COOLDOWN - 2 * 3600_000, 'failed'),
      // Not changed since its task.
      done(4, 4, 'issue', at - 2 * NONSTOP_COOLDOWN),
      // Another repository's task on the same number does not count.
      { ...done(5, 1, 'issue', 0), repoId: 2 },
    ]
    expect(nextUp(items, tasks, 1, at, 10).map((x) => x.number)).toEqual([3])
  })
  it('tries a failed item once more after the cooldown, without a change', () => {
    const items = [1, 2, 3, 4].map((n) => item(n, false))
    const long = at - 2 * NONSTOP_COOLDOWN
    const tasks = [
      done(1, 1, 'issue', long, 'failed'),
      // Failed only five minutes ago.
      done(2, 2, 'issue', at - 5 * 60_000, 'failed'),
      // The second try failed too: it waits for a change.
      done(3, 3, 'issue', long - 1000, 'failed'),
      done(4, 3, 'issue', long, 'failed'),
      // Failed, then a later task finished it.
      done(5, 4, 'issue', long - 1000, 'failed'),
      done(6, 4, 'issue', long),
    ]
    expect(nextUp(items, tasks, 1, at, 10).map((x) => x.number)).toEqual([1])
  })
})

describe('PR Watch', () => {
  const check = (name: string, conclusion: string, run = 1) => ({ name, status: 'COMPLETED', conclusion, detailsUrl: `https://ci/${name}/${run}` })
  const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
    number: 7, title: 'Fix login', body: '', url: 'https://github.com/a/b/pull/7', author: null, labels: [], headRefName: 'bug/3-login', baseRefName: 'main',
    isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, statusCheckRollup: [check('lint', 'SUCCESS')], additions: 1, deletions: 0, changedFiles: 1, updatedAt: '2026-12-01T10:00:00Z', ...over,
  })
  const note = (author: string, at: string, review: string | null = null): PrNote => ({ author, review, body: `<!-- bot -->\n Please   fix ${author}`, url: `u/${author}`, at })
  const start: PrWatchMark = { failed: [], conflict: false, seen: Date.parse('2026-12-01T09:00:00Z'), updatedAt: '', wakes: 0 }

  it('wakes on a check going failed, once per failing run', () => {
    const first = watchPr(pr({ statusCheckRollup: [check('lint', 'SUCCESS'), check('test', 'FAILURE')] }), null, start)
    expect(first.change?.failing.map((c) => c.name)).toEqual(['test'])
    // The same failing run again: nothing new.
    expect(watchPr(pr({ statusCheckRollup: [check('test', 'FAILURE')] }), null, first.mark).change).toBeNull()
    // Pending after a push, then failing in the new run: new again.
    const pending = watchPr(pr({ statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS' }] }), null, first.mark)
    expect(pending.change).toBeNull()
    expect(watchPr(pr({ statusCheckRollup: [check('test', 'FAILURE', 2)] }), null, pending.mark).change?.failing).toHaveLength(1)
    // Checks GitHub could not list keep what was seen.
    expect(watchPr(pr({ statusCheckRollup: null }), null, first.mark).mark.failed).toEqual(first.mark.failed)
  })

  it('wakes when the pull request starts to conflict, not while it stays so or is unknown', () => {
    const c = watchPr(pr({ mergeable: 'CONFLICTING' }), null, start)
    expect(c.change).toMatchObject({ conflict: true, failing: [], notes: [] })
    expect(watchPr(pr({ mergeable: 'UNKNOWN' }), null, c.mark)).toMatchObject({ change: null, mark: { conflict: true } })
    expect(watchPr(pr({ mergeable: 'CONFLICTING' }), null, c.mark).change).toBeNull()
    const fixed = watchPr(pr(), null, c.mark).mark
    expect(watchPr(pr({ mergeable: 'CONFLICTING' }), null, fixed).change?.conflict).toBe(true)
  })

  it('tells only comments and reviews newer than the last ones told', () => {
    const notes = [note('ana', '2026-12-01T08:00:00Z'), note('bo', '2026-12-01T09:30:00Z', 'CHANGES_REQUESTED')]
    const r = watchPr(pr(), notes, start)
    expect(r.change?.notes.map((n) => n.author)).toEqual(['bo'])
    expect(r.mark).toMatchObject({ seen: Date.parse('2026-12-01T09:30:00Z'), updatedAt: '2026-12-01T10:00:00Z' })
    expect(watchPr(pr(), notes, r.mark).change).toBeNull()
    // Not read this time: the comments are read again when the pull request moves.
    expect(watchPr(pr({ updatedAt: 'later' }), null, r.mark).mark.updatedAt).toBe('2026-12-01T10:00:00Z')
  })

  it('names what changed, with links and excerpts', () => {
    const change = { failing: [{ ...check('test', 'FAILURE'), workflowName: 'CI' }], conflict: true, notes: [note('bo', '2026-12-01T09:30:00Z', 'CHANGES_REQUESTED'), note('cy', '2026-12-01T09:31:00Z')] }
    expect(prWatchSummary(change)).toBe('a failing check (CI / test), a merge conflict, 2 new reviews and comments (@bo, @cy)')
    const text = prWatchMessage(pr(), change)
    expect(text).toContain('pull request #7 (Fix login)')
    expect(text).toContain('- CI / test: https://ci/test/1')
    expect(text).toContain('conflicts with `main`: bring `bug/3-login` up to date')
    expect(text).toContain('- @bo requested changes: "Please fix bo" u/bo')
    expect(text).toContain('- @cy: "Please fix cy" u/cy')
  })
})

describe('toPrNotes', () => {
  const author = (login: string, bot = false) => ({ login, __typename: bot ? 'Bot' : 'User' })
  it('leaves out my own comments, bots\' comments, approvals and empty reviews; keeps bots\' reviews', () => {
    const notes = toPrNotes(
      {
        comments: { nodes: [
          { author: author('me'), body: 'pushed a fix', url: 'c1', createdAt: '2026-12-01T10:00:00Z' },
          { author: author('vercel', true), body: 'preview ready', url: 'c2', createdAt: '2026-12-01T10:01:00Z' },
          { author: author('ana'), body: 'still broken on Safari', url: 'c3', createdAt: '2026-12-01T10:05:00Z' },
        ] },
        reviews: { nodes: [
          { author: author('bo'), state: 'APPROVED', body: 'lgtm', url: 'r1', submittedAt: '2026-12-01T10:02:00Z', comments: { nodes: [] } },
          { author: author('copilot-pull-request-reviewer'), state: 'COMMENTED', body: '', url: 'r2', submittedAt: '2026-12-01T10:03:00Z', comments: { nodes: [{ path: 'src/a.ts', body: 'null check' }] } },
          { author: author('cy'), state: 'COMMENTED', body: '', url: 'r3', submittedAt: '2026-12-01T10:04:00Z', comments: { nodes: [] } },
          { author: author('di'), state: 'CHANGES_REQUESTED', body: '', url: 'r4', submittedAt: '2026-12-01T10:00:30Z', comments: { nodes: [] } },
          { author: author('ed'), state: 'PENDING', body: 'draft', url: 'r5', submittedAt: null, comments: { nodes: [] } },
        ] },
      },
      'me',
    )
    expect(notes.map((n) => [n.author, n.review, n.body])).toEqual([
      ['di', 'CHANGES_REQUESTED', ''],
      ['copilot-pull-request-reviewer', 'COMMENTED', 'src/a.ts: null check'],
      ['ana', null, 'still broken on Safari'],
    ])
  })
})
