// Task queue: approval, drag-and-drop ordering, dependencies, and per-task detail/history.

import { Check, ExternalLink, FolderOpen, GripVertical, ListTodo, Pause, Pencil, Play, Plus, RotateCcw, SquareTerminal, Trash2, X } from 'lucide-react'
import { useState } from 'react'

import type { AppState } from '../../../shared/api'
import type { Id, Task, TaskStatus } from '../../../shared/model'
import { AGENT_LABEL, isActive, isTerminal, isWaiting, TASK_STATUS_LABEL } from '../../../shared/model'
import { PrioritySelect, RepoSelect, WorkflowSelect } from '../components/Dialogs'
import { Markdown } from '../components/Markdown'
import { ActionButtons, Banner, Busy, Card, Chip, DetailHeader, EmptyState, isStopping, KeyValues, PageHeader, Row, SearchInput, Section, Spinner, SplitView, TASK_TONE, TaskBadge, toneBg } from '../components/ui'
import { ago, clock, dateTime, duration, money, spend, used } from '../lib/format'
import { closeDetail, confirmThen, go, openDialog, openGithub, openSession, send, ui, useUi, type Actions } from '../lib/store'

type Filter = 'all' | 'waiting' | 'active' | 'done' | 'failed'
const FILTERS: [Filter, string, (s: TaskStatus) => boolean][] = [
  ['all', 'All', () => true],
  ['waiting', 'Waiting', isWaiting],
  ['active', 'Running', isActive],
  ['done', 'Done', (s) => s === 'completed'],
  ['failed', 'Failed', (s) => s === 'failed' || s === 'cancelled'],
]

const queueOrder = (a: Task, b: Task) => b.priority - a.priority || a.position - b.position || a.createdAt - b.createdAt || a.id - b.id
const PRIORITY_BAR = ['bg-base-content/10', 'bg-base-content/25', 'bg-primary', 'bg-error']

/** What can be done to a task, in two groups: the buttons of its detail and the lines of its right-click menu. */
export function taskMenu(s: AppState, t: Task): [Actions, Actions] {
  const id = t.id
  const session = t.sessionId ? s.sessions.find((x) => x.id === t.sessionId) : undefined
  const stopping = isStopping(s, t.sessionId)
  return [
    [
      t.status === 'draft' && { label: 'Approve', icon: Check, tone: 'primary', run: () => send({ type: 'approveTask', id }) },
      t.status === 'paused' && { label: 'Resume', icon: Play, tone: 'primary', run: () => send({ type: 'resumeTask', id }) },
      t.status === 'failed' && { label: 'Retry', icon: RotateCcw, tone: 'primary', run: () => send({ type: 'retryTask', id }) },
      session && { label: 'Open session', icon: SquareTerminal, run: () => openSession(session.id) },
      (t.status === 'queued' || isActive(t.status)) &&
        (stopping ? { label: 'Stopping…', icon: Busy, disabled: true, run: () => {} } : { label: 'Pause', icon: Pause, run: () => send({ type: 'pauseTask', id }) }),
      (t.status === 'completed' || t.status === 'cancelled') && { label: 'Run again', icon: RotateCcw, run: () => send({ type: 'retryTask', id }) },
    ],
    [
      !isTerminal(t.status) && {
        label: 'Cancel',
        icon: X,
        tone: 'ghost',
        run: () =>
          confirmThen(
            `Cancel task #${id}?`,
            isActive(t.status) ? 'The running Claude Code session will be stopped. The worktree and its branch are kept.' : 'The task will not run. You can run it again later.',
            'Cancel task',
            true,
            [{ type: 'cancelTask', id }],
          ),
      },
      !isActive(t.status) && {
        label: 'Delete',
        icon: Trash2,
        tone: 'danger',
        run: () => confirmThen(`Delete task #${id}?`, 'The task and its history are removed from Fleet Pilot. Its worktree, branch and session transcripts stay on disk.', 'Delete task', true, [{ type: 'deleteTask', id }]),
      },
    ],
  ]
}

export function TasksPage({ s }: { s: AppState }) {
  const selected = useUi((u) => u.selection.task)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [repo, setRepo] = useState<Id | null>(null)
  const task = s.tasks.find((t) => t.id === selected)
  const running = s.tasks.filter((t) => isActive(t.status)).length
  const queued = s.tasks.filter((t) => t.status === 'queued').length
  const drafts = s.tasks.filter((t) => t.status === 'draft').length

  return (
    <>
      <PageHeader
        title="Tasks"
        subtitle={`${running} running · ${queued} queued · ${drafts} awaiting approval`}
        actions={
          <button className="btn btn-sm btn-primary" onClick={() => openDialog({ kind: 'newTask', repoId: repo })}>
            <Plus size={15} /> New task
          </button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map(([f, label, match]) => (
          <Chip key={f} active={filter === f} onClick={() => setFilter(f)} count={s.tasks.filter((t) => match(t.status)).length}>
            {label}
          </Chip>
        ))}
        <div className="ml-auto flex gap-2 max-md:w-full">
          <SearchInput value={search} onChange={setSearch} placeholder="Filter tasks" className="w-48 max-md:min-w-0 max-md:flex-1" />
          <div className="w-44">
            <RepoSelect s={s} value={repo} onChange={setRepo} none="All repositories" />
          </div>
        </div>
      </div>
      <SplitView
        id="tasks"
        list={<TaskList s={s} filter={filter} search={search} repo={repo} selected={selected} />}
        detail={task ? <TaskDetail key={task.id} s={s} t={task} /> : null}
      />
    </>
  )
}

function TaskList({ s, filter, search, repo, selected }: { s: AppState; filter: Filter; search: string; repo: Id | null; selected: Id | null }) {
  const [dragging, setDragging] = useState<Id | null>(null)
  const [over, setOver] = useState<Id | null>(null)
  if (!s.tasks.length) {
    return (
      <div className="surface">
        <EmptyState
          icon={ListTodo}
          title="No tasks yet"
          body="Create a task, or import an issue or pull request from Issues & PRs. Each task runs in its own worktree with one Claude Code session."
          action={
            <button className="btn btn-primary btn-sm" onClick={() => openDialog({ kind: 'newTask' })}>
              <Plus size={15} /> New task
            </button>
          }
        />
      </div>
    )
  }
  const q = search.trim().toLowerCase()
  const match = FILTERS.find(([f]) => f === filter)![2]
  const visible = [...s.tasks]
    .sort(queueOrder)
    .filter((t) => match(t.status) && (repo == null || t.repoId === repo))
    .filter((t) => !q || t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || `#${t.id}` === q)
  if (!visible.length) return <p className="muted py-10 text-center text-sm">No tasks match these filters.</p>

  const waiting = [...s.tasks].sort(queueOrder).filter((t) => isWaiting(t.status)).map((t) => t.id)
  const finished = visible.filter((t) => isTerminal(t.status)).sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt)).slice(0, 150)
  const sections: [string, Task[]][] =
    filter === 'all'
      ? [
          ['Needs approval', visible.filter((t) => t.status === 'draft')],
          ['In progress', visible.filter((t) => isActive(t.status))],
          ['Up next', visible.filter((t) => t.status === 'queued')],
          ['Paused', visible.filter((t) => t.status === 'paused')],
          ['Finished', finished],
        ]
      : [['', visible]]

  return (
    <div className="space-y-5">
      {sections
        .filter(([, list]) => list.length)
        .map(([title, list]) => (
          <div key={title}>
            {title && (
              <div className="section-label mb-1.5 flex items-center gap-2 px-3">
                {title} <span className="opacity-60">{list.length}</span>
              </div>
            )}
            {list.map((t) => {
              const canDrag = isWaiting(t.status)
              const openDeps = s.deps.filter(([a, d]) => a === t.id && s.tasks.find((x) => x.id === d)?.status !== 'completed').length
              const meta = [
                s.repos.find((r) => r.id === t.repoId)?.name ?? 'No repository',
                t.workflow && (s.workflows.find((w) => w.key === t.workflow)?.name ?? t.workflow),
                openDeps > 0 && `waits on ${openDeps} task${openDeps === 1 ? '' : 's'}`,
                t.assignedSession && 'pinned to a session',
                ago(t.updatedAt),
                spend(s.sessions, 0, t.id) > 0 && money(spend(s.sessions, 0, t.id)),
              ].filter(Boolean)
              return (
                <Row
                  key={t.id}
                  selected={selected === t.id}
                  menu={() => taskMenu(s, t)}
                  onClick={() => {
                    ui.set((u) => ({ selection: { ...u.selection, task: t.id } }))
                    send({ type: 'loadTaskEvents', id: t.id })
                  }}
                  className={`group ${over === t.id && dragging !== t.id ? 'shadow-[inset_0_2px_0_var(--color-primary)]' : ''} ${dragging === t.id ? 'opacity-40' : ''}`}
                  draggable={canDrag}
                  onDragStart={(e) => {
                    setDragging(t.id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => {
                    setDragging(null)
                    setOver(null)
                  }}
                  onDragOver={(e) => {
                    if (dragging != null && canDrag) {
                      e.preventDefault()
                      setOver(t.id)
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragging != null && dragging !== t.id) send({ type: 'moveTask', id: dragging, toIndex: waiting.indexOf(t.id) })
                    setDragging(null)
                    setOver(null)
                  }}
                >
                  {canDrag ? <GripVertical size={14} className="-ml-1 shrink-0 cursor-grab opacity-0 transition group-hover:opacity-40 max-md:hidden" /> : <span className="-ml-1 w-3.5 shrink-0 max-md:hidden" />}
                  <span className={`h-8 w-1 shrink-0 rounded-full ${PRIORITY_BAR[t.priority] ?? PRIORITY_BAR[1]}`} title={`Priority ${t.priority}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="faint font-mono text-xs">#{t.id}</span>
                      <span className="truncate text-sm font-medium">{t.title}</span>
                    </div>
                    <div className="faint truncate text-xs">{meta.join(' · ')}</div>
                  </div>
                  {!isStopping(s, t.sessionId) && <QuickAction t={t} />}
                  <TaskBadge status={t.status} stopping={isStopping(s, t.sessionId)} />
                </Row>
              )
            })}
          </div>
        ))}
      {waiting.length > 1 && <p className="faint px-3 text-xs">Drag waiting tasks to reorder the queue. Higher priority always runs first.</p>}
    </div>
  )
}

function QuickAction({ t }: { t: Task }) {
  const act = (e: React.MouseEvent, type: 'approveTask' | 'pauseTask' | 'resumeTask' | 'retryTask') => {
    e.stopPropagation()
    send({ type, id: t.id })
  }
  // Revealed on hover, but also whenever the row or the button has keyboard focus.
  const btn = 'btn btn-ghost btn-xs btn-square opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
  const action = (title: string, type: Parameters<typeof act>[1], icon: React.ReactNode) => (
    <button className={btn} title={title} aria-label={`${title} task #${t.id}`} onClick={(e) => act(e, type)}>
      {icon}
    </button>
  )
  if (t.status === 'draft') return action('Approve', 'approveTask', <Check size={14} />)
  if (t.status === 'paused') return action('Resume', 'resumeTask', <Play size={14} />)
  if (t.status === 'failed') return action('Retry', 'retryTask', <RotateCcw size={14} />)
  if (t.status === 'queued' || isActive(t.status)) return action('Pause', 'pauseTask', <Pause size={14} />)
  return null
}

/** Where a task's review stands, in words. */
function reviewText(s: AppState, t: Task): string {
  const r = t.review!
  const who = AGENT_LABEL[s.sessions.find((x) => x.id === r.reviewer)?.agent ?? 'codex']
  if (r.approved) return `Approved by ${who} in round ${r.round}`
  const of = s.workflows.find((w) => w.key === t.workflow)?.reviewRounds
  return `Round ${r.round}${of ? ` of ${of}` : ''}: ${t.sessionId === r.reviewer ? `${who} is reviewing` : `${who} asked for changes`}`
}

function TaskDetail({ s, t }: { s: AppState; t: Task }) {
  const [editing, setEditing] = useState(false)
  const repo = s.repos.find((r) => r.id === t.repoId)
  const session = t.sessionId ? s.sessions.find((x) => x.id === t.sessionId) : undefined
  const id = t.id
  const [main, end] = taskMenu(s, t)

  return (
    <div>
      <DetailHeader title={t.title} onClose={closeDetail}>
        <TaskBadge status={t.status} stopping={isStopping(s, t.sessionId)} />
        <span className="faint text-xs">
          #{t.id} · created {ago(t.createdAt)}
          {t.attempts > 1 && ` · attempt ${t.attempts}`}
        </span>
      </DetailHeader>

      <div className="flex flex-wrap gap-2">
        <ActionButtons items={main} />
        {!isActive(t.status) && !editing && <button className="btn btn-sm btn-ghost" onClick={() => setEditing(true)}><Pencil size={14} /> Edit</button>}
        <ActionButtons items={end} />
      </div>

      {t.status === 'blocked' && (
        <div className="mt-4">
          <Banner tone="warning" action={<button className="btn btn-xs" onClick={() => go('inbox')}>Open inbox</button>}>
            {AGENT_LABEL[session?.agent ?? t.agent]} is waiting for your answer in the Inbox.
          </Banner>
        </div>
      )}
      {t.error && (
        <div className="mt-4">
          <Banner tone="error">{t.error}</Banner>
        </div>
      )}

      {editing ? <EditTask s={s} t={t} onDone={() => setEditing(false)} /> : null}

      <Section label="Details">
        <KeyValues
          rows={[
            ['Repository', repo?.name ?? '—'],
            ['Workflow', t.workflow ? (s.workflows.find((w) => w.key === t.workflow)?.name ?? t.workflow) : 'None'],
            ...(t.review ? [['Review', reviewText(s, t)] as [string, string]] : []),
            ['Priority', <PrioritySelect key="p" value={t.priority} className="select-xs w-28" onChange={(priority) => send({ type: 'setPriority', id, priority })} />],
            ['Cost so far', money(spend(s.sessions, 0, id))],
            ...(t.sourceNumber != null && t.source !== 'manual'
              ? [
                  [
                    'Source',
                    <span key="s" className="flex items-center gap-2">
                      <button className="link link-primary" onClick={() => t.repoId != null && openGithub(t.repoId, t.sourceNumber!, t.source === 'pr')}>
                        {t.source === 'pr' ? 'Pull request' : 'Issue'} #{t.sourceNumber}
                      </button>
                      {t.sourceUrl && (
                        <button className="btn btn-ghost btn-xs btn-square" title="Open on GitHub" onClick={() => window.api.openExternal(t.sourceUrl!)}>
                          <ExternalLink size={13} />
                        </button>
                      )}
                    </span>,
                  ] as [string, React.ReactNode],
                ]
              : []),
            ...(t.branch ? [['Branch', <span key="b" className="font-mono text-xs">{t.branch}</span>] as [string, React.ReactNode]] : []),
            ...(t.worktree
              ? [
                  [
                    'Worktree',
                    <span key="w" className="flex min-w-0 items-center gap-1">
                      <span className="truncate font-mono text-xs">{t.worktree}</span>
                      <button className="desktop-only btn btn-ghost btn-xs btn-square" title="Open in Explorer" onClick={() => window.api.openPath(t.worktree!)}>
                        <FolderOpen size={13} />
                      </button>
                    </span>,
                  ] as [string, React.ReactNode],
                ]
              : []),
            ...(session ? [['Session', `${AGENT_LABEL[session.agent]} · ${session.status} · ${used(session)}`] as [string, React.ReactNode]] : [['Agent', AGENT_LABEL[t.agent]] as [string, React.ReactNode]]),
            ...(t.startedAt != null
              ? ([
                  ['Started', dateTime(t.startedAt)],
                  [t.finishedAt ? 'Took' : 'Running for', duration((t.finishedAt ?? Date.now()) - t.startedAt)],
                ] as [string, React.ReactNode][])
              : []),
          ]}
        />
      </Section>

      {!editing && t.description.trim() && (
        <Section label={t.source === 'manual' ? 'Instructions' : 'Description'}>
          <Markdown repo={repo?.github}>{t.description}</Markdown>
        </Section>
      )}
      {t.result && (
        <Section label={`${AGENT_LABEL[session?.agent ?? t.agent]}'s summary`}>
          <Card>
            <Markdown repo={repo?.github}>{t.result}</Markdown>
          </Card>
        </Section>
      )}
      <Dependencies s={s} t={t} />
      <Assignment s={s} t={t} />
      <History s={s} t={t} />
    </div>
  )
}

function EditTask({ s, t, onDone }: { s: AppState; t: Task; onDone: () => void }) {
  const [f, setF] = useState({ title: t.title, description: t.description, workflow: t.workflow, priority: t.priority, repoId: t.repoId })
  const locked = t.worktree != null
  return (
    <Section label="Edit task">
      <div className="space-y-3">
        <input className="input input-sm w-full" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        <div className="grid grid-cols-3 gap-2">
          <fieldset disabled={locked} title={locked ? 'The task already has a worktree in this repository' : undefined}>
            <RepoSelect s={s} value={f.repoId} onChange={(repoId) => setF({ ...f, repoId })} />
          </fieldset>
          <WorkflowSelect s={s} value={f.workflow} onChange={(workflow) => setF({ ...f, workflow })} />
          <PrioritySelect value={f.priority} onChange={(priority) => setF({ ...f, priority })} />
        </div>
        <textarea className="textarea textarea-sm h-40 w-full" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <div className="flex gap-2">
          <button
            className="btn btn-sm btn-primary"
            disabled={!f.title.trim()}
            onClick={() => {
              send({ type: 'updateTask', id: t.id, ...f })
              onDone()
            }}
          >
            <Check size={15} /> Save
          </button>
          <button className="btn btn-sm btn-ghost" onClick={onDone}>
            Cancel
          </button>
        </div>
      </div>
    </Section>
  )
}

function Dependencies({ s, t }: { s: AppState; t: Task }) {
  const deps = s.deps.filter(([a]) => a === t.id).map(([, d]) => d)
  const candidates = [...s.tasks].sort(queueOrder).filter((o) => o.id !== t.id && !deps.includes(o.id) && !isTerminal(o.status))
  return (
    <Section label="Runs after">
      {!deps.length && <p className="faint text-sm">No dependencies — runs as soon as a slot is free.</p>}
      <div className="space-y-1">
        {deps.map((d) => {
          const dep = s.tasks.find((x) => x.id === d)
          return (
            <div key={d} className="flex items-center gap-2 text-sm">
              {dep ? <TaskBadge status={dep.status} /> : null}
              <button className="link link-hover min-w-0 flex-1 truncate text-left" onClick={() => ui.set((u) => ({ selection: { ...u.selection, task: d } }))}>
                #{d} {dep?.title ?? '(deleted)'}
              </button>
              <button className="btn btn-ghost btn-xs btn-square" title="Remove dependency" onClick={() => send({ type: 'removeDependency', task: t.id, dependsOn: d })}>
                <X size={13} />
              </button>
            </div>
          )
        })}
      </div>
      {!isTerminal(t.status) && candidates.length > 0 && (
        <select
          className="select select-sm mt-2 w-full max-w-sm"
          value=""
          onChange={(e) => e.target.value && send({ type: 'addDependency', task: t.id, dependsOn: Number(e.target.value) })}
        >
          <option value="">Add dependency…</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.id} {c.title.slice(0, 50)} ({TASK_STATUS_LABEL[c.status]})
            </option>
          ))}
        </select>
      )}
    </Section>
  )
}

function Assignment({ s, t }: { s: AppState; t: Task }) {
  const sessions = s.sessions.filter((x) => t.repoId == null || x.repoId === t.repoId).slice(0, 30)
  return (
    <Section label="Session">
      <select
        className="select select-sm w-full max-w-sm"
        disabled={isActive(t.status)}
        value={t.assignedSession ?? ''}
        onChange={(e) => send({ type: 'assignTask', id: t.id, session: e.target.value || null })}
      >
        <option value="">New session in its own worktree</option>
        {sessions.map((x) => (
          <option key={x.id} value={x.id}>
            {x.title.slice(0, 50)} · {x.status}
          </option>
        ))}
      </select>
      <p className="faint mt-1.5 text-xs">Pin the task to an existing conversation to continue with its context (it runs in that session's folder).</p>
    </Section>
  )
}

function History({ s, t }: { s: AppState; t: Task }) {
  const events = s.taskEvents[t.id]
  return (
    <Section label="History">
      {!events ? (
        <Spinner label="Loading history…" />
      ) : (
        <ul className="space-y-1.5">
          {[...events].reverse().map((ev) => (
            <li key={ev.id} className="flex items-center gap-2.5 text-sm">
              <span className={`size-2 shrink-0 rounded-full ${toneBg(TASK_TONE[ev.status])}`} />
              <span className="faint font-mono text-xs">{clock(ev.at)}</span>
              <span className="font-medium">{TASK_STATUS_LABEL[ev.status]}</span>
              <span className="muted min-w-0 truncate text-xs">{ev.note}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
