import { CalendarDays, CircleCheck, CircleDollarSign, CircleX, FolderGit2, GitPullRequest, Inbox, ListTodo, Plus, SquareTerminal } from 'lucide-react'

import type { AppState } from '../../../shared/api'
import { LOW_DISK_BYTES } from '../../../shared/api'
import { summarizeChecks } from '../../../shared/github'
import { activeAccount, AGENT_LABEL, isLive, nonStopSessions, questionSummary } from '../../../shared/model'
import { ActivityRow } from './Activity'
import { CheckIcon, githubMenu } from './Github'
import { decisionCount } from './Inbox'
import { sessionMenu } from './Sessions'
import { taskMenu } from './Tasks'
import { limitBanner, UsageCard } from '../components/Usage'
import { Badge, Banner, Card, Dot, EmptyState, PageHeader, Row, SESSION_TONE, Sparkline, Spinner, Stat } from '../components/ui'
import { ago, bytes, duration, money, spend, startOfToday } from '../lib/format'
import { confirmFreeSpace, go, openDialog, openGithub, openSession, openTask, send } from '../lib/store'

function greeting() {
  const h = new Date().getHours()
  return `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}. Here's what your agents are up to.`
}

/** Which repositories are worked on non-stop, with a way to stop. Shown on Overview and Issues & PRs. */
export function nonStopBanner(s: AppState) {
  const ids = Object.keys(s.nonStop).map(Number)
  const names = ids.map((id) => s.repos.find((r) => r.id === id)?.name).filter(Boolean)
  if (!names.length) return null
  const stop = () => ids.forEach((repoId) => send({ type: 'setNonStop', repoId, issues: false, prs: false }))
  const actions = (
    <div className="flex shrink-0 gap-1">
      {nonStopSessions(s).length > 0 && <button className="btn btn-xs btn-ghost" onClick={() => openDialog({ kind: 'messageNonStop' })}>Message all</button>}
      <button className="btn btn-xs btn-ghost" onClick={stop}>Stop</button>
    </div>
  )
  return (
    <Banner key="n" tone="success" action={actions}>
      Working non-stop on {names.join(', ')}: open issues and pull requests become tasks as agents free up, {s.settings.maxConcurrent} at a time.
      {s.settings.schedulerPaused && ' Waiting while the queue is paused.'}
    </Banner>
  )
}

export function EnvironmentBanners({ s }: { s: AppState }) {
  const other = s.settings.agent === 'claude' ? null : s.env[s.settings.agent]
  const items = [
    limitBanner(s),
    s.env.claude?.ok === false && <Banner key="c" tone="error">Claude Code CLI unavailable: {s.env.claude.detail}</Banner>,
    // The other agents are optional: a missing CLI only matters once new work is set to start with it.
    other?.ok === false && <Banner key="x" tone="warning" action={<button className="btn btn-xs btn-ghost" onClick={() => go('settings')}>Settings</button>}>New work starts with {AGENT_LABEL[s.settings.agent]}, but its CLI is unavailable: {other.detail}</Banner>,
    s.env.gh?.ok === false && <Banner key="g" tone="warning">GitHub CLI not ready ({s.env.gh.detail}). Run `gh auth login` to see issues and pull requests.</Banner>,
    s.disk && (s.disk.freeing || s.disk.free < LOW_DISK_BYTES) && (
      <Banner key="d" tone="warning" action={s.disk.freeing ? undefined : <button className="btn btn-xs btn-ghost" onClick={confirmFreeSpace}>Free space</button>}>
        {s.disk.freeing ? 'Deleting build output from idle worktrees…' : `The disk the agents work on has ${bytes(s.disk.free)} free. Builds fail when it is full.`}
      </Banner>
    ),
    s.env.git?.ok === false && <Banner key="t" tone="error">Git unavailable: {s.env.git.detail}</Banner>,
    nonStopBanner(s),
    s.settings.schedulerPaused && (
      <Banner key="p" tone="info" action={<button className="btn btn-xs btn-ghost" onClick={() => send({ type: 'setSchedulerPaused', paused: false })}>Resume</button>}>
        The queue is paused. Running sessions continue, but no new tasks start.
      </Banner>
    ),
  ].filter(Boolean)
  return items.length ? <div className="mb-5 space-y-2">{items}</div> : null
}

export function OverviewPage({ s }: { s: AppState }) {
  const today = startOfToday()
  const live = s.sessions.filter((x) => isLive(x.status))
  const pending = s.questions.filter((q) => q.status === 'pending')
  const queued = s.tasks.filter((t) => t.status === 'queued').length
  const drafts = s.tasks.filter((t) => t.status === 'draft')
  const decisions = decisionCount(s)
  const doneToday = s.tasks.filter((t) => t.status === 'completed' && (t.finishedAt ?? 0) >= today).length
  const failed = s.tasks.filter((t) => t.status === 'failed')
  const prs = Object.entries(s.github).flatMap(([rid, g]) => g.prs.map((pr) => ({ rid: Number(rid), pr })))
  const r = s.resources

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle={greeting()}
        actions={
          <>
            <button className="btn btn-sm" onClick={() => openDialog({ kind: 'newSession' })}>
              <SquareTerminal size={15} /> New session
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => openDialog({ kind: 'newTask' })}>
              <Plus size={15} /> New task
            </button>
          </>
        }
      />
      <div className="page-scroll scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
        <EnvironmentBanners s={s} />
        {!s.repos.length ? (
          <div className="surface">
            <EmptyState
              icon={FolderGit2}
              title="Register your first repository"
              body="Fleet Pilot works on local Git checkouts. Add one to import its issues and pull requests and run Claude Code sessions in isolated worktrees."
              action={
                <button className="btn btn-primary btn-sm" onClick={() => go('repos')}>
                  <Plus size={15} /> Add repository
                </button>
              }
            />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Stat icon={SquareTerminal} label="Active sessions" value={live.length} sub={`of ${s.settings.maxConcurrent} slots`} tone="primary" onClick={() => go('sessions')} />
              <Stat icon={Inbox} label="Needs your input" value={decisions} sub={decisions ? 'open the Inbox' : 'all clear'} tone="warning" onClick={() => go('inbox')} />
              <Stat icon={ListTodo} label="Queued" value={queued} sub={queued ? 'waiting for a free slot' : ''} tone="info" onClick={() => go('tasks')} />
              <Stat icon={CircleCheck} label="Completed today" value={doneToday} tone="success" onClick={() => go('tasks')} />
              <Stat icon={CircleX} label="Failed" value={failed.length} sub={failed.length ? 'retry from Tasks' : ''} tone="error" onClick={() => go('tasks')} />
              <Stat icon={GitPullRequest} label="Open pull requests" value={prs.length} sub={`${s.repos.length} repositories`} tone="neutral" onClick={() => go('github')} />
              <Stat icon={CircleDollarSign} label="Spent today" value={money(spend(s.sessions, today))} sub={`${s.sessions.filter((x) => x.startedAt >= today).length} sessions started`} tone="neutral" onClick={() => go('sessions')} />
              <Stat icon={CalendarDays} label="Spent in 7 days" value={money(spend(s.sessions, today - 6 * 86_400_000))} sub="today and the six days before" tone="neutral" onClick={() => go('sessions')} />
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-4">
                <Card list title="Active sessions" action={<button className="btn btn-ghost btn-xs" onClick={() => go('sessions')}>View all</button>}>
                  {!live.length && <p className="muted px-3 text-sm">No agents are running. Queue a task or start a session to get going.</p>}
                  {live.map((sess) => {
                    const current = [...s.segments].reverse().find((g) => g.sessionId === sess.id && g.end == null)?.label ?? ''
                    const stalled = s.stalled.includes(sess.id)
                    const res = s.resources.perSession[sess.id]
                    return (
                      <Row key={sess.id} onClick={() => openSession(sess.id)} menu={() => sessionMenu(s, sess)}>
                        <Dot tone={stalled ? 'warning' : SESSION_TONE[sess.status]} pulse={sess.status === 'working' && !stalled} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{sess.title}</div>
                          <div className="faint truncate text-xs">
                            {s.repos.find((x) => x.id === sess.repoId)?.name ?? 'No repository'} · {stalled ? 'No output for a while — may be stalled' : current}
                          </div>
                        </div>
                        {sess.status === 'waiting' && <Badge tone="warning">Needs input</Badge>}
                        {res && res.processes > 0 && <span className="faint text-xs tabular-nums">{Math.round(res.cpu / r.cores)}% · {bytes(res.memory)}</span>}
                        <span className="muted font-mono text-xs tabular-nums">{duration(Date.now() - sess.startedAt)}</span>
                      </Row>
                    )
                  })}
                </Card>
                <Card list title="Recent activity" action={<button className="btn btn-ghost btn-xs" onClick={() => go('activity')}>View all</button>}>
                  {!s.activity.length && <p className="muted px-3 text-sm">Nothing yet. Session, task and GitHub activity shows up here.</p>}
                  {s.activity.slice(0, 10).map((a) => (
                    <ActivityRow key={a.id} a={a} s={s} />
                  ))}
                </Card>
              </div>

              <div className="min-w-0 space-y-4">
                {(decisions > 0 || failed.length > 0) && (
                  <Card list title="Needs your attention">
                    {drafts.slice(0, 5).map((t) => (
                      <Row key={t.id} onClick={() => go('inbox')} menu={() => taskMenu(s, t)}>
                        <ListTodo size={15} className="shrink-0 text-info" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">
                            #{t.id} {t.title}
                          </div>
                          <div className="faint truncate text-xs">Waiting for your approval</div>
                        </div>
                      </Row>
                    ))}
                    {pending.slice(0, 5).map((q) => (
                      <Row key={q.id} onClick={() => go('inbox')}>
                        <Inbox size={15} className="shrink-0 text-warning" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">{questionSummary(q)}</div>
                          <div className="faint truncate text-xs">
                            {s.sessions.find((x) => x.id === q.sessionId)?.title} · {ago(q.createdAt)}
                          </div>
                        </div>
                      </Row>
                    ))}
                    {failed.slice(0, 5).map((t) => (
                      <Row key={t.id} onClick={() => openTask(t.id)} menu={() => taskMenu(s, t)}>
                        <CircleX size={15} className="shrink-0 text-error" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">
                            #{t.id} {t.title}
                          </div>
                          <div className="faint truncate text-xs">{t.error ?? 'Failed'}</div>
                        </div>
                      </Row>
                    ))}
                  </Card>
                )}
                <UsageCard account={activeAccount(s)} named={s.accounts.length > 1} />
                <Card title="System" action={<button className="btn btn-ghost btn-xs" onClick={() => go('settings')}>Limits</button>}>
                  {!r.available ? (
                    <Spinner label="Sampling CPU and memory…" />
                  ) : (
                    <div className="space-y-3">
                      {[
                        ['CPU', `${Math.round(r.cpu)}%`, r.history.map((h) => h.cpu), 'text-primary'],
                        ['Memory', `${bytes(r.memUsed)} / ${bytes(r.memTotal)}`, r.history.map((h) => h.mem * 100), 'text-info'],
                      ].map(([label, value, series, cls]) => (
                        <div key={label as string} className="grid grid-cols-[150px_1fr] items-center gap-3">
                          <div>
                            <div className="faint text-xs">{label as string}</div>
                            <div className="text-sm font-semibold whitespace-nowrap tabular-nums">{value as string}</div>
                          </div>
                          <Sparkline values={series as number[]} className={cls as string} height={36} />
                        </div>
                      ))}
                      <p className="faint text-xs">Agents use {Math.round(r.history.at(-1)?.agentsCpu ?? 0)}% of total CPU</p>
                    </div>
                  )}
                </Card>
                <Card list title="Pending pull requests" action={<button className="btn btn-ghost btn-xs" onClick={() => go('github')}>Open</button>}>
                  {!prs.length && (Object.values(s.github).some((g) => g.loading) ? <div className="px-3"><Spinner label="Loading pull requests…" /></div> : <p className="muted px-3 text-sm">No open pull requests.</p>)}
                  {prs
                    .filter(({ pr }) => !pr.isDraft)
                    .sort((a, b) => b.pr.updatedAt.localeCompare(a.pr.updatedAt))
                    .slice(0, 6)
                    .map(({ rid, pr }) => (
                      <Row key={`${rid}-${pr.number}`} onClick={() => openGithub(rid, pr.number, true)} menu={() => githubMenu(s, rid, pr, true)}>
                        <CheckIcon sum={summarizeChecks(pr.statusCheckRollup)} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">{pr.title}</div>
                          <div className="faint truncate text-xs">
                            {s.repos.find((x) => x.id === rid)?.name} #{pr.number} · {(pr.reviewDecision || 'no review').toLowerCase().replace(/_/g, ' ')}
                          </div>
                        </div>
                      </Row>
                    ))}
                </Card>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  )
}
