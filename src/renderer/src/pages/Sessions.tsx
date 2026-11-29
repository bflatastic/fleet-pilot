// Claude Code sessions: live output, conversation history, tool activity and follow-ups.

import { ChevronRight, CircleCheck, CircleX, Clock, Code, Copy, FolderOpen, ListTodo, Plus, Send, Square, SquareTerminal, Wrench, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { AppState, QueuedMessage } from '../../../shared/api'
import type { Session, TranscriptEntry } from '../../../shared/model'
import { isLive } from '../../../shared/model'
import { QuestionCard } from './Inbox'
import { Markdown } from '../components/Markdown'
import { Badge, Banner, Chip, Code as CodeBlock, DetailHeader, Dot, EmptyState, Kbd, PageHeader, Prose, Row, SearchInput, Section, SESSION_TONE, SessionBadge, Spinner, SplitView, Segmented } from '../components/ui'
import { bytes, clockSecs, duration, money, shortModel, spend, startOfToday, tokens } from '../lib/format'
import { closeDetail, openDialog, openRule, openTask, send, toast, ui, useUi, type SessionsView } from '../lib/store'
import { SessionTimeline } from './Timeline'

export function SessionsPage({ s }: { s: AppState }) {
  const view = useUi((u) => u.sessionsView)
  const toggle = <Segmented<SessionsView> value={view} onChange={(sessionsView) => ui.set({ sessionsView })} options={[['list', 'List'], ['timeline', 'Timeline']]} />
  return view === 'timeline' ? <SessionTimeline s={s} viewToggle={toggle} /> : <SessionList s={s} viewToggle={toggle} />
}

function SessionList({ s, viewToggle }: { s: AppState; viewToggle: ReactNode }) {
  const selected = useUi((u) => u.selection.session)
  const [liveOnly, setLiveOnly] = useState(false)
  const [search, setSearch] = useState('')
  const live = s.sessions.filter((x) => isLive(x.status)).length
  const spentToday = spend(s.sessions, startOfToday())
  const session = s.sessions.find((x) => x.id === selected)
  const q = search.toLowerCase()
  const list = s.sessions
    .filter((x) => (!liveOnly || isLive(x.status)) && (!q || x.title.toLowerCase().includes(q)))
    .sort((a, b) => Number(isLive(b.status)) - Number(isLive(a.status)) || b.lastActivity - a.lastActivity)

  return (
    <>
      <PageHeader
        title="Sessions"
        subtitle={`${live} running · ${money(spentToday)} spent today`}
        actions={
          <>
            {viewToggle}
            <button className="btn btn-sm btn-primary" onClick={() => openDialog({ kind: 'newSession' })}>
              <Plus size={15} /> New session
            </button>
          </>
        }
      />
      <div className="mb-4 flex items-center gap-2">
        <Chip active={!liveOnly} onClick={() => setLiveOnly(false)} count={s.sessions.length}>All</Chip>
        <Chip active={liveOnly} onClick={() => setLiveOnly(true)} count={live}>Running</Chip>
        <div className="ml-auto min-w-0">
          <SearchInput value={search} onChange={setSearch} placeholder="Filter sessions" />
        </div>
      </div>
      <SplitView
        id="sessions"
        list={
          !s.sessions.length ? (
            <div className="surface">
              <EmptyState
                icon={SquareTerminal}
                title="No sessions yet"
                body="Sessions are Claude Code conversations. They start automatically for queued tasks, or you can start one directly."
                action={<button className="btn btn-primary btn-sm" onClick={() => openDialog({ kind: 'newSession' })}><Plus size={15} /> New session</button>}
              />
            </div>
          ) : (
            <div>
              {list.map((x) => {
                const stalled = s.stalled.includes(x.id)
                return (
                  <Row key={x.id} selected={selected === x.id} onClick={() => ui.set((u) => ({ selection: { ...u.selection, session: x.id } }))}>
                    <Dot tone={stalled ? 'warning' : SESSION_TONE[x.status]} pulse={x.status === 'working' && !stalled} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{x.title}</div>
                      <div className="faint truncate text-xs">
                        {s.repos.find((r) => r.id === x.repoId)?.name ?? 'No repository'} · {shortModel(x.model)} · {duration((x.endedAt ?? Date.now()) - x.startedAt)} · {money(x.costUsd)}
                      </div>
                    </div>
                    {stalled ? <Badge tone="warning">Stalled?</Badge> : <SessionBadge status={x.status} />}
                  </Row>
                )
              })}
            </div>
          )
        }
        detail={session ? <SessionDetail key={session.id} s={s} x={session} /> : null}
        // The open session is the main thing on this page: the conversation gets most of the width.
        share={70}
      />
    </>
  )
}

/** Transcript of one session: initial load plus live appends from the engine. */
function useTranscript(sessionId: string) {
  const [entries, setEntries] = useState<TranscriptEntry[] | null>(null)
  useEffect(() => {
    let alive = true
    let loaded = false
    // Entries that arrive while the initial load is in flight are merged in afterwards.
    const early: TranscriptEntry[] = []
    const append = (list: TranscriptEntry[], e: TranscriptEntry) => (list.some((x) => x.id === e.id) ? list : [...list, e])
    const off = window.api.onTranscript((e) => {
      if (e.sessionId !== sessionId) return
      if (loaded) setEntries((cur) => append(cur ?? [], e))
      else early.push(e)
    })
    void window.api.transcript(sessionId).then((list) => {
      if (!alive) return
      loaded = true
      setEntries(early.reduce(append, list))
    })
    return () => {
      alive = false
      off()
    }
  }, [sessionId])
  return entries
}

type Tab = 'conversation' | 'tools' | 'instructions'

function SessionDetail({ s, x }: { s: AppState; x: Session }) {
  const [tab, setTab] = useState<Tab>('conversation')
  const entries = useTranscript(x.id)
  const res = s.resources.perSession[x.id]
  const pending = s.questions.filter((q) => q.sessionId === x.id && q.status === 'pending')

  return (
    <div className="flex h-full flex-col">
      {/* Everything above the conversation stays on two short rows, so the conversation gets the height. */}
      <DetailHeader title={x.title} onClose={closeDetail} compact>
        <SessionBadge status={x.status} />
        <span className="faint text-xs tabular-nums">
          {[
            shortModel(x.model),
            duration((x.endedAt ?? Date.now()) - x.startedAt),
            `${x.turns} turns`,
            money(x.costUsd),
            `${tokens(x.inputTokens)} in`,
            `${tokens(x.outputTokens)} out`,
            ...(res ? [`CPU ${Math.round(res.cpu / s.resources.cores)}%`, bytes(res.memory)] : []),
          ].join(' · ')}
        </span>
      </DetailHeader>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented<Tab> value={tab} onChange={setTab} options={[['conversation', 'Conversation'], ['tools', 'Tool activity'], ['instructions', 'Instructions']]} />
        <span className="flex-1" />
        <button className="desktop-only btn btn-ghost btn-xs btn-square" title={`Open working directory: ${x.cwd}`} aria-label="Open working directory" onClick={() => window.api.openPath(x.cwd)}><FolderOpen size={14} /></button>
        <button
          className="btn btn-ghost btn-xs btn-square"
          title="Copy the Claude Code session id (for claude --resume)"
          onClick={() => {
            window.api.copy(x.id)
            toast('info', 'Session id copied')
          }}
        >
          <Copy size={14} />
        </button>
        {x.taskId != null && <button className="btn btn-xs" onClick={() => openTask(x.taskId!)}><ListTodo size={13} /> Task #{x.taskId}</button>}
        {isLive(x.status) && (
          <button className="btn btn-xs btn-error btn-soft" title="Interrupt and stop; send a message later to resume" onClick={() => send({ type: 'stopSession', id: x.id })}>
            <Square size={12} /> Stop
          </button>
        )}
      </div>
      {x.error && (
        <div className="mb-3">
          <Banner tone="error">{x.error.slice(0, 600)}</Banner>
        </div>
      )}
      {tab === 'instructions' ? (
        <Instructions s={s} x={x} />
      ) : (
        <>
          {pending.map((q) => (
            <div key={q.id} className="mb-3">
              <QuestionCard s={s} q={q} compact />
            </div>
          ))}
          <Transcript entries={entries} repo={s.repos.find((r) => r.id === x.repoId)?.github ?? null} toolsOnly={tab === 'tools'} working={x.status === 'working'} waitingOn={[...s.segments].reverse().find((g) => g.sessionId === x.id && g.end == null)?.label.match(/^Waiting on (.+)/)?.[1] ?? null} />
          <Composer x={x} queued={s.queued[x.id] ?? []} />
        </>
      )}
    </div>
  )
}

/** `waitingOn`: a background job Claude is waiting for (say, CI), shown instead of "working". */
/** `repo`: the session's GitHub repository, so `#123` in Claude's messages links to it. */
function Transcript({ entries, repo, toolsOnly, working, waitingOn }: { entries: TranscriptEntry[] | null; repo: string | null; toolsOnly: boolean; working: boolean; waitingOn: string | null }) {
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const list = entries?.filter((e) => !toolsOnly || e.kind === 'tool_use' || e.kind === 'tool_result') ?? []
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [list.length])
  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
      className="scroll-thin min-h-40 flex-1 space-y-2 overflow-y-auto pr-1"
    >
      {/* The box keeps its place while a conversation loads, so the message box below doesn't jump when
          switching sessions. Loading usually takes a few milliseconds: the spinner only fades in if it drags on. */}
      {!entries ? (
        <div className="[animation:fade-in_160ms_ease-out_250ms_both]">
          <Spinner label="Loading conversation…" />
        </div>
      ) : (
        !list.length && <p className="muted text-sm">{toolsOnly ? 'No tool calls yet.' : 'No messages yet.'}</p>
      )}
      {toolsOnly
        ? list.map((e) => <Entry key={e.id} e={e} />)
        : groupTools(list).map((g, i, all) =>
            Array.isArray(g) ? <ToolGroup key={g[0]!.id} entries={g} active={working && i === all.length - 1} /> : <Entry key={g.id} e={g} repo={repo} />,
          )}
      {working && entries && (
        <div className="faint flex items-center gap-2 py-1 text-xs">
          <span className="loading loading-dots loading-xs" /> {waitingOn ? `Waiting on ${waitingOn}…` : 'Claude is working…'}
        </div>
      )}
    </div>
  )
}

const isTool = (e: TranscriptEntry) => e.kind === 'tool_use' || e.kind === 'tool_result'

/** Runs of consecutive tool calls and results become one group; other entries stay as they are. */
function groupTools(list: TranscriptEntry[]): (TranscriptEntry | TranscriptEntry[])[] {
  const out: (TranscriptEntry | TranscriptEntry[])[] = []
  for (const e of list) {
    const last = out.at(-1)
    if (isTool(e) && Array.isArray(last)) last.push(e)
    else out.push(isTool(e) ? [e] : e)
  }
  return out
}

const TOOL_VERBS: [RegExp, string, string][] = [
  [/^(Bash|PowerShell)$/, 'ran', 'command'],
  [/^Read$/, 'read', 'file'],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, 'edited', 'file'],
  [/^(Grep|Glob)$/, 'searched', 'time'],
  [/^(WebFetch|WebSearch)$/, 'looked up', 'page'],
  [/^(Task|Agent)$/, 'started', 'subagent'],
]

/** "Ran 3 commands, read 2 files", in the order each kind first appears. */
function summarizeTools(names: string[]): string {
  const counts = new Map<string, [number, string]>()
  for (const n of names) {
    const [, verb, noun] = TOOL_VERBS.find(([re]) => re.test(n)) ?? [null, 'used', 'tool']
    const k = `${verb} ${noun}`
    counts.set(k, [(counts.get(k)?.[0] ?? 0) + 1, verb])
  }
  const parts = [...counts].map(([k, [n, verb]]) => `${verb} ${n} ${k.slice(verb.length + 1)}${n === 1 ? '' : 's'}`)
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A collapsed line for a run of tool activity, like Claude's: a summary that expands to the calls. */
function ToolGroup({ entries, active }: { entries: TranscriptEntry[]; active: boolean }) {
  const [open, setOpen] = useState(false)
  const calls = entries.filter((e) => e.kind === 'tool_use')
  const failed = entries.filter((e) => e.kind === 'tool_result' && e.isError).length
  const summary = summarizeTools(calls.map((e) => e.tool ?? e.text.split(':')[0]!))
  const current = calls.at(-1)?.text
  return (
    <div>
      <button
        className="group flex w-full min-w-0 items-center gap-2 rounded-md py-1 text-left text-xs transition-colors hover:text-base-content"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {active ? <span className="loading loading-spinner size-3.5 shrink-0 text-primary" /> : <Wrench size={13} className="faint shrink-0" />}
        <span className="muted min-w-0 truncate group-hover:text-base-content">
          {active && current ? current : summary}
        </span>
        {failed > 0 && <span className="shrink-0 text-error">· {failed} failed</span>}
        <ChevronRight size={13} className={`faint shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-1.5 space-y-1.5 border-l hairline pl-3">
          {entries.map((e) => (
            <Entry key={e.id} e={e} />
          ))}
        </div>
      )}
    </div>
  )
}

function Entry({ e, repo }: { e: TranscriptEntry; repo?: string | null }) {
  switch (e.kind) {
    case 'user':
      return (
        <div className="rounded-box border border-primary/25 bg-primary/8 p-3">
          <div className="mb-1 flex items-center gap-2 text-xs">
            <span className="font-semibold text-primary">You</span>
            <span className="faint">{clockSecs(e.at)}</span>
          </div>
          <Prose>{e.text.slice(0, 4000)}</Prose>
        </div>
      )
    case 'assistant':
      return (
        <div className="py-1">
          <div className="mb-1 flex items-center gap-2 text-xs">
            <span className="font-semibold">Claude</span>
            <span className="faint">{clockSecs(e.at)}</span>
          </div>
          <Markdown repo={repo}>{e.text}</Markdown>
        </div>
      )
    case 'tool_use':
      return (
        <div className="muted flex items-center gap-2 font-mono text-xs" title={e.text}>
          <Code size={13} className="shrink-0 text-primary" />
          <span className="truncate">{e.text}</span>
        </div>
      )
    case 'tool_result':
      return (
        <details className="group ml-5">
          <summary className={`cursor-pointer truncate font-mono text-xs ${e.isError ? 'text-error' : 'faint'} list-none`}>↳ {e.text.split('\n')[0].slice(0, 120) || '(empty)'}</summary>
          <div className="mt-1">
            <CodeBlock>{e.text}</CodeBlock>
          </div>
        </details>
      )
    case 'result':
      return (
        <div className={`flex items-center gap-2 rounded-field px-3 py-2 text-xs font-medium ${e.isError ? 'bg-error/10 text-error' : 'bg-success/10 text-success'}`}>
          {e.isError ? <CircleX size={14} /> : <CircleCheck size={14} />}
          {e.isError ? 'Turn ended with an error' : 'Turn finished'}
        </div>
      )
    case 'error':
      return <Banner tone="error">{e.text.slice(0, 800)}</Banner>
    case 'system':
      return <p className="faint text-xs">{e.text}</p>
  }
}

/** While Claude is busy, messages queue (sent when the turn ends); "Send now" steers the running turn. */
function Composer({ x, queued }: { x: Session; queued: QueuedMessage[] }) {
  const [text, setText] = useState('')
  const busy = isLive(x.status)
  const submit = () => {
    if (!text.trim()) return
    send({ type: 'sendMessage', session: x.id, text: text.trim() })
    setText('')
  }
  return (
    <div className="mt-3 rounded-box border hairline bg-base-200 p-2 focus-within:border-primary/50">
      {queued.length > 0 && (
        <div className="mb-2 space-y-1 border-b hairline pb-2">
          <div className="faint px-1 text-xs">Queued · sent when Claude finishes this turn</div>
          {queued.map((m) => (
            <div key={m.id} className="flex items-center gap-2 rounded-md bg-base-content/4 py-1 pr-1 pl-2.5 text-sm">
              <Clock size={13} className="faint shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={m.text}>{m.text}</span>
              <button className="btn btn-ghost btn-xs shrink-0" title="Send to Claude now; it picks the message up at its next step" onClick={() => send({ type: 'sendQueuedNow', session: x.id, id: m.id })}>
                <Send size={12} /> Send now
              </button>
              <button className="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Remove from queue" title="Remove from queue" onClick={() => send({ type: 'removeQueued', session: x.id, id: m.id })}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        className="w-full resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-faint"
        rows={3}
        placeholder={busy ? 'Queue a message; it is sent when Claude finishes this turn…' : 'Send a follow-up; the conversation resumes in its folder…'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            submit()
          }
        }}
      />
      <div className="flex items-center justify-between px-1">
        <span className="faint text-xs max-md:invisible">
          <Kbd>Ctrl Enter</Kbd> to {busy ? 'queue' : 'send'}
        </span>
        <button className="btn btn-primary btn-sm" disabled={!text.trim()} onClick={submit}>
          {busy ? <Clock size={14} /> : <Send size={14} />} {busy ? 'Queue' : 'Send'}
        </button>
      </div>
    </div>
  )
}

function Instructions({ s, x }: { s: AppState; x: Session }) {
  return (
    <div className="scroll-thin flex-1 overflow-y-auto">
      <Section label="Working directory">
        <p className="faint font-mono text-xs break-all select-text">{x.cwd}</p>
      </Section>
      <Section label="Rules applied">
        {!x.rulesUsed.length && <p className="faint text-sm">No rules were applied to this session.</p>}
        <ul className="space-y-1">
          {x.rulesUsed.map((r) => {
            const current = s.rules.find((y) => y.id === r.ruleId)?.version
            return (
              <li key={r.ruleId} className="flex items-center gap-2 text-sm">
                <button className="link link-hover" onClick={() => openRule(r.ruleId)}>{r.name}</button>
                <span className="faint font-mono text-xs">v{r.version}</span>
                {current != null && current !== r.version && <Badge tone="info">now v{current}</Badge>}
              </li>
            )
          })}
        </ul>
      </Section>
      <Section label="Appended system prompt">{x.instructions.trim() ? <CodeBlock maxHeight={9999}>{x.instructions}</CodeBlock> : <p className="faint text-sm">Empty.</p>}</Section>
    </div>
  )
}
