// Everything that waits on you, in one place: tasks to approve, plus questions, permission
// prompts, plan approvals and blocked actions from every session, answered in place.

import { Check, CircleHelp, FileText, Inbox, ListChecks, ListTodo, Pencil, RotateCcw, Send, ShieldAlert, ShieldCheck, X, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import type { Answer, AppState } from '../../../shared/api'
import { allowPrefixes } from '../../../shared/commands'
import type { Question, QuestionKind, ReviewDecision } from '../../../shared/model'
import { QUESTION_KIND_LABEL, questionChoices, questionSummary } from '../../../shared/model'
import { Markdown } from '../components/Markdown'
import { Badge, Card, Chip, Code, EmptyState, PageHeader, Row, SearchInput } from '../components/ui'
import { ago } from '../lib/format'
import { openSession, openTask, send } from '../lib/store'
import { ItemRow } from './Github'
import { taskMenu } from './Tasks'

export const QUESTION_ICON: Record<QuestionKind, LucideIcon> = { question: CircleHelp, permission: ShieldCheck, plan: FileText, blocked: ShieldAlert, review: ListChecks }

const pendingQuestions = (s: AppState) => s.questions.filter((q) => q.status === 'pending')
const draftTasks = (s: AppState) => s.tasks.filter((t) => t.status === 'draft')

/** Questions plus tasks awaiting approval: the Inbox badge and Overview's "Needs you" count. */
export const decisionCount = (s: AppState) => pendingQuestions(s).length + draftTasks(s).length

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function InboxPage({ s }: { s: AppState }) {
  const [tab, setTab] = useState<'pending' | 'resolved'>('pending')
  const [search, setSearch] = useState('')
  const pending = pendingQuestions(s)
  const resolved = s.questions.filter((q) => q.status !== 'pending')
  const q = search.toLowerCase()
  const match = (x: Question) => !q || questionSummary(x).toLowerCase().includes(q) || (s.sessions.find((y) => y.id === x.sessionId)?.title.toLowerCase().includes(q) ?? false)
  const drafts = draftTasks(s).filter((t) => !q || t.title.toLowerCase().includes(q))
  const questions = pending.filter(match)
  const total = decisionCount(s)
  const subtitle = total === 0 ? 'Nothing needs your attention.' : `${plural(total, 'item')} waiting for you.`

  return (
    <>
      <PageHeader title="Inbox" subtitle={subtitle} actions={<SearchInput value={search} onChange={setSearch} placeholder="Filter" className="w-48" />} />
      <div className="mb-4 flex gap-2">
        <Chip active={tab === 'pending'} onClick={() => setTab('pending')} count={total}>Pending</Chip>
        <Chip active={tab === 'resolved'} onClick={() => setTab('resolved')} count={resolved.length}>Resolved</Chip>
      </div>
      <div className="page-scroll scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
        <div className="max-w-3xl space-y-4">
          {tab === 'pending' ? (
            !drafts.length && !questions.length ? (
              <div className="surface">
                <EmptyState
                  icon={Inbox}
                  title={total ? 'Nothing matches this filter' : 'Inbox zero'}
                  body="Tasks waiting for your approval, and every question, permission prompt or plan Claude sends from any session, land here."
                />
              </div>
            ) : (
              <>
                {drafts.length > 0 && (
                  <Card
                    list
                    title={`Approve ${plural(drafts.length, 'task')} to queue`}
                    action={
                      drafts.length > 1 && (
                        <button className="btn btn-ghost btn-xs" onClick={() => drafts.forEach((t) => send({ type: 'approveTask', id: t.id }))}>
                          Approve all
                        </button>
                      )
                    }
                  >
                    {drafts.map((t) => (
                      <Row key={t.id} onClick={() => openTask(t.id)} menu={() => taskMenu(s, t)}>
                        <ListTodo size={15} className="shrink-0 text-info" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">
                            <span className="faint mr-1.5 font-mono text-xs">#{t.id}</span>
                            {t.title}
                          </div>
                          <div className="faint truncate text-xs">
                            {s.repos.find((r) => r.id === t.repoId)?.name ?? 'No repository'} · {ago(t.createdAt)}
                          </div>
                        </div>
                        <button
                          className="btn btn-primary btn-xs"
                          onClick={(e) => {
                            e.stopPropagation()
                            send({ type: 'approveTask', id: t.id })
                          }}
                        >
                          <Check size={13} /> Approve
                        </button>
                      </Row>
                    ))}
                  </Card>
                )}
                {questions.map((x) => <QuestionCard key={x.id} s={s} q={x} />)}
              </>
            )
          ) : (
            <div className="surface p-2">
              {!resolved.length && <p className="muted p-4 text-sm">No past decisions yet.</p>}
              {resolved
                .filter(match)
                .slice(0, 300)
                .map((x) => {
                  const Icon = QUESTION_ICON[x.kind]
                  return (
                    <Row key={x.id} onClick={() => openSession(x.sessionId)}>
                      <Icon size={15} className="shrink-0 opacity-50" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm">{questionSummary(x)}</div>
                        <div className="muted truncate text-xs">{(x.answer ?? 'No answer (session ended)').replace(/\n/g, ' · ')}</div>
                        <div className="faint truncate text-[11px]">
                          {s.sessions.find((y) => y.id === x.sessionId)?.title} · {ago(x.resolvedAt ?? x.createdAt)}
                        </div>
                      </div>
                      <Badge tone={x.status === 'answered' ? 'success' : 'ghost'}>{x.status === 'answered' ? 'Answered' : 'Expired'}</Badge>
                    </Row>
                  )
                })}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/** The buttons that answer a card: side by side, and on a phone one under the other at a size a thumb hits. */
const ANSWERS = 'flex flex-wrap gap-2 max-md:flex-col max-md:*:h-11 max-md:*:w-full'

/**
 * A command Claude Code's auto mode refused. Claude carried on without it, so nothing is waiting:
 * allowing it sends Claude back to run it. To decide, the card shows the pull request or issue the
 * command acts on, and what Claude said when it stopped.
 */
function BlockedAction({ s, q, repo }: { s: AppState; q: Question; repo?: string | null }) {
  const command = String((q.input as { command?: unknown } | null)?.command ?? '')
  const rules = allowPrefixes(command, s.settings.extraAllow)
  const answer = (a: Answer) => send({ type: 'answer', questionId: q.id, answer: a })
  // `gh pr merge 7 …`: that pull request, when it is in the session's repository.
  const target = /\bgh (pr|issue) [a-z-]+ (\d+)/.exec(command)
  const otherRepo = /--repo[= ]["']?([\w.-]+\/[\w.-]+)/.exec(command)?.[1]
  const github = q.repoId != null && (!otherRepo || otherRepo.toLowerCase() === repo?.toLowerCase()) ? s.github[q.repoId] : undefined
  const isPr = target?.[1] === 'pr'
  const item = target && github ? (isPr ? github.prs : github.issues).find((x) => x.number === Number(target[2])) : undefined
  // Told to stop and explain, Claude ends its turn saying what the command was for.
  const task = s.tasks.find((t) => t.id === q.taskId && t.sessionId === q.sessionId)
  const note = task?.result && (task.finishedAt ?? 0) >= q.createdAt ? task.result : null
  return (
    <div className="space-y-3">
      <p className="text-sm">Claude Code's safety check stopped this command, and Claude carried on without it.</p>
      <Code maxHeight={220}>{command}</Code>
      {q.context && <p className="faint text-xs">{q.context}</p>}
      {item && (
        <div className="rounded-field border hairline">
          <ItemRow s={s} rid={q.repoId!} item={item} isPr={isPr} selected={false} />
        </div>
      )}
      {note && (
        <div>
          <div className="section-label mb-1">What Claude said</div>
          <div className="scroll-thin max-h-60 overflow-y-auto rounded-field border hairline bg-base-200 p-4">
            <Markdown repo={repo}>{note}</Markdown>
          </div>
        </div>
      )}
      {rules.length > 0 && (
        <p className="faint text-xs">
          Always allow lets agents run {rules.map((r, i) => <span key={r}>{i > 0 && ', '}<code className="font-mono">{r} …</code></span>)} without this check from now on. Pushes to main stay blocked, and you can remove it in Settings.
        </p>
      )}
      <div className={ANSWERS}>
        <button className="btn btn-primary btn-sm" title="Tell Claude to run it now" onClick={() => answer({ kind: 'allow' })}>
          <Check size={14} /> Allow and retry
        </button>
        {rules.length > 0 && (
          <button className="btn btn-sm" onClick={() => answer({ kind: 'allow', always: rules })}>
            <ShieldCheck size={14} /> Always allow
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => answer({ kind: 'deny', message: '' })}>
          <X size={14} /> Dismiss
        </button>
      </div>
    </div>
  )
}

/** The review rounds ran out with changes still asked for: the developer decides what happens next. */
function ReviewOutcome({ q, repo }: { q: Question; repo?: string | null }) {
  const round = Number((q.input as { round?: unknown } | null)?.round) || 0
  const decide = (d: ReviewDecision) => send({ type: 'answer', questionId: q.id, answer: { kind: 'choices', answers: [['review', d]] } })
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {q.toolName} still asks for changes after {round} review {round === 1 ? 'round' : 'rounds'}. The changes are not pushed yet.
      </p>
      <div className="scroll-thin max-h-80 overflow-y-auto rounded-field border hairline bg-base-200 p-4">
        <Markdown repo={repo}>{q.context}</Markdown>
      </div>
      <div className={ANSWERS}>
        <button className="btn btn-primary btn-sm" title={`The coder works on these findings, then ${q.toolName} reviews once more`} onClick={() => decide('again')}>
          <RotateCcw size={14} /> Another round
        </button>
        <button className="btn btn-sm" title="The coder pushes the changes as they are and lands them as the workflow says" onClick={() => decide('ship')}>
          <Send size={14} /> Ship anyway
        </button>
        <button className="btn btn-ghost btn-sm" title="The task is cancelled; its branch and worktree stay" onClick={() => decide('stop')}>
          <X size={14} /> Stop here
        </button>
      </div>
    </div>
  )
}

/** A pending question with everything needed to answer it. `compact` hides the session line. */
export function QuestionCard({ s, q, compact = false }: { s: AppState; q: Question; compact?: boolean }) {
  const choices = questionChoices(q)
  const [picks, setPicks] = useState<string[][]>(() => choices.map(() => []))
  const [other, setOther] = useState<string[]>(() => choices.map(() => ''))
  const [note, setNote] = useState('')
  const Icon = QUESTION_ICON[q.kind]
  const session = s.sessions.find((x) => x.id === q.sessionId)
  const repo = s.repos.find((r) => r.id === q.repoId)
  const isMerge = q.kind === 'permission' && questionSummary(q).includes('gh pr merge')
  const answer = (a: Parameters<typeof send>[0]) => send(a)
  const complete = choices.every((_, i) => picks[i]?.length || other[i]?.trim())

  return (
    <div className="surface border-warning/40 p-5 animate-in">
      <div className="mb-3 flex items-center gap-2">
        <Icon size={16} className="text-warning" />
        <span className="text-sm font-semibold text-warning">{QUESTION_KIND_LABEL[q.kind]}</span>
        {q.kind === 'permission' && <Badge tone="neutral">{q.toolName}</Badge>}
        <span className="faint ml-auto text-xs">{ago(q.createdAt)}</span>
      </div>
      {!compact && (
        <div className="muted mb-4 flex flex-wrap items-center gap-x-2 text-xs">
          {session && <button className="link link-hover" onClick={() => openSession(session.id)}>{session.title}</button>}
          {repo && <span>· {repo.name}</span>}
          {q.taskId != null && <button className="link link-hover" onClick={() => openTask(q.taskId!)}>· task #{q.taskId}</button>}
        </div>
      )}

      {q.kind === 'question' && (
        <div className="space-y-5">
          {choices.map((c, i) => (
            <div key={i}>
              {c.header && <div className="section-label mb-1">{c.header}</div>}
              <p className="mb-2 font-medium">{c.question}</p>
              <div className="space-y-1.5">
                {c.options.map((o) => {
                  const on = picks[i]?.includes(o.label)
                  return (
                    <button
                      key={o.label}
                      className={`flex w-full items-start gap-3 rounded-field border px-3 py-2 text-left transition ${on ? 'border-primary bg-primary/10' : 'hairline hover:bg-base-content/5'}`}
                      onClick={() => {
                        setPicks(picks.map((p, j) => (j !== i ? p : c.multiSelect ? (on ? p.filter((l) => l !== o.label) : [...p, o.label]) : [o.label])))
                        if (!c.multiSelect) setOther(other.map((v, j) => (j === i ? '' : v)))
                      }}
                    >
                      <input type={c.multiSelect ? 'checkbox' : 'radio'} readOnly checked={on} className={`${c.multiSelect ? 'checkbox' : 'radio'} checkbox-sm radio-sm mt-0.5 radio-primary checkbox-primary`} />
                      <span>
                        <span className="text-sm">{o.label}</span>
                        {o.description && <span className="faint block text-xs">{o.description}</span>}
                      </span>
                    </button>
                  )
                })}
              </div>
              <input
                className="input input-sm mt-2 w-full"
                placeholder="Or type your own answer…"
                value={other[i]}
                onChange={(e) => {
                  setOther(other.map((v, j) => (j === i ? e.target.value : v)))
                  if (!c.multiSelect && e.target.value) setPicks(picks.map((p, j) => (j === i ? [] : p)))
                }}
              />
            </div>
          ))}
          <div className={ANSWERS}>
            <button
              className="btn btn-primary btn-sm"
              disabled={!complete}
              onClick={() =>
                answer({
                  type: 'answer',
                  questionId: q.id,
                  answer: { kind: 'choices', answers: choices.map((c, i) => [c.question, [...picks[i], other[i].trim()].filter(Boolean).join(', ')]) },
                })
              }
            >
              <Send size={14} /> Send answer
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => answer({ type: 'answer', questionId: q.id, answer: { kind: 'deny', message: 'The developer chose not to answer. Continue with your best judgement or stop and explain.' } })}
            >
              Decline to answer
            </button>
          </div>
        </div>
      )}

      {q.kind === 'plan' && (
        <div className="space-y-3">
          <div className="scroll-thin max-h-80 overflow-y-auto rounded-field border hairline bg-base-200 p-4">
            <Markdown repo={repo?.github}>{q.context}</Markdown>
          </div>
          <textarea className="textarea textarea-sm h-16 w-full" placeholder="Feedback if you want changes…" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className={ANSWERS}>
            <button className="btn btn-primary btn-sm" onClick={() => answer({ type: 'answer', questionId: q.id, answer: { kind: 'allow' } })}>
              <Check size={14} /> Approve plan
            </button>
            <button className="btn btn-sm" disabled={!note.trim()} onClick={() => answer({ type: 'answer', questionId: q.id, answer: { kind: 'deny', message: note.trim() } })}>
              <Pencil size={14} /> Request changes
            </button>
          </div>
        </div>
      )}

      {q.kind === 'blocked' && <BlockedAction s={s} q={q} repo={repo?.github} />}

      {q.kind === 'review' && <ReviewOutcome q={q} repo={repo?.github} />}

      {q.kind === 'permission' && (
        <div className="space-y-3">
          <p className="font-medium break-words">{questionSummary(q)}</p>
          {isMerge && <p className="text-sm text-warning">This merges a pull request on GitHub.</p>}
          <Code maxHeight={220}>{q.context}</Code>
          <input className="input input-sm w-full" placeholder="Optional guidance for the agent (sent if you deny)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className={ANSWERS}>
            <button className="btn btn-primary btn-sm" onClick={() => answer({ type: 'answer', questionId: q.id, answer: { kind: 'allow' } })}>
              <Check size={14} /> Allow
            </button>
            <button className="btn btn-error btn-soft btn-sm" onClick={() => answer({ type: 'answer', questionId: q.id, answer: { kind: 'deny', message: note.trim() } })}>
              <X size={14} /> Deny
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
