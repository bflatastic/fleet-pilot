// End-to-end engine tests against a real git repository and a fake Claude Code CLI.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppState, NewTask } from '../src/shared/api'
import { fileMark, withAttachments, withImages } from '../src/shared/attachments'
import type { Settings, TaskStatus } from '../src/shared/model'
import { isLive, isTerminal, questionChoices } from '../src/shared/model'
import { Engine } from '../src/main/engine/engine'
import { tempRepo } from './helpers'

// PR Watch reads comments from GitHub: the tests say what is there.
const prNotes = vi.hoisted(() => vi.fn())
vi.mock('../src/main/engine/github', async (actual) => ({ ...(await actual<typeof import('../src/main/engine/github')>()), prNotes }))

const FAKE = path.resolve('tests/fake-claude.mjs')
/** One transparent pixel. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const engines: Engine[] = []
const notices: string[] = []
afterEach(() => {
  engines.splice(0).forEach((e) => e.stop())
  notices.length = 0
  delete process.env.FAKE_CODEX_LOG
})

/** `ms`: longer for a chain of agent turns (coder, reviewer, coder…) on a slow or busy machine. */
async function waitFor(e: Engine, what: string, cond: (s: AppState) => boolean, ms = 20_000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond(e.state)) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`timed out waiting for ${what}; activity: ${e.state.activity.slice(0, 8).map((a) => a.message).join(' | ')}`)
}

function engine(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-data-'))) {
  const e = new Engine(dir, { onChange() {}, onTranscript() {}, notify: (title, body) => notices.push(`${title}: ${body}`), seal: (x) => `sealed:${x}`, unseal: (x) => x.replace('sealed:', '') })
  engines.push(e)
  return e
}

async function setup(tweak: Partial<Settings>) {
  const e = engine()
  e.command({ type: 'updateSettings', settings: { claudePath: FAKE, notifications: false, githubRefreshMinutes: 0, ...tweak } })
  e.start()
  e.command({ type: 'addRepo', path: tempRepo(), projectId: null })
  await waitFor(e, 'repo', (s) => s.repos.length === 1)
  return { e, repoId: e.state.repos[0].id }
}

const newTask = (repoId: number, title: string, description: string): NewTask => ({
  title, description, repoId, workflow: 'bug-fix', priority: 1, source: 'manual', sourceNumber: null, sourceUrl: null, approved: false, dependsOn: [],
})
const status = (s: AppState, title: string): TaskStatus | undefined => s.tasks.find((t) => t.title === title)?.status

describe('engine', () => {
  it('merges settings patches without dropping other fields', () => {
    const e = engine()
    e.command({ type: 'updateSettings', settings: { model: 'opus' } })
    e.command({ type: 'updateSettings', settings: { stallMinutes: 3 } })
    expect(e.state.settings).toMatchObject({ model: 'opus', stallMinutes: 3, maxConcurrent: 2, mergePolicy: 'allow' })
  })

  it('registers an existing checkout instead of cloning over it, and rejects bad input', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-clones-'))
    const e = engine()
    e.command({ type: 'updateSettings', settings: { githubRefreshMinutes: 0, cloneRoot: root } })
    expect(e.state.cloneRoot).toBe(root)

    // A checkout of acme/widget already sits where the clone would go.
    const dest = path.join(root, 'widget')
    fs.renameSync(tempRepo(), dest)
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widget.git'], { cwd: dest })
    e.command({ type: 'cloneRepo', repo: 'https://github.com/Acme/Widget', projectId: null })
    await waitFor(e, 'repo', (s) => s.repos.length === 1)
    expect(e.state.repos[0]).toMatchObject({ name: 'widget', github: 'acme/widget' })
    expect(e.state.cloning).toEqual([])

    // A folder of the same name that is some other project is left alone.
    fs.mkdirSync(path.join(root, 'other'))
    fs.writeFileSync(path.join(root, 'other', 'notes.txt'), 'mine')
    e.command({ type: 'cloneRepo', repo: 'acme/other', projectId: null })
    e.command({ type: 'cloneRepo', repo: '--upload-pack=evil/x', projectId: null })
    await waitFor(e, 'errors', (s) => s.activity.filter((a) => /Could not clone acme\/other|is not a GitHub repository/.test(a.message)).length === 2)
    expect(e.state.repos).toHaveLength(1)
    expect(fs.readFileSync(path.join(root, 'other', 'notes.txt'), 'utf8')).toBe('mine')
  })

  it('starts a new app: an empty repository and a task that builds it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-apps-'))
    const e = engine()
    // Approval is on, yet the build starts: asking for the app is the approval.
    e.command({ type: 'updateSettings', settings: { claudePath: FAKE, notifications: false, githubRefreshMinutes: 0, cloneRoot: root, requireApproval: true } })
    e.start()
    e.command({ type: 'createApp', name: ' Recipe Box! ', description: 'Keeps my recipes.\n\nFirst version: add and search.', github: false, projectId: null })
    expect(e.state.cloning).toEqual(['recipe-box'])
    await waitFor(e, 'built', (s) => status(s, 'Build the first version of Recipe Box!') === 'completed')
    expect(e.state.cloning).toEqual([])
    const dest = path.join(root, 'recipe-box')
    expect(e.state.repos).toMatchObject([{ name: 'recipe-box', github: null, defaultBranch: 'main' }])
    // One commit on main holding the description; the work happens on a task branch beside it.
    expect(execFileSync('git', ['log', '--format=%s', 'main'], { cwd: dest, encoding: 'utf8' }).trim()).toBe('Start Recipe Box!')
    expect(fs.readFileSync(path.join(dest, 'README.md'), 'utf8')).toBe('# Recipe Box!\n\nKeeps my recipes.\n\nFirst version: add and search.\n')
    const t = e.state.tasks[0]
    expect(t).toMatchObject({ workflow: 'new-app', description: 'Keeps my recipes.\n\nFirst version: add and search.' })
    expect(t.branch).toMatch(new RegExp(`^feat/${t.id}-build-the-first-version`))
    const sess = e.state.sessions.find((x) => x.id === t.sessionId)!
    expect(sess.instructions).toContain('This repository is new and nearly empty')
    expect(sess.rulesUsed.map((r) => r.name)).toEqual(['Git safety', 'New app directives'])

    // Nothing is created over an existing folder, or without saying what to build.
    e.command({ type: 'createApp', name: 'recipe box', description: 'again', github: false, projectId: null })
    e.command({ type: 'createApp', name: 'Empty', description: '  ', github: false, projectId: null })
    e.command({ type: 'createApp', name: '!!!', description: 'x', github: false, projectId: null })
    await waitFor(e, 'refusals', (s) => s.activity.filter((a) => /already exists and is not empty|needs a name and a description/.test(a.message)).length === 3)
    expect(e.state.repos).toHaveLength(1)
    expect(fs.existsSync(path.join(root, 'empty'))).toBe(false)
  })

  it('runs a task in a worktree and routes questions to the inbox', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Fix crash', 'ASK first') })
    await waitFor(e, 'question', (s) => s.questions.some((q) => q.status === 'pending'))
    expect(status(e.state, 'Fix crash')).toBe('blocked')
    const q = e.state.questions[0]
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['Proceed?', 'Yes']] } })
    await waitFor(e, 'completion', (s) => status(s, 'Fix crash') === 'completed')

    const t = e.state.tasks[0]
    expect(t.branch).toBe(`bug/${t.id}-fix-crash`)
    expect(fs.existsSync(path.join(t.worktree!, 'README.md'))).toBe(true)
    expect(t.result).toBe('all done')
    const sess = e.state.sessions.find((x) => x.id === t.sessionId)!
    expect(sess).toMatchObject({ status: 'ended', model: 'fake-model' })
    expect(sess.costUsd).toBeCloseTo(0.01)
    expect(sess.rulesUsed.some((r) => r.name === 'Git safety')).toBe(true)
    expect(sess.instructions).toContain(t.branch!)
    const transcript = e.transcript(sess.id)
    expect(transcript.some((x) => x.text.includes('Answer was Yes'))).toBe(true)
    expect(transcript.some((x) => x.kind === 'tool_use' && x.text === 'Bash: cargo test')).toBe(true)
    expect(e.state.questions[0].status).toBe('answered')
    expect(e.state.segments.some((g) => g.sessionId === sess.id && g.state === 'blocked')).toBe(true)
    expect(e.state.segments.filter((g) => g.sessionId === sess.id).every((g) => g.end != null)).toBe(true)
    expect(e.state.activity.some((a) => a.kind === 'build' && a.level === 'success')).toBe(true)
    expect(e.state.gitAudit.some((a) => a.command.startsWith('git worktree add'))).toBe(true)
    // Claude Code said who is signed in and how much of the week is used; a restart keeps it.
    await waitFor(e, 'plan', (s) => s.accounts[0].plan != null)
    expect(e.state.accounts).toEqual([
      { id: 'default', name: 'This computer', plan: 'Max 20x', email: 'dev@example.com', usageAt: expect.any(Number), windows: { seven_day: { used: 0.69, resetsAt: expect.any(Number), status: 'allowed' } }, limitedUntil: null, warned: { seven_day: 0 }, checking: false },
    ])
    e.stop()
    engines.splice(engines.indexOf(e), 1)
    expect(engine(e.state.dataDir).state.accounts[0]).toMatchObject({ plan: 'Max 20x', windows: { seven_day: { used: 0.69 } } })
  })

  it('keeps a resumed session able to ask, despite the stale result the CLI sends first', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Resume me', 'plain run') })
    await waitFor(e, 'first turn', (s) => status(s, 'Resume me') === 'completed')
    const sid = e.state.tasks[0].sessionId!
    await waitFor(e, 'exit', (s) => s.sessions.find((x) => x.id === sid)?.status === 'ended')

    // The follow-up resumes the conversation; the fake CLI first emits an empty result for the old turn.
    e.command({ type: 'sendMessage', session: sid, text: 'ASK again' })
    await waitFor(e, 'question after resume', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions.find((x) => x.status === 'pending')!
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['Proceed?', 'Yes']] } })
    await waitFor(e, 'answer delivered', () => e.transcript(sid).some((x) => x.text.includes('Answer was Yes')))
    await waitFor(e, 'clean exit', (s) => s.sessions.find((x) => x.id === sid)?.status === 'ended')
    // The stale result isn't shown as a finished turn.
    expect(e.transcript(sid).filter((x) => x.kind === 'result').map((x) => x.text)).toEqual(['all done', 'all done'])
  })

  it('stays reachable while a background job runs, and answers the turn it wakes up for', async () => {
    const { e, repoId } = await setup({ requireApproval: false, mergePolicy: 'ask' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Watch CI', 'BACKGROUND then merge') })
    await waitFor(e, 'merge prompt from the wake-up turn', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions.find((x) => x.status === 'pending')!
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'allow' } })
    await waitFor(e, 'completion', (s) => status(s, 'Watch CI') === 'completed')
    const t = e.state.tasks.find((x) => x.title === 'Watch CI')!
    expect(e.transcript(t.sessionId!).some((x) => x.text === 'CI passed; merge was allow')).toBe(true)
    expect(t.result).toBe('merge allow')
  })

  it('queues messages while Claude is busy, sends them after the turn, and folds Send now into it', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Busy', 'ASK first') })
    await waitFor(e, 'question', (s) => s.questions.some((q) => q.status === 'pending'))
    const sid = e.state.tasks[0].sessionId!

    // Busy: both wait in the queue. One is sent now, one is removed, one waits for the turn to end.
    for (const text of ['steer now', 'drop me', 'after the turn']) e.command({ type: 'sendMessage', session: sid, text })
    expect(e.state.queued[sid]?.map((m) => m.text)).toEqual(['steer now', 'drop me', 'after the turn'])
    const [now, drop] = e.state.queued[sid]!
    e.command({ type: 'removeQueued', session: sid, id: drop.id })
    e.command({ type: 'sendQueuedNow', session: sid, id: now.id })
    await waitFor(e, 'folded mid-turn', () => e.transcript(sid).some((x) => x.text === 'Also noted: steer now'))
    expect(e.state.queued[sid]?.map((m) => m.text)).toEqual(['after the turn'])

    const q = e.state.questions.find((x) => x.status === 'pending')!
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['Proceed?', 'Yes']] } })
    // The folded message shares the first result; the queued one then gets its own turn, and the
    // session still ends cleanly (nothing left unanswered).
    await waitFor(e, 'queued message delivered', () => e.transcript(sid).some((x) => x.text.startsWith('Working on: after the turn')))
    await waitFor(e, 'clean exit', (s) => s.sessions.find((x) => x.id === sid)?.status === 'ended')
    expect(e.state.queued[sid]).toBeUndefined()
    expect(e.transcript(sid).some((x) => x.text.startsWith('Working on: drop me'))).toBe(false)
  })

  it('gates on approval, retries with the previous error, and refuses duplicate imports', async () => {
    const { e, repoId } = await setup({ requireApproval: true })
    e.command({ type: 'createTask', task: newTask(repoId, 'Flaky', 'FAIL please') })
    await waitFor(e, 'draft', (s) => status(s, 'Flaky') === 'draft')
    await new Promise((r) => setTimeout(r, 300))
    expect(e.state.sessions).toHaveLength(0)
    const id = e.state.tasks[0].id
    e.command({ type: 'approveTask', id })
    await waitFor(e, 'failure', (s) => status(s, 'Flaky') === 'failed')
    expect(e.state.tasks[0].error).toBe('it broke')
    e.command({ type: 'retryTask', id })
    await waitFor(e, 'second attempt', (s) => s.sessions.length === 2 && s.sessions[0].status === 'failed')
    expect(e.state.tasks[0].attempts).toBe(2)
    expect(e.state.sessions[0].cwd).toBe(e.state.sessions[1].cwd)
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.kind === 'user' && x.text.includes('it broke'))).toBe(true)

    const issue = { ...newTask(repoId, '#5 Bug', ''), source: 'issue' as const, sourceNumber: 5 }
    e.command({ type: 'createTask', task: issue })
    e.command({ type: 'createTask', task: issue })
    expect(e.state.tasks.filter((t) => t.sourceNumber === 5)).toHaveLength(1)
    expect(e.state.activity.some((a) => a.message.includes('already tracked'))).toBe(true)
  })

  it('respects the concurrency limit, denials and pausing', async () => {
    const { e, repoId } = await setup({ requireApproval: false, maxConcurrent: 1 })
    e.command({ type: 'createTask', task: { ...newTask(repoId, 'A', 'ASK'), priority: 2 } })
    e.command({ type: 'createTask', task: newTask(repoId, 'B', 'HANG') })
    await waitFor(e, 'A blocked', (s) => status(s, 'A') === 'blocked')
    await new Promise((r) => setTimeout(r, 300))
    expect(status(e.state, 'B')).toBe('queued')
    const q = e.state.questions.find((x) => x.status === 'pending')!
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'deny', message: 'not now' } })
    // Its session started: pausing now has a process to stop.
    const bSession = (s: AppState) => s.sessions.find((x) => x.id === s.tasks.find((t) => t.title === 'B')?.sessionId)
    await waitFor(e, 'B running', (s) => status(s, 'B') === 'running' && bSession(s) != null)
    e.command({ type: 'pauseTask', id: e.state.tasks.find((t) => t.title === 'B')!.id })
    // The pages show it stopping at once, before its process has exited.
    expect(e.state.stopping).toEqual([bSession(e.state)!.id])
    await waitFor(e, 'B paused', (s) => status(s, 'B') === 'paused')
    expect(e.state.stopping).toEqual([])
    expect(e.state.sessions.some((s) => ['starting', 'working', 'waiting'].includes(s.status))).toBe(false)
    expect(e.state.questions.find((x) => x.id === q.id)?.answer).toBe('Denied: not now')
  })

  it('continues interrupted work and keeps queued messages when the app restarts', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Long job', 'HANG until told') })
    await waitFor(e, 'working', (s) => s.sessions.some((x) => x.status === 'working'))
    const sid = e.state.tasks[0].sessionId!
    e.command({ type: 'sendMessage', session: sid, text: 'after the restart' })
    expect(e.state.queued[sid]?.map((m) => m.text)).toEqual(['after the restart'])

    // The app closes mid-task and starts again on the same data.
    e.stop()
    engines.splice(engines.indexOf(e), 1)
    const again = engine(e.state.dataDir)
    expect(status(again.state, 'Long job')).toBe('paused')
    expect(again.state.queued[sid]?.map((m) => m.text)).toEqual(['after the restart'])
    again.start()
    // The task picks its conversation up by itself; the queued message follows that turn.
    await waitFor(again, 'task continued', () => again.transcript(sid).some((x) => x.text.startsWith('Working on: Continue working on this task')))
    await waitFor(again, 'queued message delivered', () => again.transcript(sid).some((x) => x.text.startsWith('Working on: after the restart')))
    expect(again.state.queued[sid]).toBeUndefined()

    // With the setting off, interrupted work waits for the developer instead.
    again.command({ type: 'updateSettings', settings: { resumeOnStart: false } })
    again.command({ type: 'createTask', task: newTask(repoId, 'Second job', 'HANG again') })
    await waitFor(again, 'second working', (s) => status(s, 'Second job') === 'running' && s.sessions.some((x) => x.status === 'working'))
    again.stop()
    engines.splice(engines.indexOf(again), 1)
    const third = engine(again.state.dataDir)
    third.start()
    await new Promise((r) => setTimeout(r, 400))
    expect(status(third.state, 'Second job')).toBe('paused')
  })

  it('continues a session the developer kept using after its task had stopped', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Done job', 'plain') })
    await waitFor(e, 'task done', (s) => status(s, 'Done job') === 'completed' && s.sessions[0]?.status === 'ended')
    const sid = e.state.tasks[0].sessionId!
    // A follow-up typed into the session: it works again, while its task stays finished.
    e.command({ type: 'sendMessage', session: sid, text: 'HANG on this follow-up' })
    await waitFor(e, 'working again', (s) => s.sessions[0].status === 'working')
    e.stop()
    engines.splice(engines.indexOf(e), 1)
    const again = engine(e.state.dataDir)
    again.start()
    await waitFor(again, 'session continued', () => again.transcript(sid).some((x) => x.text.startsWith('Working on: Fleet Pilot was restarted while you were working')))
    expect(status(again.state, 'Done job')).toBe('completed')
  })

  it('pauses work at a Claude limit and carries on under another account', async () => {
    const { e, repoId } = await setup({ requireApproval: false, notifications: true })
    e.command({ type: 'createTask', task: newTask(repoId, 'Big job', 'LIMIT is reached') })
    await waitFor(e, 'limit pause', (s) => status(s, 'Big job') === 'paused')
    // Not a failure: the session stopped, the task waits, and nothing new starts on that account.
    expect(e.state.sessions[0]).toMatchObject({ status: 'stopped', error: null })
    expect(e.state.accounts[0].limitedUntil).toBeGreaterThan(Date.now() + 2 * 86_400_000)
    expect(e.state.accounts[0].windows.seven_day).toMatchObject({ used: 1, status: 'rejected' })
    expect(notices.filter((n) => n.startsWith('Claude limit reached: This computer has reached its Claude limit (resets '))).toHaveLength(1)
    expect(e.state.activity.some((a) => a.level === 'error' && a.message.includes('Work waits until then.'))).toBe(true)
    e.command({ type: 'createTask', task: newTask(repoId, 'Next job', 'plain') })
    await new Promise((r) => setTimeout(r, 1300))
    expect([status(e.state, 'Big job'), status(e.state, 'Next job')]).toEqual(['paused', 'queued'])

    // A second account: its token is stored sealed and never appears in the state the UI gets.
    const token = `tok-${'x'.repeat(40)}`
    e.command({ type: 'addAccount', name: ' Work ', token: 'short' })
    expect(e.state.accounts).toHaveLength(1)
    e.command({ type: 'addAccount', name: ' Work ', token: ` ${token}\n` })
    const work = e.state.accounts[1]
    expect(work).toMatchObject({ name: 'Work', checking: true })
    await waitFor(e, 'account check', () => !work.checking)
    expect(work).toMatchObject({ plan: null, windows: { seven_day: { used: 0.05 } } })
    expect(JSON.stringify(e.state)).not.toContain(token)
    const stored = (e as unknown as { store: { kv(k: string, d: unknown): Record<string, string> } }).store
    expect(stored.kv('accountTokens', {})).toEqual({ [work.id]: `sealed:${token}` })

    // Switching continues the paused task in its own conversation, and lets the queue go on.
    e.command({ type: 'switchAccount', id: work.id })
    await waitFor(e, 'both done', (s) => status(s, 'Big job') === 'completed' && status(s, 'Next job') === 'completed')
    expect(e.state.sessions.filter((x) => x.taskId === e.state.tasks.find((t) => t.title === 'Big job')!.id)).toHaveLength(1)
    // The fake reports 7% for a turn run with the token, so those turns ran under the second account.
    expect(work.windows.seven_day.used).toBe(0.07)
    expect(e.state.accounts[0].limitedUntil).not.toBeNull()

    // A bad token says so, and removing the active account falls back to this computer's own.
    e.command({ type: 'addAccount', name: 'Broken', token: `bad-${'y'.repeat(30)}` })
    await waitFor(e, 'bad token', (s) => s.activity.some((a) => a.message.startsWith('Could not check the Claude account Broken: Invalid bearer token')))
    e.command({ type: 'removeAccount', id: work.id })
    expect(e.state.settings.account).toBe('default')
    expect(Object.keys(stored.kv('accountTokens', {}))).toEqual([e.state.accounts[1].id])
    e.command({ type: 'removeAccount', id: 'default' })
    expect(e.state.accounts.map((a) => a.name)).toEqual(['This computer', 'Broken'])
  })

  it('goes on by itself when the limit resets, or at once with automatic switching', async () => {
    const { e, repoId } = await setup({ requireApproval: false, notifications: true })
    // An older CLI: the refusal is only in the result text, with no reset time.
    e.command({ type: 'createTask', task: newTask(repoId, 'Old CLI', 'LIMIT TEXTONLY') })
    await waitFor(e, 'limit pause', (s) => status(s, 'Old CLI') === 'paused')
    const mine = e.state.accounts[0]
    expect(mine.limitedUntil).toBeGreaterThan(Date.now() + 3000_000)
    // Closing the app does not lose track of what the limit paused.
    e.stop()
    engines.splice(engines.indexOf(e), 1)
    const again = engine(e.state.dataDir)
    again.start()
    await new Promise((r) => setTimeout(r, 1300))
    expect(status(again.state, 'Old CLI')).toBe('paused')
    again.state.accounts[0].limitedUntil = Date.now() - 1
    await waitFor(again, 'resumed after reset', (s) => status(s, 'Old CLI') === 'completed')
    expect(again.transcript(again.state.sessions[0].id).some((x) => x.kind === 'user' && x.text === 'Continue working on this task from where you left off.')).toBe(true)

    // With automatic switching the developer is not needed at all.
    again.command({ type: 'addAccount', name: 'Spare', token: `tok-${'z'.repeat(40)}` })
    await waitFor(again, 'account check', (s) => s.accounts[1]?.usageAt != null && !s.accounts[1].checking)
    again.command({ type: 'updateSettings', settings: { autoSwitchAccount: true } })
    notices.length = 0
    again.command({ type: 'createTask', task: newTask(repoId, 'Unattended', 'LIMIT again') })
    await waitFor(again, 'switched and finished', (s) => status(s, 'Unattended') === 'completed')
    expect(again.state.settings.account).toBe(again.state.accounts[1].id)
    expect(notices.some((n) => n.includes('Carrying on with Spare.'))).toBe(true)
  })

  it('warns once per level as a limit comes close', async () => {
    const { e, repoId } = await setup({ requireApproval: false, notifications: true })
    const run = async (title: string, used: number) => {
      e.command({ type: 'createTask', task: newTask(repoId, title, `USED${used}`) })
      await waitFor(e, title, (s) => status(s, title) === 'completed')
      return notices.filter((n) => n.startsWith('Claude limit is close')).map((n) => /at (\d+)%/.exec(n)![1])
    }
    expect(await run('a', 60)).toEqual([])
    expect(await run('b', 85)).toEqual(['85'])
    expect(await run('c', 88)).toEqual(['85'])
    expect(await run('d', 96)).toEqual(['85', '96'])
    // The window reset: the warning is armed again.
    expect(await run('e', 10)).toEqual(['85', '96'])
    expect(await run('f', 81)).toEqual(['85', '96', '81'])
    expect(notices.findLast((n) => n.startsWith('Claude limit is close'))).toMatch(/^Claude limit is close: Weekly usage is at 81% on This computer \(resets \w+\.? \d\d:\d\d\)$/)
  })

  it('turns a command auto mode blocked into an Inbox decision, and allows it from then on', async () => {
    const { e, repoId } = await setup({ requireApproval: false, runBlocked: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Ship', 'BLOCKED when publishing') })
    await waitFor(e, 'blocked card', (s) => s.questions.some((q) => q.kind === 'blocked' && q.status === 'pending'))
    const q = e.state.questions.find((x) => x.kind === 'blocked')!
    const sid = q.sessionId
    expect(q.input).toEqual({ command: 'cargo publish --dry-run 2>&1 | tail -1' })
    expect(q.context).toContain('Destructive or Unwanted Actions')
    // Nothing waits on the card: the session finishes, and the card is still there to decide.
    await waitFor(e, 'session ended', (s) => s.sessions.find((x) => x.id === sid)?.status === 'ended')
    expect(q.status).toBe('pending')
    expect(e.state.tasks[0].status).toBe('completed')

    // Only real rule prefixes are taken; a whole interpreter or a made-up string is ignored.
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'allow', always: ['cargo publish', 'node', 'rm -rf /'] } })
    expect(e.state.settings.extraAllow).toEqual(['cargo publish'])
    expect(q.answer).toBe('Always allowed: cargo publish')
    // Claude is sent back to run it, in a process started with the new rule.
    await waitFor(e, 'retry', () => e.transcript(sid).some((x) => x.text.startsWith('Working on: I approve running this command')))
    expect(e.transcript(sid).some((x) => x.kind === 'user' && x.text.endsWith('cargo publish --dry-run 2>&1 | tail -1'))).toBe(true)
    const { allow } = JSON.parse(fs.readFileSync(path.join(e.state.dataDir, 'sessions', sid, 'settings.json'), 'utf8')).permissions
    expect(allow).toContain('Bash(cargo publish:*)')
    expect(allow.join()).not.toContain('node')
  })

  it('runs a blocked command without a card when the allowed commands cover it, or when it is not critical', async () => {
    for (const tweak of [{ runBlocked: false, extraAllow: ['cargo publish'] }, {}]) await runsBlocked(tweak)
  })

  async function runsBlocked(tweak: Partial<Settings>) {
    const { e, repoId } = await setup({ requireApproval: false, ...tweak })
    e.command({ type: 'createTask', task: newTask(repoId, 'Ship', 'BLOCKED when publishing') })
    await waitFor(e, 'run', (s) => s.activity.some((a) => a.message.startsWith('Blocked action run')))
    const sid = e.state.sessions[0].id
    await waitFor(e, 'retry', () => e.transcript(sid).some((x) => x.kind === 'user' && x.text.endsWith('cargo publish --dry-run 2>&1 | tail -1')))
    expect(e.state.questions.filter((q) => q.kind === 'blocked')).toEqual([])
  }

  it('lets agents merge by default and logs it', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Land it', 'MERGE when green') })
    await waitFor(e, 'merge activity', (s) => s.activity.some((a) => a.message.startsWith('Agent merged')))
    const { allow, deny, ask } = JSON.parse(fs.readFileSync(path.join(e.state.dataDir, 'sessions', e.state.sessions[0].id, 'settings.json'), 'utf8')).permissions
    // Allowed outright, so auto mode's classifier does not block it.
    expect(allow).toContain('Bash(gh pr merge:*)')
    expect([...deny, ...ask]).not.toContain('Bash(gh pr merge:*)')
    expect(deny).toContain('Bash(git push origin main:*)')
    // Sessions run in auto mode by default: local git commands don't wait in the Inbox.
    expect(ask).not.toContain('Bash(git merge:*)')
  })
})

/** One line a fake Codex or Antigravity CLI was sent. */
describe('attached images', () => {
  it('stores an image and hands it to Claude as an image, with the message naming its place', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    const name = e.attach({ mime: 'image/png', data: PNG })
    expect(name).toMatch(/^[0-9a-f]{32}\.png$/)
    expect(fs.readFileSync(e.attachment(name)!).toString('base64')).toBe(PNG)
    // Only the formats the agents read, and no path to anything that is not a stored image.
    expect(() => e.attach({ mime: 'image/svg+xml', data: PNG })).toThrow(/PNG, JPEG, GIF and WebP/)
    expect(() => e.attach({ mime: 'image/png', data: '' })).toThrow()
    expect(e.attachment('../fleet-pilot.db')).toBeNull()

    e.command({ type: 'createTask', task: newTask(repoId, 'Match the mock', withImages('make it look like this', [name])) })
    await waitFor(e, 'completion', (s) => status(s, 'Match the mock') === 'completed')
    const sid = e.state.tasks[0].sessionId!
    // The history keeps the message as written; Claude got the image itself.
    expect(e.transcript(sid)[0].text).toContain(`make it look like this\n\n![image](attachment:${name})`)
    expect(e.transcript(sid).some((x) => x.text === `Saw image/png, ${Buffer.from(PNG, 'base64').length} bytes`)).toBe(true)

    // A follow-up that is only an image, and one whose image is gone: the words still arrive.
    e.command({ type: 'sendMessage', session: sid, text: withImages('', [name]) })
    await waitFor(e, 'follow-up', () => e.transcript(sid).some((x) => x.text === 'Working on: [Image #1]'))
    await waitFor(e, 'idle', (s) => s.sessions[0].status === 'ended')
    fs.rmSync(e.attachment(name)!)
    e.command({ type: 'sendMessage', session: sid, text: withImages('and this', [name]) })
    await waitFor(e, 'last turn', () => e.transcript(sid).some((x) => x.text === 'Working on: and this'))
    expect(e.transcript(sid).filter((x) => x.text.startsWith('Saw '))).toHaveLength(2)
  })

  it('stores any file and tells the agent where to read it', async () => {
    const { e } = await setup({})
    const data = Buffer.from('name,qty\nbolt,4\n').toString('base64')
    const name = e.attach({ mime: 'text/csv', data, name: 'parts list.csv' })
    expect(name).toMatch(/^[0-9a-f]{32}-parts_list\.csv$/)
    expect(fs.readFileSync(e.attachment(name)!).toString('base64')).toBe(data)
    expect(() => e.attach({ mime: 'text/csv', data: '', name: 'empty.csv' })).toThrow(/20 MB/)
    e.command({ type: 'startSession', repoId: null, title: '', prompt: withAttachments('', [fileMark('parts list.csv', name)]), workflow: null, useWorktree: false })
    await waitFor(e, 'session', (s) => s.sessions.length === 1)
    const sid = e.state.sessions[0].id
    expect(e.state.sessions[0].title).toBe('parts list.csv')
    await waitFor(e, 'reply', () => e.transcript(sid).some((x) => x.text === `Working on: [Attached file "parts list.csv": ${e.attachment(name)}]`))
  })

  it('names an ad-hoc session after its words, not its images', async () => {
    const { e } = await setup({})
    const name = e.attach({ mime: 'image/png', data: PNG })
    e.command({ type: 'startSession', repoId: null, title: '', prompt: withImages('', [name]), workflow: null, useWorktree: false })
    await waitFor(e, 'session', (s) => s.sessions.length === 1)
    expect(e.state.sessions[0].title).toBe('Image')
  })
})

describe('the database file', () => {
  it('is fleet-pilot.db, or the one from before the rename when the folder has it', () => {
    const fresh = engine().state.dataDir
    expect(fs.existsSync(path.join(fresh, 'fleet-pilot.db'))).toBe(true)

    const before = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-data-'))
    fs.writeFileSync(path.join(before, 'craft-pilot.db'), '')
    engine(before)
    expect(fs.statSync(path.join(before, 'craft-pilot.db')).size).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(before, 'fleet-pilot.db'))).toBe(false)
  })
})

describe('repeating messages', () => {
  it('sends a message to a session again when it is due, and stops when told', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-data-'))
    const e = engine(dir)
    e.command({ type: 'updateSettings', settings: { claudePath: FAKE, notifications: false, githubRefreshMinutes: 0 } })
    e.start()
    e.command({ type: 'startSession', repoId: null, title: 'Watch', prompt: 'first look', workflow: null, useWorktree: false })
    await waitFor(e, 'first turn', (s) => s.sessions[0]?.status === 'ended')
    const id = e.state.sessions[0].id
    const said = (text: string) => e.transcript(id).filter((x) => x.kind === 'user' && x.text === text).length

    e.command({ type: 'repeatMessage', session: id, text: 'check the pull requests', everyMinutes: 120 })
    const [made] = e.state.repeated[id]
    expect(made).toMatchObject({ text: 'check the pull requests', everyMinutes: 120 })
    expect(made.next - Date.now()).toBeGreaterThan(119 * 60_000)
    // Not sent before it is due.
    await new Promise((r) => setTimeout(r, 1200))
    expect(said('check the pull requests')).toBe(0)
    // Due: it is sent on the next tick, and counted from then for the time after.
    made.next = Date.now() - 1
    await waitFor(e, 'the repeat', () => said('check the pull requests') === 1)
    expect(e.state.repeated[id][0].next - Date.now()).toBeGreaterThan(119 * 60_000)
    await waitFor(e, 'its turn', (s) => s.sessions[0].status === 'ended')

    // What is asked for outside the limits is not taken, and it is kept across a restart.
    e.command({ type: 'repeatMessage', session: id, text: 'too often', everyMinutes: 1 })
    e.command({ type: 'repeatMessage', session: id, text: '  ', everyMinutes: 60 })
    e.command({ type: 'repeatMessage', session: 'gone', text: 'nobody', everyMinutes: 60 })
    expect(e.state.repeated[id]).toHaveLength(1)
    e.stop()
    engines.splice(0)
    const again = engine(dir)
    expect(again.state.repeated[id]).toMatchObject([{ text: 'check the pull requests', everyMinutes: 120 }])
    again.command({ type: 'removeRepeated', session: id, id: again.state.repeated[id][0].id })
    expect(again.state.repeated).toEqual({})

    again.command({ type: 'renameSession', id, title: '  PR watch  ' })
    again.command({ type: 'renameSession', id, title: '   ' })
    expect(again.state.sessions[0].title).toBe('PR watch')
  })
})

describe('non-stop work', () => {
  it('turns open issues and pull requests into approved tasks as slots free up, until stopped', async () => {
    const { e, repoId } = await setup({ requireApproval: true, maxConcurrent: 1 })
    const base = { body: 'b', author: null, labels: [], updatedAt: '2026-11-30T00:00:00Z' }
    const issue = (number: number) => ({ ...base, number, title: `Issue ${number}`, state: 'OPEN', url: `u/${number}`, assignees: [], createdAt: '' })
    const pr = (number: number, isDraft = false) => ({
      ...base, number, title: `PR ${number}`, url: `u/${number}`, headRefName: 'x', baseRefName: 'main', isDraft, mergeable: 'MERGEABLE', reviewDecision: null, statusCheckRollup: [], additions: 1, deletions: 0, changedFiles: 1,
    })
    e.state.github[repoId] = { issues: [issue(1), issue(2)], prs: [pr(3), pr(4, true)], loading: false, error: null, fetchedAt: 1 }
    e.command({ type: 'setNonStop', repoId, issues: 'bug-fix', prs: 'pr-review' })
    expect(e.state.nonStop[repoId]).toEqual({ issues: 'bug-fix', prs: 'pr-review' })
    // One slot, plus one task ready to go.
    await waitFor(e, 'the first two', (s) => s.tasks.length === 2)
    expect(e.state.tasks.map((t) => t.sourceNumber)).toEqual([3, 2])
    expect(e.state.tasks[0]).toMatchObject({ source: 'pr', workflow: 'pr-review' })
    expect(e.state.tasks.every((t) => t.status !== 'draft')).toBe(true)
    await waitFor(e, 'the rest, as slots free up', (s) => s.tasks.length === 3 && s.tasks.every((t) => isTerminal(t.status)))
    expect(e.state.tasks.find((t) => t.sourceNumber === 1)).toMatchObject({ workflow: 'bug-fix', status: 'completed' })
    // A draft is left alone, and what was done is not taken again.
    await new Promise((r) => setTimeout(r, 5500))
    expect(e.state.tasks).toHaveLength(3)
    e.command({ type: 'setNonStop', repoId, issues: false, prs: false })
    expect(e.state.nonStop).toEqual({})
  }, 90_000)

  it('leaves the slot of a paused task to the next item', async () => {
    const { e, repoId } = await setup({ maxConcurrent: 1, schedulerPaused: true })
    const issue = (number: number) => ({ number, title: `Issue ${number}`, body: 'b', state: 'OPEN', url: `u/${number}`, author: null, labels: [], assignees: [], updatedAt: '2026-11-30', createdAt: '2026-11-30' })
    e.state.github[repoId] = { issues: [1, 2, 3, 4].map(issue), prs: [], loading: false, error: null, fetchedAt: 1 }
    // Two tasks from non-stop work, paused before they ran: room for one slot plus one ready, but they hold none.
    for (const n of [1, 2]) e.command({ type: 'createTask', task: { ...newTask(repoId, `Issue ${n}`, 'b'), source: 'issue', sourceNumber: n, approved: true } })
    for (const t of e.state.tasks) e.command({ type: 'pauseTask', id: t.id })
    expect(e.state.tasks.map((t) => t.status)).toEqual(['paused', 'paused'])
    e.command({ type: 'setNonStop', repoId, issues: 'bug-fix', prs: false })
    e.command({ type: 'setSchedulerPaused', paused: false })
    await waitFor(e, 'the next two issues', (s) => s.tasks.length === 4)
    expect(e.state.tasks.map((t) => t.sourceNumber).sort()).toEqual([1, 2, 3, 4])
    e.command({ type: 'setNonStop', repoId, issues: false, prs: false })
  }, 60_000)

  it('starts a task for each open issue a finished triage names: bugs in Bug fix, features in Feature implementation', async () => {
    const { e, repoId } = await setup({ requireApproval: true })
    const issue = (number: number) => ({ number, title: `Issue ${number}`, body: 'b', state: 'OPEN', url: `u/${number}`, author: null, labels: [], assignees: [], updatedAt: '2026-11-30', createdAt: '2026-11-30' })
    e.state.github[repoId] = { issues: [issue(1), issue(2), issue(3), issue(4)], prs: [], loading: false, error: null, fetchedAt: 1 }
    e.command({ type: 'importFromGithub', repoId, number: 2, isPr: false, workflow: 'issue-triage', startNow: true })
    await waitFor(e, 'the tasks it hands on', (s) => s.tasks.length === 4)
    // #99 is no open issue, and #3, named as both, goes the first way.
    expect(e.state.tasks[0]).toMatchObject({ sourceNumber: 2, workflow: 'issue-triage', status: 'completed' })
    expect(e.state.tasks.slice(1).map((t) => [t.source, t.sourceNumber, t.workflow])).toEqual([['issue', 1, 'bug-fix'], ['issue', 3, 'bug-fix'], ['issue', 4, 'feature']])
    expect(e.state.tasks.every((t) => t.status !== 'draft')).toBe(true)
    expect(e.state.activity.some((a) => a.message === `Triage #${e.state.tasks[0].id} handed on #1, #3 to Bug fix; #4 to Feature implementation`)).toBe(true)
    await waitFor(e, 'the work', (s) => s.tasks.every((t) => isTerminal(t.status)))
    expect(e.state.tasks).toHaveLength(4)
  }, 90_000)
})

describe('scheduled scripts', () => {
  it('runs a script in its repository at once and when due, and tells only of failures', async () => {
    const { e, repoId } = await setup({ notifications: true })
    const repo = e.state.repos[0]
    e.command({ type: 'addScript', repoId, name: 'Rebase', command: 'node -e "console.log(process.cwd())"', everyMinutes: 15 })
    await waitFor(e, 'the first run', (s) => s.scripts[0]?.last != null)
    const [x] = e.state.scripts
    expect(x).toMatchObject({ name: 'Rebase', enabled: true, running: false, last: { code: 0 } })
    expect(fs.realpathSync(x.last!.output)).toBe(fs.realpathSync(repo.path))
    expect(x.next - Date.now()).toBeGreaterThan(14 * 60_000)
    expect(e.state.activity.some((a) => a.message === `Script Rebase in ${repo.name} ran`)).toBe(true)

    e.command({ type: 'addScript', repoId, name: '', command: 'node -e "console.log(\'no remote\'); process.exit(3)"', everyMinutes: 60 })
    await waitFor(e, 'the failure', (s) => s.scripts[1]?.last != null)
    expect(e.state.scripts[1]).toMatchObject({ name: expect.stringMatching(/^node -e/), last: { code: 3, output: 'no remote' } })
    expect(notices.some((n) => n === `Script failed: ${e.state.scripts[1].name} in ${repo.name}: no remote`)).toBe(true)

    // Off, it is not run when due; outside the limits, nothing is added.
    e.command({ type: 'enableScript', id: x.id, on: false })
    e.state.scripts[0].next = Date.now() - 1
    await new Promise((r) => setTimeout(r, 1200))
    expect(e.state.scripts[0].last!.at).toBe(x.last!.at)
    e.command({ type: 'addScript', repoId, name: 'x', command: 'echo', everyMinutes: 1 })
    e.command({ type: 'addScript', repoId, name: 'x', command: '  ', everyMinutes: 60 })
    expect(e.state.scripts).toHaveLength(2)
    e.command({ type: 'removeScript', id: x.id })
    expect(e.state.scripts.map((s) => s.id)).toEqual([2])
  })
})

describe('session list', () => {
  it('pins and archives a session, and a new message brings an archived one back', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Old work', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Old work') === 'completed')
    const id = e.state.sessions[0].id
    expect(e.state.sessions[0]).toMatchObject({ pinned: false, archived: false })
    e.command({ type: 'pinSession', id, on: true })
    expect(e.state.sessions[0].pinned).toBe(true)
    // Archived is done with: it does not stay pinned.
    e.command({ type: 'archiveSession', id, on: true })
    expect(e.state.sessions[0]).toMatchObject({ pinned: false, archived: true })
    e.command({ type: 'sendMessage', session: id, text: 'one more thing' })
    await waitFor(e, 'its answer', () => e.transcript(id).some((x) => x.text === 'Working on: one more thing'))
    expect(e.state.sessions[0].archived).toBe(false)
    e.command({ type: 'archiveSession', id: 'gone', on: true })
  })

  it('deletes a stopped session with its conversation for good, and refuses one that is running', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-data-'))
    const e = engine(dir)
    e.command({ type: 'updateSettings', settings: { claudePath: FAKE, notifications: false, githubRefreshMinutes: 0 } })
    e.start()
    e.command({ type: 'startSession', repoId: null, title: 'Done with', prompt: 'plain work', workflow: null, useWorktree: false })
    await waitFor(e, 'the first to end', (s) => s.sessions[0]?.status === 'ended')
    const id = e.state.sessions[0].id
    expect(e.transcript(id).length).toBeGreaterThan(0)
    expect(e.state.segments.some((g) => g.sessionId === id)).toBe(true)
    e.command({ type: 'repeatMessage', session: id, text: 'again', everyMinutes: 60 })

    e.command({ type: 'startSession', repoId: null, title: 'Still busy', prompt: 'HANG', workflow: null, useWorktree: false })
    await waitFor(e, 'the second to work', (s) => s.sessions[0]?.status === 'working')
    const busy = e.state.sessions[0].id
    e.command({ type: 'deleteSession', id: busy })
    expect(e.state.activity[0].message).toBe('Stop a session before deleting it')

    e.command({ type: 'deleteSession', id })
    e.command({ type: 'deleteSession', id: 'gone' })
    expect(e.state.sessions.map((x) => x.id)).toEqual([busy])
    expect(e.transcript(id)).toEqual([])
    expect(e.state.segments.some((g) => g.sessionId === id)).toBe(false)
    expect(e.state.repeated).toEqual({})

    // Stopped, the other one can go too; neither comes back with the next start.
    e.command({ type: 'stopSession', id: busy })
    await waitFor(e, 'the second to stop', (s) => s.sessions[0]?.status === 'stopped')
    e.command({ type: 'deleteSession', id: busy })
    e.stop()
    engines.splice(0)
    const again = engine(dir)
    expect(again.state.sessions).toEqual([])
    expect(again.transcript(id)).toEqual([])
    expect(again.state.repeated).toEqual({})
  })
})

describe('disk space', () => {
  it('deletes only ignored build folders, and only where no agent is working', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    // What git ignores in this repository and all its worktrees.
    fs.appendFileSync(path.join(e.state.repos[0].path, '.git', 'info', 'exclude'), 'target/\nnode_modules/\n.env.local\n')
    e.command({ type: 'createTask', task: newTask(repoId, 'Built', 'plain work') })
    e.command({ type: 'createTask', task: newTask(repoId, 'Building', 'HANG until told') })
    await waitFor(e, 'one done, one working', (s) => status(s, 'Built') === 'completed' && s.sessions.some((x) => x.status === 'working'))
    const [idle, busy] = ['Built', 'Building'].map((title) => e.state.tasks.find((t) => t.title === title)!.worktree!)
    const put = (root: string, file: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), 'x')
    }
    // Build output at the top and deeper down, a secret git ignores, a new file, and a folder
    // that only shares a name with build output: nothing ignores it.
    for (const root of [idle, busy]) for (const file of ['target/debug/app.exe', 'web/node_modules/pkg/index.js', '.env.local', 'notes.txt', 'dist/kept.js']) put(root, file)

    await e.freeSpace()
    const left = (root: string) => ['target', 'web/node_modules', '.env.local', 'notes.txt', 'dist/kept.js', 'web'].filter((f) => fs.existsSync(path.join(root, f)))
    expect(left(idle)).toEqual(['.env.local', 'notes.txt', 'dist/kept.js', 'web'])
    expect(left(busy)).toHaveLength(6)
    expect(e.state.activity[0].message).toMatch(/^Freed \d+\.\d GB: deleted build output from idle worktrees \(2 folders\)$/)
    expect(e.state.disk).toMatchObject({ freeing: false })
    expect(e.state.disk!.free).toBeGreaterThan(0)
    // Nothing left to delete is said, not counted as freed.
    await e.freeSpace()
    expect(e.state.activity[0].message).toMatch(/^No build output to delete/)
    // A copy of the database with another worktree folder (a test server) leaves the real worktrees alone.
    put(idle, 'target/debug/app.exe')
    e.command({ type: 'updateSettings', settings: { worktreeRoot: path.join(e.state.dataDir, 'elsewhere') } })
    await e.freeSpace()
    expect(left(idle)).toContain('target')
  })
})

describe('search', () => {
  it('finds what was said in any conversation, with the words around it', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Rates', 'Look into the 50%_rate limit for uploads') })
    await waitFor(e, 'completion', (s) => status(s, 'Rates') === 'completed')
    const sid = e.state.sessions[0].id
    // The developer's own message and the agent's echo of the task title; letter case does not matter.
    const mine = e.search('RATE LIMIT')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ session: sid, mine: true, entry: e.transcript(sid)[0].id })
    expect(mine[0].snippet).toContain('Look into the 50%_rate limit for uploads')
    expect(e.search('working on').map((h) => h.mine)).toEqual([false])
    // `%` and `_` are searched for as themselves, and two letters are too few to search for.
    expect(e.search('50%_rate')).toHaveLength(1)
    expect(e.search('50%xrate')).toHaveLength(0)
    expect(e.search('5_%')).toHaveLength(0)
    expect(e.search('ra')).toEqual([])
  })
})

describe('session terminal', () => {
  it("opens in the session's own folder or the repository's checkout", async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Needs a login', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Needs a login') === 'completed')
    const s = e.state.sessions[0]
    // The task's worktree is where its code is; the checkout is the developer's own copy.
    expect(e.openTerminal(s.id, 'task', 80, 24)).toMatchObject({ id: `${s.id}:task`, cwd: s.cwd, end: 0 })
    const project = e.openTerminal(s.id, 'project', 80, 24)
    expect(project.cwd).toBe(e.state.repos[0].path)
    expect(project.cwd).not.toBe(s.cwd)
    expect(() => e.openTerminal('gone', 'task', 80, 24)).toThrow(/no longer exists/)
  })
})

interface Line {
  argv?: string[]
  jsonrpc?: string
  method?: string
  params?: Record<string, any>
  result?: Record<string, any>
}
const received = (log: string) => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line)

describe('engine with Codex', () => {
  const CODEX = path.resolve('tests/fake-codex.mjs')

  /** An engine whose new tasks go to the fake Codex CLI. */
  async function codex(tweak: Partial<Settings> = {}) {
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-codex-')), 'received.jsonl')
    process.env.FAKE_CODEX_LOG = log
    return { ...(await setup({ requireApproval: false, codexPath: CODEX, agent: 'codex', ...tweak })), log }
  }

  it('runs a task with Codex and records its thread, tokens and commands', async () => {
    const { e, repoId, log } = await codex()
    await waitFor(e, 'environment check', (s) => s.env.codex != null)
    expect(e.state.env.codex).toEqual({ ok: true, detail: 'codex-cli 9.9.9' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Codex job', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Codex job') === 'completed')

    const t = e.state.tasks[0]
    expect(t.agent).toBe('codex')
    expect(t.result).toMatch(/^Working on: /)
    const sess = e.state.sessions.find((x) => x.id === t.sessionId)!
    // Codex reports tokens, not money.
    expect(sess).toMatchObject({ agent: 'codex', status: 'ended', model: 'fake-codex', costUsd: 0, inputTokens: 10, outputTokens: 20, turns: 1 })
    expect(sess.thread).toMatch(/^thr_/)
    const transcript = e.transcript(sess.id)
    expect(transcript.some((x) => x.kind === 'tool_use' && x.text === 'PowerShell: cargo test')).toBe(true)
    expect(transcript.some((x) => x.kind === 'tool_result' && x.text === 'test result: ok' && !x.isError)).toBe(true)
    // It works inside the worktree, asks before reaching outside it, and gets the same rules as Claude.
    const start = received(log).find((m) => m.method === 'thread/start')!.params!
    expect(start).toMatchObject({ cwd: t.worktree, approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    expect(start.developerInstructions).toContain(t.branch)
    expect(start.developerInstructions).toContain('request approval straight away')
    expect(sess.rulesUsed.some((r) => r.name === 'Git safety')).toBe(true)
    // Claude Code's settings files are not written for it.
    expect(fs.existsSync(path.join(e.state.dataDir, 'sessions', sess.id))).toBe(false)
  })

  it('puts a Codex approval in the Inbox and passes the answer on', async () => {
    const { e, repoId, log } = await codex({ notifications: true })
    e.command({ type: 'createTask', task: newTask(repoId, 'Needs network', 'ASK first') })
    await waitFor(e, 'approval', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions[0]
    // Codex sent the command inside a PowerShell call; the card shows the command itself.
    expect(q).toMatchObject({ kind: 'permission', toolName: 'PowerShell', input: { command: 'cargo test' } })
    expect(q.context).toContain('needs network access')
    expect(status(e.state, 'Needs network')).toBe('blocked')
    expect(notices.some((n) => n.startsWith('Codex needs your input: '))).toBe(true)
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'allow' } })
    await waitFor(e, 'completion', (s) => status(s, 'Needs network') === 'completed')
    expect(received(log).some((m) => m.result?.decision === 'accept')).toBe(true)

    e.command({ type: 'createTask', task: newTask(repoId, 'Refused', 'ASK again') })
    await waitFor(e, 'second approval', (s) => s.questions.some((x) => x.status === 'pending'))
    e.command({ type: 'answer', questionId: e.state.questions[0].id, answer: { kind: 'deny', message: 'Use the cached build' } })
    await waitFor(e, 'completion', (s) => status(s, 'Refused') === 'completed')
    const lines = received(log)
    expect(lines.some((m) => m.result?.decision === 'decline')).toBe(true)
    // A decline has no room for a reason, so the developer's words follow as a message.
    expect(lines.some((m) => m.method === 'turn/steer' && m.params!.input[0].text === 'Use the cached build')).toBe(true)
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.kind === 'tool_result' && x.isError && x.text === 'Declined')).toBe(true)
  })

  it("turns Codex's own question into an Inbox question", async () => {
    const { e, repoId } = await codex()
    e.command({ type: 'createTask', task: newTask(repoId, 'Unsure', 'QUESTION time') })
    await waitFor(e, 'question', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions[0]
    expect(q.kind).toBe('question')
    expect(questionChoices(q)).toEqual([{ question: 'Proceed?', header: 'Go', multiSelect: false, options: [{ label: 'Yes', description: 'Go ahead' }, { label: 'No', description: 'Stop' }] }])
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['Proceed?', 'Yes']] } })
    await waitFor(e, 'completion', (s) => status(s, 'Unsure') === 'completed')
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.text === 'Answer was Yes')).toBe(true)
  })

  it('ends a Codex session whose question Codex withdrew after the turn', async () => {
    const { e, repoId } = await codex()
    e.command({ type: 'createTask', task: newTask(repoId, 'Optional', 'TIMEOUT question') })
    await waitFor(e, 'completion', (s) => status(s, 'Optional') === 'completed')
    expect(e.state.questions[0]).toMatchObject({ kind: 'question', status: 'expired' })
    expect(e.state.sessions[0].status).toBe('ended')
  })

  it('hands a session over from Claude to Codex, in the same folder and with what was said', async () => {
    const { e, repoId, log } = await codex({ agent: 'claude' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Half done', 'Add the export button') })
    await waitFor(e, 'completion', (s) => status(s, 'Half done') === 'completed')
    const old = e.state.sessions[0]
    expect(old.agent).toBe('claude')
    e.command({ type: 'handOff', session: old.id, agent: 'codex' })
    await waitFor(e, 'the new session', (s) => s.sessions.length === 2 && s.sessions[0].status === 'ended')
    const next = e.state.sessions[0]
    expect(next).toMatchObject({ agent: 'codex', cwd: old.cwd, taskId: old.taskId, title: old.title })
    expect(next.id).not.toBe(old.id)
    // The task goes with the work; the old session stays as it was.
    expect(e.state.tasks[0]).toMatchObject({ agent: 'codex', sessionId: next.id })
    expect(e.state.sessions[1]).toMatchObject({ id: old.id, agent: 'claude', status: 'ended' })
    const told = received(log).find((m) => m.method === 'turn/start')!.params!.input[0].text as string
    expect(told).toMatch(/^You are taking over this work from Claude, another coding agent, in the same folder\./)
    expect(told).toContain('**Developer:**\n# Task: Half done')
    expect(told).toContain('Add the export button')
    expect(told).toContain('**Claude:**\nWorking on: # Task: Half done')
    expect(e.state.activity.some((a) => a.message === '#1 Half done handed over from Claude to Codex')).toBe(true)
    // Not to the agent it already is, and not while it runs.
    e.command({ type: 'handOff', session: next.id, agent: 'codex' })
    expect(e.state.sessions).toHaveLength(2)
  })

  it('gives many issues to one agent in one file, leaving out those that have a task', async () => {
    const { e, repoId } = await codex({ agent: 'claude' })
    const issue = (number: number) => ({ number, title: `Issue ${number}`, body: `Body ${number}`, state: 'OPEN', url: `https://github.com/a/b/issues/${number}`, author: null, labels: [], assignees: [], updatedAt: '2026-11-30', createdAt: '2026-11-30' })
    e.state.github[repoId] = { issues: [issue(1), issue(2), issue(3)], prs: [], loading: false, error: null, fetchedAt: 1 }
    e.command({ type: 'importFromGithub', repoId, number: 2, isPr: false, workflow: null, startNow: false })
    await waitFor(e, 'the task of #2', (s) => s.tasks.length === 1)
    e.command({ type: 'batchTask', repoId, numbers: [1, 2, 3, 99], isPr: false, workflow: 'issue-triage' })
    const t = e.state.tasks[1]
    expect(t).toMatchObject({ title: `2 issues in ${e.state.repos[0].name}`, workflow: 'issue-triage', source: 'manual' })
    const file = /`([^`]+\.md)`/.exec(t.description)![1]
    expect(path.dirname(file)).toBe(path.join(e.state.dataDir, 'digests'))
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toContain('## #1 Issue 1')
    expect(text).toContain('## #3 Issue 3')
    expect(text).not.toContain('#2')
    expect(e.state.activity.some((a) => a.message === 'Left out 2 issues that already have a task or are no longer open')).toBe(true)
    await waitFor(e, 'completion', (s) => s.tasks[1]?.status === 'completed')
    // A triage of many hands on the clear ones too (#4 is no open issue here).
    await waitFor(e, 'the fixes', (s) => s.tasks.length === 4 && s.tasks.slice(2).every((x) => isTerminal(x.status)))
    expect(e.state.tasks.slice(2).map((x) => [x.sourceNumber, x.workflow])).toEqual([[1, 'bug-fix'], [3, 'bug-fix']])
  }, 90_000)

  const reviewed = (reviewRounds: number) =>
    ({ type: 'setWorkflowAgents', key: 'bug-fix', coder: { agent: 'claude', model: 'opus', effort: 'medium' }, reviewer: { agent: 'codex', model: 'codex-fast', effort: 'low' }, reviewRounds }) as const

  it('has Codex review what Claude wrote until it approves, then Claude ships it', async () => {
    const { e, repoId, log } = await codex({ agent: 'gemini' })
    e.command(reviewed(3))
    expect(e.state.workflows.find((w) => w.key === 'bug-fix')).toMatchObject({ coder: { agent: 'claude', model: 'opus' }, reviewer: { agent: 'codex', effort: 'low' }, reviewRounds: 3 })
    e.command({ type: 'createTask', task: newTask(repoId, 'Fix the crash', 'It crashes on save') })
    await waitFor(e, 'completion', (s) => status(s, 'Fix the crash') === 'completed', 60_000)

    const t = e.state.tasks[0]
    // The workflow's coder does the work, whatever new work otherwise starts with.
    expect(t.agent).toBe('claude')
    const reviewer = e.state.sessions.find((x) => x.agent === 'codex')!
    const coder = e.state.sessions.find((x) => x.agent === 'claude')!
    expect(e.state.sessions).toHaveLength(2)
    expect(t.review).toEqual({ coder: coder.id, reviewer: reviewer.id, round: 2, approved: true })
    expect(t.sessionId).toBe(coder.id)
    expect(reviewer).toMatchObject({ title: '#1 Fix the crash · review', cwd: t.worktree, taskId: t.id, status: 'ended' })

    // Claude is told to wait for the review, gets the findings, then the go-ahead.
    const toCoder = e.transcript(coder.id).filter((x) => x.kind === 'user').map((x) => x.text)
    expect(toCoder).toHaveLength(3)
    expect(toCoder[0]).toContain('Codex reviews your work before it leaves this computer')
    expect(toCoder[1]).toMatch(/^Codex reviewed your commits \(round 1 of 3\) and asks for changes:\n\nsrc\/a\.ts:3 drops the error\./)
    expect(toCoder[2]).toMatch(/^Codex approved your changes\. Now finish the task: push the branch/)

    // Codex reviews read-only, with the workflow's model and effort, and keeps its conversation.
    const lines = received(log)
    expect(lines.find((m) => m.method === 'thread/start')!.params).toMatchObject({ model: 'codex-fast', sandbox: 'read-only', cwd: t.worktree })
    expect(lines.find((m) => m.method === 'thread/resume')!.params).toMatchObject({ model: 'codex-fast', sandbox: 'read-only' })
    const turns = lines.filter((m) => m.method === 'turn/start').map((m) => m.params!)
    expect(turns.map((p) => p.effort)).toEqual(['low', 'low'])
    expect(turns[0].input[0].text).toMatch(/^Review the commits on this branch \(round 1 of 3\)\. See them with `git log main\.\.HEAD`/)
    expect(turns[1].input[0].text).toMatch(/^Review the commits on this branch again/)
    expect(e.state.activity.some((a) => a.message === 'Codex asked for changes to (round 1) #1 Fix the crash')).toBe(true)
    expect(e.state.activity.some((a) => a.message === 'Codex approved #1 Fix the crash')).toBe(true)
  }, 90_000)

  it('asks the developer, not fails, when the reviewer still finds fault after the last round', async () => {
    process.env.FAKE_CODEX_PICKY = '1'
    try {
      const { e, repoId } = await codex({ agent: 'claude' })
      e.command(reviewed(1))
      e.command({ type: 'createTask', task: newTask(repoId, 'Picky', 'Change it') })
      await waitFor(e, 'decision', (s) => s.questions.some((q) => q.kind === 'review' && q.status === 'pending'))
      const q = e.state.questions.find((x) => x.kind === 'review')!
      let t = e.state.tasks[0]
      // The task waits for the developer: not failed, and nothing went back to the coder yet.
      expect(t.status).toBe('blocked')
      expect(q).toMatchObject({ toolName: 'Codex', taskId: t.id, input: { round: 1 }, context: 'src/a.ts:3 drops the error.\n\nCHANGES REQUESTED' })
      expect(e.state.activity.some((a) => a.message.startsWith('Task #1 failed'))).toBe(false)
      expect(e.transcript(t.review!.coder).filter((x) => x.kind === 'user')).toHaveLength(1)

      // Another round: the coder gets the findings, and the reviewer looks once more.
      delete process.env.FAKE_CODEX_PICKY
      e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['review', 'again']] } })
      await waitFor(e, 'completion', (s) => status(s, 'Picky') === 'completed', 60_000)
      t = e.state.tasks[0]
      expect(t.review).toMatchObject({ round: 2, limit: 2, approved: true })
      expect(e.transcript(t.review!.coder).filter((x) => x.kind === 'user')[1].text).toMatch(/^Codex reviewed your commits \(round 1 of 2\) and asks for changes/)
      expect(e.state.questions.find((x) => x.id === q.id)).toMatchObject({ status: 'answered', answer: 'Another round' })
    } finally {
      delete process.env.FAKE_CODEX_PICKY
    }
  }, 90_000)

  it('ships anyway or stops, as the developer decides', async () => {
    process.env.FAKE_CODEX_PICKY = '1'
    try {
      const { e, repoId } = await codex({ agent: 'claude' })
      e.command(reviewed(1))
      e.command({ type: 'createTask', task: newTask(repoId, 'Ship it', 'Change it') })
      e.command({ type: 'createTask', task: newTask(repoId, 'Drop it', 'Change it') })
      await waitFor(e, 'decisions', (s) => s.questions.filter((q) => q.kind === 'review' && q.status === 'pending').length === 2)
      const ask = (title: string) => e.state.questions.find((q) => q.kind === 'review' && q.taskId === e.state.tasks.find((t) => t.title === title)!.id)!
      e.command({ type: 'answer', questionId: ask('Ship it').id, answer: { kind: 'choices', answers: [['review', 'ship']] } })
      e.command({ type: 'answer', questionId: ask('Drop it').id, answer: { kind: 'choices', answers: [['review', 'stop']] } })
      expect(status(e.state, 'Drop it')).toBe('cancelled')
      await waitFor(e, 'shipped', (s) => status(s, 'Ship it') === 'completed', 60_000)
      const t = e.state.tasks.find((x) => x.title === 'Ship it')!
      expect(e.transcript(t.review!.coder).filter((x) => x.kind === 'user')[1].text).toMatch(/^Codex still had findings, and the developer decided to ship your changes as they are\. Now finish the task/)
    } finally {
      delete process.env.FAKE_CODEX_PICKY
    }
  }, 90_000)

  it('hands Codex an attached image as a local file', async () => {
    const { e, repoId, log } = await codex()
    const name = e.attach({ mime: 'image/png', data: PNG })
    e.command({ type: 'createTask', task: newTask(repoId, 'Match the mock', withImages('make it look like this', [name])) })
    await waitFor(e, 'completion', (s) => status(s, 'Match the mock') === 'completed')
    const [words, image] = received(log).find((m) => m.method === 'turn/start')!.params!.input
    expect(words.text).toContain('make it look like this\n\n[Image #1]')
    expect(image).toEqual({ type: 'localImage', path: e.attachment(name) })
  })

  it('continues a Codex session in the thread it started', async () => {
    const { e, repoId, log } = await codex()
    e.command({ type: 'createTask', task: newTask(repoId, 'Two rounds', 'first round') })
    await waitFor(e, 'completion', (s) => status(s, 'Two rounds') === 'completed')
    const { id, thread } = e.state.sessions[0]
    e.command({ type: 'sendMessage', session: id, text: 'second round' })
    await waitFor(e, 'second turn', (s) => s.sessions[0].turns === 2 && s.sessions[0].status === 'ended')
    expect(received(log).find((m) => m.method === 'thread/resume')!.params).toMatchObject({ threadId: thread, excludeTurns: true })
    // The resumed thread's totals include the first run; only the new turn is added.
    expect(e.state.sessions[0]).toMatchObject({ thread, inputTokens: 20, outputTokens: 40 })
    expect(e.transcript(id).some((x) => x.text === 'Working on: second round')).toBe(true)
  })

  it('answers a Codex request itself when the command rules allow it', async () => {
    const { e, repoId, log } = await codex()
    // Codex's sandbox keeps it out of git's own folder, so it asks before every commit.
    e.command({ type: 'createTask', task: newTask(repoId, 'Commit it', 'COMMIT the work') })
    await waitFor(e, 'completion', (s) => status(s, 'Commit it') === 'completed')
    expect(e.state.questions).toHaveLength(0)
    expect(received(log).some((m) => m.result?.decision === 'accept')).toBe(true)
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.kind === 'tool_use' && x.text === `PowerShell: git commit -m "it's done"`)).toBe(true)
  })

  it('declines a Codex merge by itself when merging is turned off', async () => {
    const { e, repoId, log } = await codex({ mergePolicy: 'deny' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Land it', 'MERGE when green') })
    await waitFor(e, 'completion', (s) => status(s, 'Land it') === 'completed')
    expect(e.state.questions).toHaveLength(0)
    expect(received(log).some((m) => m.result?.decision === 'decline')).toBe(true)
  })

  it('keeps starting Codex tasks while the Claude account is at its limit', async () => {
    const { e, repoId } = await codex({ agent: 'claude' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Big job', 'LIMIT is reached') })
    await waitFor(e, 'limit pause', (s) => status(s, 'Big job') === 'paused')
    e.command({ type: 'createTask', task: newTask(repoId, 'Claude next', 'plain') })
    e.command({ type: 'createTask', task: { ...newTask(repoId, 'Codex next', 'plain'), agent: 'codex' } })
    await waitFor(e, 'Codex task', (s) => status(s, 'Codex next') === 'completed')
    expect(status(e.state, 'Claude next')).toBe('queued')
  })

  it.runIf(process.platform === 'win32')('starts a CLI that npm installed as a .cmd shim', async () => {
    const shim = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp shim ')), 'codex.cmd')
    fs.writeFileSync(shim, `@node "${CODEX}" %*\r\n`)
    const { e, repoId } = await codex({ codexPath: shim })
    await waitFor(e, 'environment check', (s) => s.env.codex != null)
    expect(e.state.env.codex).toEqual({ ok: true, detail: 'codex-cli 9.9.9' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Through the shim', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Through the shim') === 'completed')
  })
})

describe('engine with Gemini', () => {
  const AGY = path.resolve('tests/fake-agy.mjs')
  // agy runs commands in the platform's shell.
  const SH = process.platform === 'win32' ? 'PowerShell' : 'Bash'
  const selected = (log: string, optionId: string) => received(log).some((m) => m.result?.outcome?.optionId === optionId)
  const prompts = (log: string) => received(log).filter((m) => m.method === 'session/prompt').map((m) => m.params!.prompt[0].text as string)

  afterEach(() => {
    delete process.env.FAKE_AGY_NO_SYSTEM_PROMPT
  })

  /** An engine whose new tasks go to the fake Antigravity CLI. */
  async function gemini(tweak: Partial<Settings> = {}) {
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-agy-')), 'received.jsonl')
    process.env.FAKE_AGY_LOG = log
    return { ...(await setup({ requireApproval: false, geminiPath: AGY, agent: 'gemini', ...tweak })), log }
  }

  it('runs a task with Gemini and records its conversation and commands', async () => {
    const { e, repoId, log } = await gemini()
    await waitFor(e, 'environment check', (s) => s.env.gemini != null)
    expect(e.state.env.gemini).toEqual({ ok: true, detail: 'agy 9.9.9' })
    e.command({ type: 'createTask', task: newTask(repoId, 'Gemini job', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Gemini job') === 'completed')

    const t = e.state.tasks[0]
    expect(t.agent).toBe('gemini')
    expect(t.result).toMatch(/^Working on: /)
    const sess = e.state.sessions.find((x) => x.id === t.sessionId)!
    // Cached input counts as input: 100 new and 900 cached.
    expect(sess).toMatchObject({ agent: 'gemini', status: 'ended', model: 'fake-gemini', costUsd: 0, turns: 1, inputTokens: 1000, outputTokens: 20 })
    expect(sess.thread).toMatch(/^sess_/)
    const transcript = e.transcript(sess.id)
    // The reply arrived in two chunks and is one message.
    expect(transcript.filter((x) => x.text.startsWith('Working on: '))).toHaveLength(2)
    expect(transcript.filter((x) => x.kind === 'tool_use').map((x) => x.text)).toEqual([`${SH}: cargo test`])
    expect(transcript.some((x) => x.kind === 'tool_result' && x.text.includes('test result: ok') && !x.text.includes('Created At') && !x.isError)).toBe(true)
    // agy asks before every command; one that stays in its sandbox is allowed without a card.
    expect(e.state.questions).toHaveLength(0)
    expect(selected(log, 'allow')).toBe(true)
    // It runs sandboxed in the worktree and gets the same rules as Claude, as its system prompt.
    const lines = received(log)
    expect(lines[0]).toEqual({ argv: ['acp', '--sandbox'] })
    const start = lines.find((m) => m.method === 'session/new')!.params!
    expect(start).toMatchObject({ cwd: t.worktree, mcpServers: [] })
    const rules = start._meta.antigravity.systemPrompt.append as string
    expect(rules).toContain(t.branch)
    expect(prompts(log)).toHaveLength(1)
    expect(prompts(log)[0]).not.toContain(rules)
    expect(sess.rulesUsed.some((r) => r.name === 'Git safety')).toBe(true)
  })

  it('hands the rules over with the first message when the agent takes no system prompt', async () => {
    process.env.FAKE_AGY_NO_SYSTEM_PROMPT = '1'
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Plain agent', 'plain work') })
    await waitFor(e, 'completion', (s) => status(s, 'Plain agent') === 'completed')
    expect(received(log).find((m) => m.method === 'session/new')!.params!._meta).toBeUndefined()
    expect(prompts(log)[0]).toContain(e.state.tasks[0].branch)
    expect(prompts(log)[0]).toContain('plain work')
  })

  it('puts a Gemini approval in the Inbox and passes the answer on', async () => {
    const { e, repoId, log } = await gemini({ notifications: true })
    e.command({ type: 'createTask', task: newTask(repoId, 'Needs network', 'ASK first') })
    await waitFor(e, 'approval', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions[0]
    expect(q).toMatchObject({ kind: 'permission', toolName: SH, input: { command: 'cargo test' } })
    expect(q.context).toContain('Check the work')
    expect(status(e.state, 'Needs network')).toBe('blocked')
    expect(notices.some((n) => n.startsWith('Gemini needs your input: '))).toBe(true)
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'allow' } })
    await waitFor(e, 'completion', (s) => status(s, 'Needs network') === 'completed')
    expect(selected(log, 'allow')).toBe(true)

    e.command({ type: 'createTask', task: newTask(repoId, 'Refused', 'ASK again') })
    await waitFor(e, 'second approval', (s) => s.questions.some((x) => x.status === 'pending'))
    e.command({ type: 'answer', questionId: e.state.questions[0].id, answer: { kind: 'deny', message: 'Use the cached build' } })
    await waitFor(e, 'completion', (s) => status(s, 'Refused') === 'completed')
    expect(selected(log, 'deny')).toBe(true)
    // A rejection has no room for a reason and stops the turn, so the developer's words follow as a
    // message that keeps it going.
    expect(prompts(log)).toContain('Use the cached build')
    const transcript = e.transcript(e.state.sessions[0].id)
    expect(transcript.some((x) => x.kind === 'tool_result' && x.isError && x.text.includes('user denied permission'))).toBe(true)
    expect(transcript.some((x) => x.text === 'Also noted: Use the cached build')).toBe(true)
    // Both prompts report what they used; together they are one turn.
    expect(e.state.sessions[0]).toMatchObject({ status: 'ended', turns: 1, inputTokens: 2000, outputTokens: 40 })
  })

  it('sends a message the agent refused while it waited for an answer once that turn ends', async () => {
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Card open', 'ASK first') })
    await waitFor(e, 'approval', (s) => s.questions.some((q) => q.status === 'pending'))
    // "Send now" on a message that waits behind the open card.
    const sid = e.state.sessions[0].id
    e.command({ type: 'sendMessage', session: sid, text: 'Also update the notes' })
    e.command({ type: 'sendQueuedNow', session: sid, id: e.state.queued[sid][0].id })
    await waitFor(e, 'refusal', () => received(log).filter((m) => m.method === 'session/prompt').length === 2)
    e.command({ type: 'answer', questionId: e.state.questions[0].id, answer: { kind: 'allow' } })
    await waitFor(e, 'completion', (s) => status(s, 'Card open') === 'completed')
    expect(prompts(log).filter((p) => p === 'Also update the notes')).toHaveLength(2)
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.text === 'Working on: Also update the notes')).toBe(true)
    expect(e.state.sessions[0]).toMatchObject({ status: 'ended', turns: 1 })
  })

  it("turns Gemini's form into an Inbox question", async () => {
    const { e, repoId } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Unsure', 'QUESTION time') })
    await waitFor(e, 'question', (s) => s.questions.some((q) => q.status === 'pending'))
    const q = e.state.questions[0]
    expect(q.kind).toBe('question')
    expect(questionChoices(q)).toEqual([{ question: 'Need a decision\n\nProceed?', header: 'Proceed?', multiSelect: false, options: [{ label: 'Yes', description: 'Go ahead' }, { label: 'No', description: 'Stop' }] }])
    e.command({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['Need a decision\n\nProceed?', 'Yes']] } })
    await waitFor(e, 'completion', (s) => status(s, 'Unsure') === 'completed')
    // The agent gets the option's value, not its label.
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.text === 'Answer was y')).toBe(true)
  })

  it('ends a Gemini session whose question was left open when the turn ended', async () => {
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Optional', 'ABANDON the question') })
    await waitFor(e, 'completion', (s) => status(s, 'Optional') === 'completed')
    expect(e.state.questions[0]).toMatchObject({ kind: 'question', status: 'expired' })
    expect(e.state.sessions[0].status).toBe('ended')
    expect(received(log).some((m) => m.result?.action === 'cancel')).toBe(true)
  })

  it('continues a Gemini session in the conversation it started', async () => {
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Two rounds', 'first round') })
    await waitFor(e, 'completion', (s) => status(s, 'Two rounds') === 'completed')
    const { id, thread, cwd } = e.state.sessions[0]
    e.command({ type: 'sendMessage', session: id, text: 'second round' })
    await waitFor(e, 'second turn', (s) => s.sessions[0].turns === 2 && s.sessions[0].status === 'ended')
    expect(received(log).find((m) => m.method === 'session/resume')!.params).toEqual({ sessionId: thread, cwd, mcpServers: [] })
    // The rules went with the first run; the follow-up is only the message.
    expect(prompts(log).at(-1)).toBe('second round')
    expect(e.transcript(id).some((x) => x.text === 'Working on: second round')).toBe(true)
  })

  it('answers a Gemini request itself when the command rules cover it', async () => {
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Commit it', 'COMMIT the work') })
    await waitFor(e, 'completion', (s) => status(s, 'Commit it') === 'completed')
    expect(e.state.questions).toHaveLength(0)
    // Tried in the sandbox, which keeps git's folder read-only, then allowed outside it by the rules.
    expect(received(log).filter((m) => m.result?.outcome?.optionId === 'allow')).toHaveLength(2)
    const transcript = e.transcript(e.state.sessions[0].id)
    expect(transcript.filter((x) => x.kind === 'tool_use').map((x) => x.text)).toEqual(Array(2).fill(`${SH}: git commit -m "it's done"`))
    expect(transcript.filter((x) => x.kind === 'tool_result').map((x) => x.isError)).toEqual([true, false])

    const off = await gemini({ mergePolicy: 'deny' })
    off.e.command({ type: 'createTask', task: newTask(off.repoId, 'Land it', 'MERGE when green') })
    await waitFor(off.e, 'completion', (s) => status(s, 'Land it') === 'completed')
    expect(off.e.state.questions).toHaveLength(0)
    expect(selected(off.log, 'deny')).toBe(true)
  })

  it('hands Gemini an attached image as an image block', async () => {
    const { e, repoId, log } = await gemini()
    const name = e.attach({ mime: 'image/png', data: PNG })
    e.command({ type: 'createTask', task: newTask(repoId, 'Match the mock', withImages('make it look like this', [name])) })
    await waitFor(e, 'completion', (s) => status(s, 'Match the mock') === 'completed')
    const [image, words] = received(log).find((m) => m.method === 'session/prompt')!.params!.prompt
    expect(image).toEqual({ type: 'image', mimeType: 'image/png', data: PNG })
    expect(words.text).toContain('make it look like this\n\n[Image #1]')
    expect(e.transcript(e.state.sessions[0].id).some((x) => x.text === 'Working on: # Task: Match the mock')).toBe(true)
  })

  it('cancels the running turn when its task is paused', async () => {
    const { e, repoId, log } = await gemini()
    e.command({ type: 'createTask', task: newTask(repoId, 'Long job', 'HANG until told') })
    await waitFor(e, 'working', (s) => s.sessions.some((x) => x.status === 'working'))
    e.command({ type: 'pauseTask', id: e.state.tasks[0].id })
    await waitFor(e, 'paused', (s) => status(s, 'Long job') === 'paused')
    expect(received(log).some((m) => m.method === 'session/cancel' && m.params!.sessionId === e.state.sessions[0].thread)).toBe(true)
    expect(received(log).every((m) => m.argv || m.jsonrpc === '2.0')).toBe(true)
  })
})

describe('PR Watch', () => {
  it('wakes the session behind a pull request on a new failure, conflict or comment, once each, up to a limit', async () => {
    const { e, repoId } = await setup({ requireApproval: false })
    e.command({ type: 'createTask', task: newTask(repoId, 'Fix login', 'open a pull request') })
    await waitFor(e, 'completion', (s) => status(s, 'Fix login') === 'completed')
    const t = e.state.tasks[0]
    const sid = t.sessionId!
    const ended = e.state.sessions.find((x) => x.id === sid)!.endedAt!
    const at = (ms: number) => new Date(ended + ms).toISOString()
    const ok = <T,>(value: T) => ({ status: 'fulfilled' as const, value })
    const run = (n: number) => ({ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: `https://ci/run/${n}` })
    const pr = (over: object = {}) => ({
      number: 12, title: 'Fix login', body: '', url: 'https://github.com/acme/widget/pull/12', author: null, labels: [], headRefName: t.branch!, baseRefName: 'main',
      isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, statusCheckRollup: [run(1)], additions: 1, deletions: 0, changedFiles: 1, updatedAt: at(1000), ...over,
    })
    const fetched = (prs: object[]) => {
      // The repository is on GitHub. Set each time: a look at the checkout that finishes late (it has no remote) clears it.
      e.state.repos[0].github = 'acme/widget'
      e.state.github[repoId] = { issues: [], prs: [], loading: false, error: null, fetchedAt: Date.now() }
      ;(e as unknown as { onGithubFetched(id: number, i: unknown, p: unknown): void }).onGithubFetched(repoId, ok([]), ok(prs))
    }
    const woken = () => e.state.activity.filter((a) => a.message.startsWith('PR Watch woke')).map((a) => a.message)
    const turns = () => e.transcript(sid).filter((x) => x.kind === 'user' && x.text.startsWith('PR Watch:')).map((x) => x.text)
    const idle = () => waitFor(e, 'the woken turn to end', (s) => !s.sessions.some((x) => x.id === sid && isLive(x.status)) && s.queued[sid] == null)

    // A failing check and a review since the session ended: one wake with both.
    prNotes.mockResolvedValueOnce(new Map([[12, [{ author: 'ana', review: 'CHANGES_REQUESTED', body: 'Handle the empty password.', url: 'https://github.com/acme/widget/pull/12#r1', at: at(500) }]]]))
    fetched([pr()])
    await waitFor(e, 'the wake', () => turns().length === 1)
    expect(prNotes).toHaveBeenCalledWith('acme/widget', [12])
    expect(turns()[0]).toContain('- test: https://ci/run/1')
    expect(turns()[0]).toContain('- @ana requested changes: "Handle the empty password." https://github.com/acme/widget/pull/12#r1')
    expect(woken()).toEqual([`PR Watch woke #${t.id} Fix login: PR #12 Fix login has a failing check (test), a new review or comment (@ana)`])
    expect(e.state.activity.find((a) => a.message.startsWith('PR Watch woke'))).toMatchObject({ sessionId: sid, taskId: t.id })
    await idle()
    // The task stays done; its session did the follow-up.
    expect(status(e.state, 'Fix login')).toBe('completed')

    // The same failure again, and nothing new said: nobody is woken, and the comments aren't read again.
    fetched([pr()])
    await new Promise((r) => setTimeout(r, 200))
    expect(turns()).toHaveLength(1)
    expect(prNotes).toHaveBeenCalledTimes(1)

    // Not while the queue is paused, nor with PR Watch off.
    e.command({ type: 'setSchedulerPaused', paused: true })
    fetched([pr({ mergeable: 'CONFLICTING' })])
    e.command({ type: 'setSchedulerPaused', paused: false })
    e.command({ type: 'updateSettings', settings: { prWatch: false } })
    fetched([pr({ statusCheckRollup: [run(2)] })])
    await new Promise((r) => setTimeout(r, 200))
    expect(turns()).toHaveLength(1)
    e.command({ type: 'updateSettings', settings: { prWatch: true } })

    // A conflict, then new failing runs: a wake each, until the limit.
    fetched([pr({ mergeable: 'CONFLICTING' })])
    await waitFor(e, 'the conflict wake', () => turns().length === 2)
    expect(turns()[1]).toContain('It now conflicts with `main`')
    expect(turns()[1]).not.toContain('Failing checks')
    await idle()
    for (let n = 3; n <= 6; n++) {
      fetched([pr({ statusCheckRollup: [run(n)], mergeable: 'CONFLICTING' })])
      if (n < 6) {
        await waitFor(e, `wake for run ${n}`, () => turns().length === n)
        await idle()
      }
    }
    await waitFor(e, 'the hand-back', (s) => s.activity.some((a) => a.message.startsWith('PR Watch stopped waking')))
    expect(e.state.activity[0]).toMatchObject({ level: 'warning', message: `PR Watch stopped waking #${t.id} Fix login after 5 times: PR #12 Fix login has a failing check (test)` })
    expect(turns()).toHaveLength(5)

    // Kept in the database for the next start, and forgotten once the pull request is merged or closed.
    const stored = (e as unknown as { store: { kv(k: string, d: unknown): Record<string, { wakes: number }> } }).store
    expect(stored.kv('prWatch', {})[`${repoId}:12`]).toMatchObject({ wakes: 6 })
    fetched([])
    expect(stored.kv('prWatch', {})).toEqual({})
  }, 90_000)
})
