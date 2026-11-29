// Everything that happened (lifecycle, tasks, questions, decisions, builds, GitHub, errors,
// manual actions), plus the audit log of every git and gh command.

import { CircleAlert, CircleCheck, GitBranch, History, Info, TriangleAlert } from 'lucide-react'
import { Fragment, useState } from 'react'

import type { AppState } from '../../../shared/api'
import type { Activity, ActivityKind, Level } from '../../../shared/model'
import { ACTIVITY_KINDS } from '../../../shared/model'
import { Badge, Chip, Code, EmptyState, PageHeader, Row, SearchInput, Segmented } from '../components/ui'
import { clock, dateTime, dayLabel } from '../lib/format'
import { openSession, openTask } from '../lib/store'

const LEVEL_ICON = { info: [Info, 'opacity-40'], success: [CircleCheck, 'text-success'], warning: [TriangleAlert, 'text-warning'], error: [CircleAlert, 'text-error'] } as const
const KIND_LABEL: Record<ActivityKind, string> = {
  session: 'Session',
  task: 'Task',
  question: 'Question',
  decision: 'Decision',
  build: 'Build',
  github: 'GitHub',
  git: 'Git',
  error: 'Error',
  manual: 'Manual',
  system: 'System',
}

export function ActivityRow({ a, s }: { a: Activity; s: AppState }) {
  const [Icon, cls] = LEVEL_ICON[a.level as Level]
  const open = a.sessionId ? () => openSession(a.sessionId!) : a.taskId != null ? () => openTask(a.taskId!) : undefined
  return (
    <Row onClick={open} className={`py-2 ${open ? '' : 'cursor-default'}`}>
      <Icon size={14} className={`shrink-0 ${cls}`} />
      <span className="faint w-11 shrink-0 font-mono text-xs">{clock(a.at)}</span>
      {/* A phone has room for the message or the labels, not both: the message wins and wraps. */}
      <span className="min-w-0 flex-1 truncate text-sm max-md:line-clamp-2 max-md:whitespace-normal" title={a.message}>
        {a.message}
      </span>
      {a.repoId != null && <span className="faint shrink-0 text-xs max-md:hidden">{s.repos.find((r) => r.id === a.repoId)?.name}</span>}
      <span className="faint w-16 shrink-0 text-right text-xs max-md:hidden">{KIND_LABEL[a.kind]}</span>
    </Row>
  )
}

export function ActivityPage({ s }: { s: AppState }) {
  const [tab, setTab] = useState<'feed' | 'audit'>('feed')
  const [kind, setKind] = useState<ActivityKind | null>(null)
  const [problems, setProblems] = useState(false)
  const [search, setSearch] = useState('')
  const q = search.toLowerCase()
  const items = s.activity.filter((a) => (!kind || a.kind === kind) && (!problems || a.level === 'warning' || a.level === 'error') && (!q || a.message.toLowerCase().includes(q)))
  const audit = s.gitAudit.filter((a) => !q || a.command.toLowerCase().includes(q) || a.actor.includes(q))

  return (
    <>
      <PageHeader title="Activity" subtitle="Everything that happened, newest first." actions={<SearchInput value={search} onChange={setSearch} placeholder="Filter" className="w-52" />} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented value={tab} onChange={setTab} options={[['feed', 'Feed'], ['audit', 'Git audit']]} />
        {tab === 'feed' && (
          <>
            <div className="mx-1 h-5 w-px bg-base-content/10" />
            <Chip active={!kind} onClick={() => setKind(null)}>All</Chip>
            {ACTIVITY_KINDS.map((k) => (
              <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
                {KIND_LABEL[k]}
              </Chip>
            ))}
            <label className="ml-2 flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="checkbox checkbox-xs" checked={problems} onChange={(e) => setProblems(e.target.checked)} /> Warnings & errors
            </label>
          </>
        )}
      </div>
      <div className="page-scroll scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
        {tab === 'feed' ? (
          !items.length ? (
            <div className="surface">
              <EmptyState icon={History} title="Nothing here yet" body="Session lifecycle, task changes, questions, decisions, builds, GitHub updates and errors appear here as they happen." />
            </div>
          ) : (
            <div className="surface p-2">
              {items.map((a, i) => {
                const day = dayLabel(a.at)
                return (
                  <Fragment key={a.id || `${a.at}-${i}`}>
                    {(i === 0 || dayLabel(items[i - 1].at) !== day) && <div className="section-label px-3 pt-3 pb-1">{day}</div>}
                    <ActivityRow a={a} s={s} />
                  </Fragment>
                )
              })}
            </div>
          )
        ) : !audit.length ? (
          <div className="surface">
            <EmptyState icon={GitBranch} title="No git actions yet" body="Every git and gh command Craft Pilot runs, and every one an agent runs, is recorded here." />
          </div>
        ) : (
          <div className="space-y-2">
            {audit.map((a) => (
              <div key={a.id} className="surface p-3">
                <div className="flex items-center gap-2">
                  <GitBranch size={14} className={a.exitCode != null && a.exitCode !== 0 ? 'text-error' : 'opacity-40'} />
                  <code className="min-w-0 flex-1 truncate font-mono text-[13px]" title={a.command}>
                    {a.command}
                  </code>
                  <span className="muted text-xs">{a.actor.startsWith('agent:') ? 'Claude' : 'Craft Pilot'}</span>
                  {a.exitCode === 0 ? <Badge tone="success">ok</Badge> : a.exitCode == null ? <Badge tone="info">agent</Badge> : <Badge tone="error">exit {a.exitCode}</Badge>}
                  <span className="faint text-xs">{dateTime(a.at)}</span>
                </div>
                <div className="faint mt-1 truncate pl-6 font-mono text-xs">
                  {s.repos.find((r) => r.id === a.repoId)?.name} {a.cwd}
                </div>
                {a.output.trim() && (
                  <details className="mt-1 pl-6">
                    <summary className="faint cursor-pointer text-xs">Output</summary>
                    <div className="mt-1">
                      <Code maxHeight={200}>{a.output}</Code>
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
