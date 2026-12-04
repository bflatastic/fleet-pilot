// Issues and pull requests across every registered repository, with one-click agent workflows.
// Every GitHub write goes through a confirmation dialog.

import { CircleCheck, CircleDot, CircleX, Clock, Copy, ExternalLink, GitMerge, GitPullRequest, Infinity as NonStop, Layers, MessageSquare, Play, Plus, RefreshCw, Tag, ThumbsUp, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import type { AppState } from '../../../shared/api'
import { prKey } from '../../../shared/api'
import type { CheckSummary, Issue, PullRequest, WriteOp } from '../../../shared/github'
import { checkLabel, checkState, checkUrl, hasConflicts, summarizeChecks } from '../../../shared/github'
import type { Id } from '../../../shared/model'
import { AGENT_LABEL, WORKFLOW_FIX, WORKFLOW_TRIAGE } from '../../../shared/model'
import { coderOf, RepoSelect } from '../components/Dialogs'
import { PullRequestChanges } from '../components/Changes'
import { Markdown } from '../components/Markdown'
import { ActionButtons, Avatar, Badge, Banner, Busy, Card, DetailHeader, EmptyState, isStopping, LabelChip, PageHeader, Row, SearchInput, Section, Segmented, Spinner, SplitView, TaskBadge } from '../components/ui'
import { ago, agoIso } from '../lib/format'
import { nonStopBanner } from './Overview'
import { closeDetail, go, openDialog, openGithub, openTask, send, toast, ui, useUi, type Action, type Actions } from '../lib/store'

export function CheckIcon({ sum }: { sum: CheckSummary }) {
  const title = `${sum.passed} passed · ${sum.failed} failed · ${sum.pending} pending`
  if (sum.failed) return <CircleX size={15} className="shrink-0 text-error" aria-label={title} />
  if (sum.pending) return <Clock size={15} className="shrink-0 text-warning" aria-label={title} />
  if (sum.passed) return <CircleCheck size={15} className="shrink-0 text-success" aria-label={title} />
  return <CircleDot size={15} className="shrink-0 opacity-30" aria-label="No checks" />
}

/** Rows rendered at first, and added by "Show more". */
const PAGE = 100

function ReviewBadge({ decision }: { decision: string | null }) {
  if (decision === 'APPROVED') return <Badge tone="success">Approved</Badge>
  if (decision === 'CHANGES_REQUESTED') return <Badge tone="error">Changes requested</Badge>
  if (decision === 'REVIEW_REQUIRED') return <Badge tone="neutral">Review required</Badge>
  return null
}

/** Workflow key if the developer still has it configured. */
const workflow = (s: AppState, key: string) => (s.workflows.some((w) => w.key === key) ? key : null)
/** Who a workflow's tasks start with. */
const agentFor = (s: AppState, key: string) => AGENT_LABEL[coderOf(s, workflow(s, key)) ?? s.settings.agent]
const agentTasks = (s: AppState, repo: Id, n: number) => s.tasks.filter((t) => t.repoId === repo && t.sourceNumber === n).sort((a, b) => b.createdAt - a.createdAt)

const onGithub = (url: string): Action => ({ label: 'Open on GitHub', icon: ExternalLink, tone: 'ghost', run: () => window.api.openExternal(url) })

/**
 * A GitHub write as an action: it asks first (`open`), and while it runs it shows `doing` with a
 * spinner and can't be started again.
 */
function write(s: AppState, rid: Id, n: number, kind: WriteOp['kind'], label: string, doing: string, icon: Action['icon'], open: () => void, more: Partial<Action> = {}): Action {
  const busy = s.githubWrites.some((w) => w.repoId === rid && w.number === n && w.kind === kind)
  return { ...more, label: busy ? doing : label, icon: busy ? Busy : icon, disabled: busy || more.disabled, run: open }
}

/**
 * What can be done to a pull request, in two groups: work for an agent, then what is written to
 * GitHub (each asks first). The buttons of its detail and the lines of its right-click menu.
 */
function prActions(s: AppState, rid: Id, pr: PullRequest): [Actions, Actions] {
  const n = pr.number
  const canMerge = !pr.isDraft && !hasConflicts(pr)
  return [
    [
      {
        label: `Review with ${agentFor(s, 'pr-review')}`,
        hint: 'Creates an approved PR-review task that starts right away',
        icon: Play,
        tone: 'primary',
        run: () => {
          send({ type: 'importFromGithub', repoId: rid, number: n, isPr: true, workflow: workflow(s, 'pr-review'), startNow: true })
          toast('info', `Queued a review of PR #${n}`)
        },
      },
      {
        label: 'Create task',
        icon: Plus,
        run: () => {
          send({ type: 'importFromGithub', repoId: rid, number: n, isPr: true, workflow: null, startNow: false })
          toast('info', `Created a task for PR #${n}`)
        },
      },
      onGithub(pr.url),
    ],
    [
      write(s, rid, n, 'merge', 'Merge…', 'Merging…', GitMerge, () => openDialog({ kind: 'merge', repoId: rid, number: n, title: pr.title }), { tone: 'caution', disabled: !canMerge, hint: canMerge ? undefined : 'Drafts and conflicting PRs cannot be merged here' }),
      write(s, rid, n, 'approve', 'Approve…', 'Approving…', ThumbsUp, () => openDialog({ kind: 'approve', repoId: rid, number: n })),
      write(s, rid, n, 'comment', 'Comment…', 'Commenting…', MessageSquare, () => openDialog({ kind: 'comment', repoId: rid, number: n, isPr: true })),
      write(s, rid, n, 'closePr', 'Close…', 'Closing…', X, () => openDialog({ kind: 'close', repoId: rid, number: n, isPr: true }), { tone: 'ghost' }),
    ],
  ]
}

/** The same for an issue. */
function issueActions(s: AppState, rid: Id, issue: Issue): [Actions, Actions] {
  const n = issue.number
  return [
    [
      {
        label: `Fix with ${agentFor(s, WORKFLOW_FIX)}`,
        hint: 'Creates an approved bug-fix task that starts right away',
        icon: Play,
        tone: 'primary',
        run: () => {
          send({ type: 'importFromGithub', repoId: rid, number: n, isPr: false, workflow: workflow(s, WORKFLOW_FIX), startNow: true })
          toast('info', `Queued a fix for #${n}`)
        },
      },
      { label: 'Triage', hint: 'Runs the issue-triage workflow; the clear bugs go on to Bug fix, feature requests to Feature implementation', icon: Tag, run: () => send({ type: 'importFromGithub', repoId: rid, number: n, isPr: false, workflow: workflow(s, WORKFLOW_TRIAGE), startNow: true }) },
      {
        label: 'Create task',
        icon: Plus,
        run: () => {
          send({ type: 'importFromGithub', repoId: rid, number: n, isPr: false, workflow: null, startNow: false })
          toast('info', `Created a task for #${n}`)
        },
      },
    ],
    [
      onGithub(issue.url),
      write(s, rid, n, 'comment', 'Comment…', 'Commenting…', MessageSquare, () => openDialog({ kind: 'comment', repoId: rid, number: n, isPr: false })),
      write(s, rid, n, 'closeIssue', 'Close…', 'Closing…', X, () => openDialog({ kind: 'close', repoId: rid, number: n, isPr: false }), { tone: 'ghost' }),
    ],
  ]
}

/** The right-click menu of a pull request or an issue: its actions, and its link to copy. */
export const githubMenu = (s: AppState, rid: Id, item: Issue | PullRequest, isPr: boolean): Actions[] => [
  ...(isPr ? prActions(s, rid, item as PullRequest) : issueActions(s, rid, item as Issue)),
  [
    {
      label: 'Copy link',
      icon: Copy,
      run: () => {
        window.api.copy(item.url)
        toast('info', 'Link copied')
      },
    },
  ],
]

export function GithubPage({ s }: { s: AppState }) {
  const sel = useUi((u) => u.selection.github)
  const [issuesTab, setIssuesTab] = useState(sel ? !sel[2] : false)
  const [repo, setRepo] = useState<Id | null>(null)
  const [search, setSearch] = useState('')
  const [label, setLabel] = useState('')
  const [author, setAuthor] = useState('')
  const [hideDrafts, setHideDrafts] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const showIssues = sel ? !sel[2] : issuesTab
  const loading = Object.values(s.github).some((g) => g.loading)
  const fetched = Math.max(0, ...Object.values(s.github).map((g) => g.fetchedAt ?? 0))
  const ghRepos = s.repos.filter((r) => r.github)
  const inScope = ([rid]: [string, unknown]) => repo == null || Number(rid) === repo

  const prs = useMemo(() => Object.entries(s.github).filter(inScope).flatMap(([rid, g]) => g.prs.map((pr) => ({ rid: Number(rid), pr }))), [s.github, repo])
  const issues = useMemo(() => Object.entries(s.github).filter(inScope).flatMap(([rid, g]) => g.issues.map((issue) => ({ rid: Number(rid), issue }))), [s.github, repo])
  const items = showIssues ? issues.map(({ rid, issue }) => ({ rid, item: issue as Issue | PullRequest })) : prs.map(({ rid, pr }) => ({ rid, item: pr as Issue | PullRequest }))
  const labels = [...new Set(items.flatMap(({ item }) => item.labels.map((l) => l.name)))].sort()
  const authors = [...new Set(items.map(({ item }) => item.author?.login).filter(Boolean) as string[])].sort()
  const q = search.trim().toLowerCase()
  const visible = items
    .filter(({ item }) => !q || item.title.toLowerCase().includes(q) || `#${item.number}` === q || String(item.number) === q || item.author?.login.toLowerCase().includes(q))
    .filter(({ item }) => !label || item.labels.some((l) => l.name === label))
    .filter(({ item }) => !author || item.author?.login === author)
    .filter(({ item }) => !(hideDrafts && 'isDraft' in item && item.isDraft))
    .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt))

  const setTab = (issuesNext: boolean) => {
    setIssuesTab(issuesNext)
    setLabel('')
    ui.set((u) => ({ selection: { ...u.selection, github: null } }))
  }
  const selected = sel ? s.github[sel[0]]?.[sel[2] ? 'prs' : 'issues'].find((x) => x.number === sel[1]) : undefined
  const nonStop = nonStopBanner(s)

  return (
    <>
      <PageHeader
        title="Issues & PRs"
        subtitle={fetched ? `Across ${ghRepos.length} repositories · updated ${ago(fetched)}` : loading ? 'Loading from GitHub…' : 'Open issues and pull requests from your repositories'}
        actions={
          <button className="btn btn-sm" disabled={loading} onClick={() => send({ type: 'refreshGithub', repoId: repo })}>
            {loading ? <span className="loading loading-spinner loading-xs" /> : <RefreshCw size={14} />} Refresh
          </button>
        }
      />
      {!ghRepos.length ? (
        <div className="surface">
          <EmptyState
            icon={GitPullRequest}
            title="No GitHub repositories"
            body="Register a repository whose origin remote points at GitHub, and make sure the GitHub CLI is signed in (gh auth login)."
            action={<button className="btn btn-primary btn-sm" onClick={() => go('repos')}><Plus size={15} /> Add repository</button>}
          />
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Segmented<'prs' | 'issues'> value={showIssues ? 'issues' : 'prs'} onChange={(v) => setTab(v === 'issues')} options={[['prs', `Pull requests  ${prs.length}`], ['issues', `Issues  ${issues.length}`]]} />
            <div className="w-44">
              <RepoSelect s={s} value={repo} onChange={setRepo} none="All repositories" />
            </div>
            <select className="select select-sm w-40" value={label} onChange={(e) => setLabel(e.target.value)}>
              <option value="">All labels</option>
              {labels.map((l) => <option key={l}>{l}</option>)}
            </select>
            <select className="select select-sm w-40" value={author} onChange={(e) => setAuthor(e.target.value)}>
              <option value="">All authors</option>
              {authors.map((a) => <option key={a}>{a}</option>)}
            </select>
            {!showIssues && (
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="checkbox checkbox-xs" checked={hideDrafts} onChange={(e) => setHideDrafts(e.target.checked)} /> Hide drafts
              </label>
            )}
            <button
              className="btn btn-sm"
              disabled={repo == null || !visible.length}
              title={repo == null ? 'Pick a repository first' : 'Hand the listed ones to one agent, in one session'}
              onClick={() => repo != null && openDialog({ kind: 'batch', repoId: repo, numbers: visible.map(({ item }) => item.number), isPr: !showIssues, workflow: showIssues ? WORKFLOW_TRIAGE : 'pr-review' })}
            >
              <Layers size={14} /> One agent for these
            </button>
            <button
              className={`btn btn-sm ${repo != null && s.nonStop[repo] ? 'btn-success btn-soft' : ''}`}
              disabled={repo == null}
              title={repo == null ? 'Pick a repository first' : 'Keep working through its issues and pull requests until you stop it'}
              onClick={() => repo != null && openDialog({ kind: 'nonStop', repoId: repo })}
            >
              <NonStop size={14} /> {repo != null && s.nonStop[repo] ? 'Non-stop: on' : 'Work non-stop'}
            </button>
            <div className="ml-auto max-md:w-full">
              <SearchInput value={search} onChange={setSearch} placeholder="Search title, #number, author" className="w-64 max-md:w-full" />
            </div>
          </div>
          {nonStop && <div className="mb-2">{nonStop}</div>}
          {Object.entries(s.github)
            .filter(([rid, g]) => g.error && inScope([rid, g]))
            .map(([rid, g]) => (
              <div key={rid} className="mb-2">
                <Banner tone="error">
                  {s.repos.find((r) => r.id === Number(rid))?.name}: {g.error}
                </Banner>
              </div>
            ))}
          <SplitView
            id="github"
            list={
              <div>
                {!visible.length && (
                  <div className="py-12 text-center">
                    {Object.values(s.github).some((g) => g.loading && !g.fetchedAt) ? <Spinner label="Loading…" /> : <p className="muted text-sm">{showIssues ? 'No open issues match.' : 'No open pull requests match.'}</p>}
                  </div>
                )}
                {/* A busy repository has hundreds of open pull requests: the list grows on request, and the filters search all of them. */}
                {visible.slice(0, shown).map(({ rid, item }) => (
                  <ItemRow key={`${rid}-${item.number}`} s={s} rid={rid} item={item} isPr={!showIssues} selected={sel?.[0] === rid && sel[1] === item.number} />
                ))}
                {visible.length > shown && (
                  <button className="btn btn-ghost btn-sm mt-2 w-full" onClick={() => setShown(shown + PAGE)}>
                    Show {Math.min(PAGE, visible.length - shown)} more ({visible.length - shown} not shown)
                  </button>
                )}
              </div>
            }
            detail={
              sel && selected ? (
                sel[2] ? <PrDetail key={prKey(sel[0], sel[1])} s={s} rid={sel[0]} pr={selected as PullRequest} /> : <IssueDetail key={prKey(sel[0], sel[1])} s={s} rid={sel[0]} issue={selected as Issue} />
              ) : null
            }
          />
        </>
      )}
    </>
  )
}

export function ItemRow({ s, rid, item, isPr, selected }: { s: AppState; rid: Id; item: Issue | PullRequest; isPr: boolean; selected: boolean }) {
  const pr = isPr ? (item as PullRequest) : null
  const task = agentTasks(s, rid, item.number)[0]
  return (
    <Row selected={selected} onClick={() => openGithub(rid, item.number, isPr)} menu={() => githubMenu(s, rid, item, isPr)}>
      {pr ? <CheckIcon sum={summarizeChecks(pr.statusCheckRollup)} /> : <CircleDot size={15} className="shrink-0 text-success" />}
      <div className="min-w-0 flex-1">
        <div className={`truncate text-sm font-medium ${pr?.isDraft ? 'opacity-60' : ''}`}>{item.title}</div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
          <span className="faint truncate text-xs">
            {s.repos.find((r) => r.id === rid)?.name} #{item.number} · {item.author?.login} · {agoIso(item.updatedAt)}
          </span>
          {item.labels.slice(0, 3).map((l) => <LabelChip key={l.name} name={l.name} color={l.color} />)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {pr?.isDraft && <Badge tone="ghost">Draft</Badge>}
        {pr && <ReviewBadge decision={pr.reviewDecision} />}
        {pr && hasConflicts(pr) && <Badge tone="error">Conflicts</Badge>}
        {!pr && (item as Issue).assignees.slice(0, 3).map((a) => <Avatar key={a.login} name={a.login} />)}
        {task && <TaskBadge status={task.status} stopping={isStopping(s, task.sessionId)} />}
      </div>
    </Row>
  )
}

function AgentWork({ s, rid, n, title }: { s: AppState; rid: Id; n: number; title: string }) {
  const tasks = agentTasks(s, rid, n)
  if (!tasks.length) return null
  return (
    <Section label={title}>
      <div className="space-y-2">
        {tasks.map((t) => (
          <Card key={t.id}>
            <div className="flex items-center gap-2 text-sm">
              <TaskBadge status={t.status} stopping={isStopping(s, t.sessionId)} />
              <button className="link link-hover" onClick={() => openTask(t.id)}>
                Task #{t.id} · {t.workflow ? (s.workflows.find((w) => w.key === t.workflow)?.name ?? t.workflow) : 'no workflow'}
              </button>
              <span className="faint ml-auto text-xs">{ago(t.updatedAt)}</span>
            </div>
            {t.result && <Markdown className="mt-3" repo={s.repos.find((r) => r.id === rid)?.github}>{t.result}</Markdown>}
            {!t.result && t.error && <div className="mt-3"><Banner tone="error">{t.error.slice(0, 300)}</Banner></div>}
          </Card>
        ))}
      </div>
    </Section>
  )
}


function PrDetail({ s, rid, pr }: { s: AppState; rid: Id; pr: PullRequest }) {
  const n = pr.number
  // The diff is read from GitHub only when asked for: it can be large.
  const [diff, setDiff] = useState(false)
  const detail = s.prDetails[prKey(rid, n)]
  const ready = detail?.status === 'ready' ? detail.value : null
  const checks = ready?.statusCheckRollup ?? pr.statusCheckRollup ?? []
  const sum = summarizeChecks(checks)
  const [work, writes] = prActions(s, rid, pr)
  const mentioned = s.github[rid]?.issues.filter((i) => pr.body.includes(`#${i.number}`) || pr.title.includes(`#${i.number}`)) ?? []

  return (
    <div>
      <DetailHeader title={pr.title} onClose={closeDetail}>
        <span className="faint text-xs">
          #{n} · {s.repos.find((r) => r.id === rid)?.name} · {pr.author?.login} · <span className="font-mono">{pr.headRefName} → {pr.baseRefName}</span> · updated {agoIso(pr.updatedAt)}
        </span>
      </DetailHeader>
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {pr.isDraft && <Badge tone="ghost">Draft</Badge>}
        <ReviewBadge decision={pr.reviewDecision} />
        {hasConflicts(pr) && <Badge tone="error">Merge conflicts</Badge>}
        {/* A light list entry learns its size when its detail loads. */}
        {!pr.partial && (
          <Badge tone="neutral">
            +{pr.additions} −{pr.deletions} · {pr.changedFiles} files
          </Badge>
        )}
        {pr.labels.map((l) => <LabelChip key={l.name} name={l.name} color={l.color} />)}
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionButtons items={work} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <ActionButtons items={writes} />
      </div>

      <AgentWork s={s} rid={rid} n={n} title="Agent reviews & work" />

      <Section label="Checks">
        <div className="faint mb-2 flex items-center gap-2 text-xs">
          <CheckIcon sum={sum} /> {sum.passed} passed · {sum.failed} failed · {sum.pending} pending
        </div>
        {!checks.length && <p className="faint text-sm">No checks reported.</p>}
        <ul className="space-y-1">
          {checks.map((c, i) => {
            const st = checkState(c)
            const url = checkUrl(c)
            return (
              <li key={i} className="flex items-center gap-2 text-sm">
                {st === 'passed' ? <CircleCheck size={14} className="text-success" /> : st === 'failed' ? <CircleX size={14} className="text-error" /> : <Clock size={14} className="text-warning" />}
                {url ? <button className="link link-hover truncate" onClick={() => window.api.openExternal(url)}>{checkLabel(c)}</button> : <span className="truncate">{checkLabel(c)}</span>}
              </li>
            )
          })}
        </ul>
      </Section>

      {!detail || detail.status === 'loading' ? (
        <div className="mt-6"><Spinner label="Loading files and reviews…" /></div>
      ) : detail.status === 'failed' ? (
        <div className="mt-6"><Banner tone="error">{detail.error}</Banner></div>
      ) : (
        <>
          {ready!.mergeStateStatus && <p className="faint mt-4 text-xs">Merge state: {ready!.mergeStateStatus.toLowerCase().replace(/_/g, ' ')}</p>}
          {ready!.closingIssuesReferences.length > 0 && (
            <Section label="Closes">
              {ready!.closingIssuesReferences.map((r) => (
                <button key={r.number} className="link link-hover block text-sm" onClick={() => openGithub(rid, r.number, false)}>
                  #{r.number} {r.title}
                </button>
              ))}
            </Section>
          )}
          <Section label={`Changed files (${ready!.files.length})`} action={<button className="btn btn-ghost btn-xs" aria-expanded={diff} onClick={() => setDiff(!diff)}>{diff ? 'Hide the diff' : 'Show the diff'}</button>}>
            {diff ? (
              <PullRequestChanges repoId={rid} number={pr.number} />
            ) : (
            <ul className="space-y-0.5 font-mono text-xs">
              {ready!.files.slice(0, 300).map((f) => (
                <li key={f.path} className="flex gap-2">
                  <span className="w-10 shrink-0 text-right text-success">+{f.additions}</span>
                  <span className="w-10 shrink-0 text-right text-error">−{f.deletions}</span>
                  <span className="truncate">{f.path}</span>
                </li>
              ))}
            </ul>
            )}
          </Section>
          {ready!.reviews.length > 0 && (
            <Section label="Reviews">
              <div className="space-y-3">
                {ready!.reviews.map((r, i) => (
                  <div key={i}>
                    <div className="flex items-center gap-2 text-sm">
                      <Avatar name={r.author?.login ?? '?'} size={18} />
                      <span className="font-medium">{r.author?.login ?? 'someone'}</span>
                      <span className="faint text-xs">{r.state.toLowerCase().replace(/_/g, ' ')}</span>
                    </div>
                    {r.body.trim() && <Markdown className="mt-1 ml-7" repo={s.repos.find((r) => r.id === rid)?.github}>{r.body.slice(0, 1200)}</Markdown>}
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
      {mentioned.length > 0 && (
        <Section label="Mentioned issues">
          {mentioned.map((i) => (
            <button key={i.number} className="link link-hover block text-sm" onClick={() => openGithub(rid, i.number, false)}>
              #{i.number} {i.title}
            </button>
          ))}
        </Section>
      )}
      {pr.body.trim() && (
        <Section label="Description">
          <Markdown repo={s.repos.find((r) => r.id === rid)?.github}>{pr.body}</Markdown>
        </Section>
      )}
    </div>
  )
}

function IssueDetail({ s, rid, issue }: { s: AppState; rid: Id; issue: Issue }) {
  const n = issue.number
  const related = s.github[rid]?.prs.filter((pr) => pr.title.includes(`#${n}`) || pr.body.includes(`#${n}`)) ?? []
  const [work, writes] = issueActions(s, rid, issue)
  return (
    <div>
      <DetailHeader title={issue.title} onClose={closeDetail}>
        <span className="faint text-xs">
          #{n} · {s.repos.find((r) => r.id === rid)?.name} · opened by {issue.author?.login} · updated {agoIso(issue.updatedAt)}
        </span>
      </DetailHeader>
      {(issue.labels.length > 0 || issue.assignees.length > 0) && (
        <div className="mb-4 flex flex-wrap items-center gap-1.5">
          {issue.labels.map((l) => <LabelChip key={l.name} name={l.name} color={l.color} />)}
          {issue.assignees.map((a) => <Avatar key={a.login} name={a.login} />)}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <ActionButtons items={work} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <ActionButtons items={writes} />
      </div>
      <AgentWork s={s} rid={rid} n={n} title="Agent work" />
      {related.length > 0 && (
        <Section label="Related pull requests">
          {related.map((pr) => (
            <button key={pr.number} className="link link-hover block text-sm" onClick={() => openGithub(rid, pr.number, true)}>
              #{pr.number} {pr.title}
            </button>
          ))}
        </Section>
      )}
      <Section label="Description">{issue.body.trim() ? <Markdown repo={s.repos.find((r) => r.id === rid)?.github}>{issue.body}</Markdown> : <p className="faint text-sm">No description.</p>}</Section>
    </div>
  )
}
