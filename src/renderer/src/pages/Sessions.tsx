// Sessions: the open conversation with its panels (changes, tool activity, instructions, the
// terminal), sessions side by side, and the message box. The sidebar lists them (components/Sidebar.tsx).

import { Archive, ArchiveRestore, ArrowRightLeft, Check, ChevronLeft, ChevronRight, CircleCheck, CircleX, Clock, Code, Copy, Ellipsis, FileDiff, FolderOpen, ListTodo, Maximize2, MessageSquare, MessagesSquare, PanelBottom, PanelRight, Pencil, Pin, PinOff, Plus, Repeat, ScrollText, Send, Square, SquareTerminal, Trash2, Wrench, X } from 'lucide-react'
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { AppState, QueuedMessage, RepeatedMessage } from '../../../shared/api'
import { splitImages, withoutImages } from '../../../shared/attachments'
import type { Session, TranscriptEntry } from '../../../shared/model'
import { AGENT_LABEL, agentChoices, isLive } from '../../../shared/model'
import { sessionPanes } from '../../../shared/panes'
import { QuestionCard } from './Inbox'
import { AttachButton, AttachedImage, PickedAttachments, useAttachments } from '../components/Attachments'
import { SessionChanges } from '../components/Changes'
import { ActionItems } from '../components/ContextMenu'
import { Markdown } from '../components/Markdown'
import { SessionList } from '../components/Sidebar'
import { ActionButtons, Badge, Banner, Busy, Code as CodeBlock, EmptyState, isStopping, Kbd, ResizeHandle, Section, SessionBadge, SessionDot, sessionLook, Spinner, Segmented } from '../components/ui'
import { bytes, clockSecs, duration, money, shortModel, tokens, used } from '../lib/format'
import { closeDetail, closePane, confirmThen, currentSegment, openDialog, openMenu, openRepo, openRule, openSession, openTask, send, showSession, SIDE_WIDTH, TERMINAL_HEIGHT, toast, toggleSide, toggleTerminal, ui, useUi, type Action, type Actions, type SessionSide } from '../lib/store'
import { REMOTE, useMedia } from '../lib/web-api'

/** What the copy button copies: the id the agent's own CLI knows the conversation by. */
const COPY_ID: Record<Session['agent'], string> = {
  claude: 'Copy the Claude Code session id (for claude --resume)',
  codex: 'Copy the Codex thread id (for codex resume)',
  gemini: 'Copy the Gemini conversation id',
}

/** What can be done to a session: the buttons of its header and the lines of its right-click menu. */
function sessionActions(s: AppState, x: Session): { tools: Actions; handOver: Action[]; state: Actions; stop: Action | false; remove: Action | false } {
  const live = isLive(x.status)
  const stop: Action | false =
    live && (isStopping(s, x.id) ? { label: 'Stopping…', icon: Busy, tone: 'caution', disabled: true, run: () => {} } : { label: 'Stop', hint: 'Interrupt and stop; send a message later to resume', icon: Square, tone: 'caution', run: () => send({ type: 'stopSession', id: x.id }) })
  return {
    tools: [
      // Not from a phone: the folder would open on the computer.
      !REMOTE && { label: 'Open working directory', hint: `Open working directory: ${x.cwd}`, icon: FolderOpen, run: () => window.api.openPath(x.cwd) },
      {
        label: 'Copy session id',
        hint: COPY_ID[x.agent],
        icon: Copy,
        run: () => {
          window.api.copy(x.thread ?? x.id)
          toast('info', 'Session id copied')
        },
      },
      { label: 'Rename', icon: Pencil, run: () => openDialog({ kind: 'renameSession', id: x.id, title: x.title }) },
      !x.archived && { label: x.pinned ? 'Unpin' : 'Pin to the top of the list', icon: x.pinned ? PinOff : Pin, run: () => send({ type: 'pinSession', id: x.id, on: !x.pinned }) },
      !live && {
        label: x.archived ? 'Bring back to the list' : 'Archive',
        hint: x.archived ? undefined : 'Archive: out of the list, kept and searchable',
        icon: x.archived ? ArchiveRestore : Archive,
        run: () => send({ type: 'archiveSession', id: x.id, on: !x.archived }),
      },
    ],
    // The agents that could take this work over: the others whose CLI is found.
    handOver: live
      ? []
      : agentChoices(s.env, x.agent)
          .filter(([a]) => a !== x.agent)
          .map(([agent, label]) => ({
            label: `Hand over to ${label}`,
            icon: ArrowRightLeft,
            run: () => {
              send({ type: 'handOff', session: x.id, agent })
              toast('info', `Handed over to ${label}: its session is at the top of the list`)
            },
          })),
    state: [
      x.taskId != null && { label: `Task #${x.taskId}`, icon: ListTodo, run: () => openTask(x.taskId!) },
      stop,
    ],
    stop,
    remove: !live && {
      label: 'Delete',
      hint: 'Delete this conversation from Fleet Pilot',
      icon: Trash2,
      tone: 'danger',
      run: () =>
        confirmThen(
          `Delete “${x.title}”?`,
          'The conversation is removed from Fleet Pilot for good: its messages, its timeline and its answered questions. Archive it instead to keep it out of the way. Its folder, its branch and the agent’s own record of the conversation stay on disk.',
          'Delete session',
          true,
          [{ type: 'deleteSession', id: x.id }],
        ),
    },
  }
}

/** A session's right-click menu. `first`: lines for where it is clicked, above the rest. */
export function sessionMenu(s: AppState, x: Session, first: Actions = []): Actions[] {
  const a = sessionActions(s, x)
  return [first, a.state, a.tools, a.handOver, [a.remove]]
}

/** The open session, or the sessions open side by side; with none, the way to one. */
export function SessionsPage({ s }: { s: AppState }) {
  const selected = useUi((u) => u.selection.session)
  const paneIds = useUi((u) => u.sessionPanes)
  // Side by side needs room: on a narrow window (or a phone) only the session with the focus shows.
  const wide = useMedia('(min-width: 1024px)')
  const phone = useMedia('(max-width: 767px)')
  const panes = sessionPanes(selected, paneIds).flatMap((id) => s.sessions.find((x) => x.id === id) ?? [])
  const session = s.sessions.find((x) => x.id === selected)

  if (wide && panes.length > 1) {
    return (
      // Two side by side; three as one tall and two stacked; four as two by two.
      <div className={`grid min-h-0 flex-1 grid-cols-2 gap-3 pt-4 ${panes.length > 2 ? 'grid-rows-2' : ''}`}>
        {panes.map((x, i) => (
          <SessionPane key={x.id} s={s} x={x} active={x.id === selected} className={panes.length === 3 && i === 0 ? 'row-span-2' : ''} />
        ))}
      </div>
    )
  }
  if (session) return <SessionView key={session.id} s={s} x={session} phone={phone} />
  // A phone has no sidebar beside the page: the sessions are the page.
  if (phone) {
    return (
      <div className="flex min-h-0 flex-1 flex-col pt-2">
        <SessionList s={s} />
      </div>
    )
  }
  return (
    <div className="grid flex-1 place-items-center">
      <EmptyState
        icon={MessagesSquare}
        title="Pick a session to continue"
        body="Every session is in the sidebar, under its repository. Tasks start them by themselves, or start one here."
        action={
          <button className="btn btn-primary btn-sm" onClick={() => openDialog({ kind: 'newSession', repoId: null })}>
            <Plus size={15} /> New session <Kbd>Ctrl Shift N</Kbd>
          </button>
        }
      />
    </div>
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

// The terminal screen is a large library: it loads when the terminal is first opened.
const SessionTerminal = lazy(() => import('../components/Terminal'))

const SIDES: [SessionSide, string, Action['icon']][] = [
  ['changes', 'Changes', FileDiff],
  ['tools', 'Tool activity', Wrench],
  ['instructions', 'Instructions', ScrollText],
]
const SIDE_OPTIONS = SIDES.map(([side, label]): [SessionSide, string] => [side, label])

/** How the transcript tells who speaks and what it waits on. */
const talk = (s: AppState, x: Session) => ({
  who: AGENT_LABEL[x.agent],
  repo: s.repos.find((r) => r.id === x.repoId)?.github ?? null,
  working: x.status === 'working' && !isStopping(s, x.id),
  waitingOn: currentSegment(s.segments, x.id)?.label.match(/^Waiting on (.+)/)?.[1] ?? null,
})

/** What the right panel (on a phone: the whole screen) shows instead of the conversation. */
function Side({ s, x, side, entries, onSent }: { s: AppState; x: Session; side: SessionSide; entries: TranscriptEntry[] | null; onSent: () => void }) {
  if (side === 'changes') return <SessionChanges x={x} onSent={onSent} />
  if (side === 'instructions') return <Instructions s={s} x={x} />
  return <Transcript entries={entries} {...talk(s, x)} toolsOnly dense={false} />
}

/** The session's shell, or why a phone has none. `tail`: buttons at the end of its toolbar. */
function TerminalBody({ s, x, tail }: { s: AppState; x: Session; tail?: ReactNode }) {
  if (REMOTE && !s.settings.remoteTerminal) {
    return <EmptyState icon={SquareTerminal} title="The terminal is off for phone access" body="It gives this phone a shell on your computer, so it is off until you turn it on: Settings, Phone access, on the computer itself." />
  }
  return (
    <Suspense fallback={<Spinner label="Opening the terminal…" />}>
      <SessionTerminal s={s} x={x} tail={tail} />
    </Suspense>
  )
}

/** A header button that shows or hides one of the session's panels. */
function PanelToggle({ on, label, keys, icon: Icon, onClick }: { on: boolean; label: string; keys: string; icon: Action['icon']; onClick: () => void }) {
  return (
    <button className={`btn btn-ghost btn-sm btn-square ${on ? 'bg-base-content/8 text-primary' : 'text-muted'}`} title={`${on ? 'Hide' : 'Show'} ${label.toLowerCase()} (${keys})`} aria-label={label} aria-pressed={on} onClick={onClick}>
      <Icon size={15} />
    </button>
  )
}

/**
 * One session: a header row, the conversation and its message box, the right panel (changes, tool
 * activity, instructions; Ctrl+D) and the terminal drawer under the conversation (Ctrl+J). On a
 * phone it is the whole screen and shows one of them at a time, picked from the header's menu.
 */
function SessionView({ s, x, phone }: { s: AppState; x: Session; phone: boolean }) {
  const side = useUi((u) => u.sessionSide)
  const terminal = useUi((u) => u.sessionTerminal)
  const sideWidth = useUi((u) => u.sideWidth)
  const terminalHeight = useUi((u) => u.terminalHeight)
  const entries = useTranscript(x.id)
  const res = s.resources.perSession[x.id]
  const a = sessionActions(s, x)
  const repo = s.repos.find((r) => r.id === x.repoId)
  const look = sessionLook(s, x)
  const meta = [
    shortModel(x.model),
    duration((x.endedAt ?? Date.now()) - x.startedAt),
    `${x.turns} turns`,
    // Only Claude Code reports what a session cost.
    ...(x.agent === 'claude' ? [money(x.costUsd)] : []),
    `${tokens(x.inputTokens)} in`,
    `${tokens(x.outputTokens)} out`,
    ...(res ? [`CPU ${Math.round(res.cpu / s.resources.cores)}%`, bytes(res.memory)] : []),
  ].join(' · ')
  // A phone shows one thing at a time: the conversation (null), a side view or the terminal. Each
  // session opens on its conversation; a command picked for the terminal switches to it.
  const [only, setOnly] = useState<SessionSide | 'terminal' | null>(null)
  const typed = useUi((u) => u.typed?.session === x.id)
  if (phone && typed && only !== 'terminal') setOnly('terminal')
  const view = phone ? only : null
  const close = () => ui.set({ sessionSide: null })

  return (
    // `data-chat`: on a phone the tab bar and the browser's title bar step aside for an open session
    // (styles.css), so it keeps clear of the home indicator itself. It bleeds to the panel's edges
    // (App pads the page), as the panels inside run to them.
    <div data-chat="" className="-mx-4 -mb-6 flex min-h-0 flex-1 flex-col max-md:pb-[env(safe-area-inset-bottom)] md:-mx-6">
      <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-base-content/6 px-4 py-1 md:px-6" onContextMenu={(e) => openMenu(e, sessionMenu(s, x))}>
        <button className="btn btn-ghost btn-sm btn-square -ml-2 md:hidden" aria-label="Back to the sessions" onClick={closeDetail}>
          <ChevronLeft size={22} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex md:hidden">
              <SessionDot s={s} x={x} />
            </span>
            {repo && (
              <>
                <button className="faint max-w-48 shrink-0 truncate text-[13px] transition-colors hover:text-base-content max-md:hidden" title={`${repo.name}: repository settings`} onClick={() => openRepo(repo.id)}>
                  {repo.name}
                </button>
                <span className="faint text-[13px] max-md:hidden" aria-hidden>
                  /
                </span>
              </>
            )}
            <h1 className="min-w-0 truncate text-[15px] leading-6 font-semibold md:text-[13px]" title={`${x.title}\n${meta}`}>
              {x.title}
            </h1>
            <span className="flex shrink-0 max-md:hidden">
              <SessionBadge s={s} x={x} />
            </span>
            <span className="faint ml-1 min-w-0 truncate text-xs tabular-nums max-xl:hidden">{meta}</span>
          </div>
          <p className="faint truncate text-xs tabular-nums md:hidden">
            {look.label} · {meta}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1 md:hidden">
          <ActionButtons icons small items={[a.stop]} />
          {/* The other views are in the menu too: each takes the screen, as the panels have no room beside the conversation. */}
          <button
            className="btn btn-ghost btn-sm btn-square -mr-2"
            aria-label="Views and actions"
            aria-haspopup="menu"
            onClick={(e) =>
              openMenu(e, [
                [
                  { label: 'Conversation', icon: view == null ? Check : MessageSquare, run: () => setOnly(null) },
                  ...SIDES.map(([v, label, icon]) => ({ label, icon: view === v ? Check : icon, run: () => setOnly(v) })),
                  { label: 'Terminal', icon: view === 'terminal' ? Check : SquareTerminal, run: () => setOnly('terminal') },
                ],
                ...sessionMenu(s, x),
              ])
            }
          >
            <Ellipsis size={20} />
          </button>
        </span>
        <span className="flex shrink-0 items-center gap-1 max-md:hidden">
          <ActionButtons small items={a.state} />
          {a.handOver.length > 0 && (
            <div className="dropdown dropdown-end">
              <button tabIndex={0} className="btn btn-ghost btn-sm btn-square text-muted" title="Hand over to another agent" aria-label="Hand over to another agent">
                <ArrowRightLeft size={15} />
              </button>
              <ul tabIndex={0} role="menu" className="dropdown-content menu menu-sm z-30 w-64 rounded-box border hairline bg-base-100 p-1 shadow-xl">
                <li className="menu-title text-xs">Continue this work in a new session</li>
                {/* The menu closes when it loses the focus. */}
                <ActionItems items={a.handOver} before={() => document.activeElement instanceof HTMLElement && document.activeElement.blur()} />
              </ul>
            </div>
          )}
          <span className="mx-1 h-5 w-px bg-base-content/10" />
          <PanelToggle on={terminal} label="Terminal" keys="Ctrl J" icon={PanelBottom} onClick={toggleTerminal} />
          <PanelToggle on={side != null} label="Changes and details" keys="Ctrl D" icon={PanelRight} onClick={() => toggleSide(side ?? undefined)} />
          <button className="btn btn-ghost btn-sm btn-square -mr-2 text-muted" aria-label="More actions" aria-haspopup="menu" title="More actions" onClick={(e) => openMenu(e, [a.tools, [a.remove]])}>
            <Ellipsis size={16} />
          </button>
        </span>
      </header>
      {x.error && (
        <div className="shrink-0 px-4 pt-3 md:px-6">
          <Banner tone="error">{x.error.slice(0, 600)}</Banner>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col px-4 pt-4 pb-4 md:px-6">
            {view === 'terminal' ? (
              <TerminalBody s={s} x={x} />
            ) : view ? (
              <Side s={s} x={x} side={view} entries={entries} onSent={() => setOnly(null)} />
            ) : (
              <Conversation s={s} x={x} entries={entries} />
            )}
          </div>
          {!phone && terminal && (
            <>
              <ResizeHandle axis="y" resizes="after" min={140} max={window.innerHeight * 0.7} reset={TERMINAL_HEIGHT} onChange={(terminalHeight) => ui.set({ terminalHeight })} label="Resize the terminal" className="h-1.5 -mb-1.5 z-10" />
              <section aria-label="Terminal" className="scroll-thin flex shrink-0 flex-col overflow-y-auto border-t hairline bg-base-300/40 px-4 pt-2 pb-3 animate-in md:px-6" style={{ height: `min(${terminalHeight}px, 70%)` }}>
                <TerminalBody
                  s={s}
                  x={x}
                  tail={
                    <button className="btn btn-ghost btn-xs btn-square" title="Hide the terminal (Ctrl J); its shell keeps running" aria-label="Hide the terminal" onClick={toggleTerminal}>
                      <X size={14} />
                    </button>
                  }
                />
              </section>
            </>
          )}
        </div>
        {!phone && side && (
          <>
            <ResizeHandle resizes="after" min={340} max={window.innerWidth * 0.7} reset={SIDE_WIDTH} onChange={(sideWidth) => ui.set({ sideWidth })} label="Resize the panel" className="z-10 -mr-1.5 w-1.5 max-lg:hidden" />
            {/* Below 1024px there is no room beside the conversation: the panel lies over it. */}
            <aside aria-label={SIDES.find(([v]) => v === side)![1]} className="flex min-w-0 shrink-0 flex-col border-l hairline bg-base-200 animate-in max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:shadow-2xl" style={{ width: `min(${sideWidth}px, 85%)` }}>
              <div className="flex h-11 shrink-0 items-center gap-2 border-b border-base-content/6 pr-2 pl-3">
                <Segmented<SessionSide> value={side} onChange={(sessionSide) => ui.set({ sessionSide })} options={SIDE_OPTIONS} />
                <span className="flex-1" />
                <button className="btn btn-ghost btn-sm btn-square" title="Close the panel (Ctrl D)" aria-label="Close the panel" onClick={close}>
                  <X size={15} />
                </button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col p-3">
                <Side s={s} x={x} side={side} entries={entries} onSent={() => {}} />
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  )
}

/** What the agent is asking, the conversation, and the message box. `dense` is for a pane in the side-by-side grid. */
function Conversation({ s, x, entries, dense = false }: { s: AppState; x: Session; entries: TranscriptEntry[] | null; dense?: boolean }) {
  const pending = s.questions.filter((q) => q.sessionId === x.id && q.status === 'pending')
  return (
    <>
      {/* In a pane a tall question scrolls by itself, so the conversation and the message box stay in view. */}
      {pending.length > 0 && (
        <div className={dense ? 'scroll-thin mb-2 max-h-[55%] shrink-0 space-y-2 overflow-y-auto' : `${COLUMN} mb-3 space-y-3`}>
          {pending.map((q) => (
            <QuestionCard key={q.id} s={s} q={q} compact />
          ))}
        </div>
      )}
      <Transcript entries={entries} {...talk(s, x)} toolsOnly={false} dense={dense} />
      <Composer x={x} queued={s.queued[x.id] ?? []} repeated={s.repeated[x.id] ?? NONE} dense={dense} entries={entries} />
    </>
  )
}

/** One session in the side-by-side grid: a one-line header, the conversation and a small message box. */
function SessionPane({ s, x, active, className }: { s: AppState; x: Session; active: boolean; className: string }) {
  const stopping = isStopping(s, x.id)
  const entries = useTranscript(x.id)
  return (
    // A click anywhere in a pane gives it the focus: list clicks then replace this pane.
    <section className={`surface flex min-h-0 min-w-0 flex-col p-3 animate-in ${active ? 'outline-1 -outline-offset-1 outline-primary/60' : ''} ${className}`} onPointerDownCapture={() => active || showSession(x.id)}>
      <div className="mb-2 flex items-center gap-1.5" onContextMenu={(e) => openMenu(e, sessionMenu(s, x))}>
        <SessionDot s={s} x={x} />
        <h2 className="ml-1 min-w-0 flex-1 truncate text-sm font-semibold" title={`${x.title} · ${shortModel(x.model)} · ${x.turns} turns · ${used(x)}`}>
          {x.title}
        </h2>
        {x.taskId != null && <button className="btn btn-ghost btn-xs" onClick={() => openTask(x.taskId!)}>#{x.taskId}</button>}
        {isLive(x.status) && (
          <button
            className="btn btn-ghost btn-xs btn-square text-error"
            title={stopping ? 'Stopping…' : 'Interrupt and stop; send a message later to resume'}
            aria-label={stopping ? `Stopping ${x.title}` : `Stop ${x.title}`}
            disabled={stopping}
            onClick={() => send({ type: 'stopSession', id: x.id })}
          >
            {stopping ? <Busy /> : <Square size={12} />}
          </button>
        )}
        <button className="btn btn-ghost btn-xs btn-square" title="Show this session alone, with tool activity and instructions" aria-label={`Show ${x.title} alone`} onClick={() => openSession(x.id)}>
          <Maximize2 size={13} />
        </button>
        <button className="btn btn-ghost btn-xs btn-square" title="Close this pane" aria-label={`Close ${x.title}`} onClick={() => closePane(x.id)}>
          <X size={14} />
        </button>
      </div>
      {x.error && (
        <div className="mb-2">
          <Banner tone="error">{x.error.slice(0, 300)}</Banner>
        </div>
      )}
      <Conversation s={s} x={x} entries={entries} dense />
    </section>
  )
}

/** The conversation's column: as wide as reads well, in the middle of a wide window. */
const COLUMN = 'mx-auto w-full max-w-3xl'

/** `waitingOn`: a background job Claude is waiting for (say, CI), shown instead of "working". */
/** `repo`: the session's GitHub repository, so `#123` in the agent's messages links to it. `who`: the agent's name. */
// Memo: a conversation thousands of messages long is laid out again only when it or these change, not with every update of the state.
const Transcript = memo(function Transcript({ entries, who, repo, toolsOnly, dense, working, waitingOn }: { entries: TranscriptEntry[] | null; who: string; repo: string | null; toolsOnly: boolean; dense: boolean; working: boolean; waitingOn: string | null }) {
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const list = entries?.filter((e) => !toolsOnly || e.kind === 'tool_use' || e.kind === 'tool_result') ?? []
  // A message found by search: shown in place of following the newest one.
  const focus = useUi((u) => u.focusEntry)
  useLayoutEffect(() => {
    const found = focus != null ? box.current?.querySelector(`[data-entry="${focus}"]`) : null
    if (found) {
      stick.current = false
      found.scrollIntoView({ block: 'center' })
    } else if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [list.length, focus])
  // The box gets shorter when the message box grows or a phone's keyboard opens: the newest message stays in view.
  useEffect(() => {
    const el = box.current!
    const resized = new ResizeObserver(() => stick.current && (el.scrollTop = el.scrollHeight))
    resized.observe(el)
    return () => resized.disconnect()
  }, [])
  // Where the conversation is while it is laid out: whether the agent has spoken in this turn, and when the turn began.
  let turn: { spoke: boolean; began: number | null } = { spoke: false, began: null }
  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
      className={`scroll-thin flex-1 overflow-y-auto pr-1 ${dense ? 'min-h-12' : 'min-h-40'}`}
    >
      <div className={dense ? 'space-y-2' : `${COLUMN} space-y-2`}>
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
        : groupTools(list).map((g, i, all) => {
            if (Array.isArray(g)) return <ToolGroup key={g[0]!.id} entries={g} active={working && i === all.length - 1} />
            // A turn runs from the developer's message to its result. Messages sent one after another before
            // the agent answers count from the first; one sent after it spoke starts the count again, so a
            // turn that was stopped yesterday does not make today's look a day long.
            const opens = g.kind === 'assistant' && !turn.spoke
            const took = g.kind === 'result' && turn.began != null ? g.at - turn.began : null
            if (g.kind === 'assistant') turn.spoke = true
            else if (g.kind === 'user') turn = { spoke: false, began: turn.spoke ? g.at : (turn.began ?? g.at) }
            else if (g.kind === 'result') turn = { spoke: false, began: null }
            return <Entry key={g.id} e={g} repo={repo} who={who} found={g.id === focus} opens={opens} took={took} />
          })}
      {working && entries && (
        <div className="faint flex items-center gap-2 py-1 text-xs">
          <span className="loading loading-dots loading-xs" /> {waitingOn ? `Waiting on ${waitingOn}…` : `${who} is working…`}
        </div>
      )}
      </div>
    </div>
  )
})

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

/** `who` names the agent on its messages; tool entries don't show it. */
/**
 * `found`: the message a search led to, marked so it stands out. `opens`: the first thing the agent
 * says in a turn, which carries its name. `took`: how long the turn that ends here ran.
 */
function Entry({ e, repo, who, found = false, opens = false, took = null }: { e: TranscriptEntry; repo?: string | null; who?: string; found?: boolean; opens?: boolean; took?: number | null }) {
  const mark = found ? 'outline-2 outline-offset-2 outline-primary/70' : ''
  switch (e.kind) {
    case 'user': {
      const { text, images } = splitImages(e.text, () => '')
      return (
        // The developer's messages sit to the right, as in a chat; the agent's take the full width.
        <div data-entry={e.id} className="flex flex-col items-end">
          <div className={`max-w-[88%] rounded-box bg-base-content/7 px-3.5 py-2.5 ${mark}`}>
            {/* What the developer writes is Markdown too: a task's instructions, a review's quoted lines. */}
            {text && <Markdown repo={repo}>{text.slice(0, 4000)}</Markdown>}
            {images.length > 0 && (
              <div className={`flex flex-wrap gap-2 ${text ? 'mt-2' : ''}`}>
                {images.map((name) => (
                  <AttachedImage key={name} name={name} />
                ))}
              </div>
            )}
          </div>
          <span className="faint mt-1 text-[11px] tabular-nums">{clockSecs(e.at)}</span>
        </div>
      )
    }
    case 'assistant':
      return (
        <div data-entry={e.id} className={`rounded-field py-1 ${mark}`}>
          {opens && (
            <div className="mb-1 flex items-center gap-2 text-xs">
              <span className="font-semibold">{who}</span>
              <span className="faint">{clockSecs(e.at)}</span>
            </div>
          )}
          <Markdown repo={repo} terminal={e.sessionId}>{e.text}</Markdown>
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
      // A turn that went well ends quietly; one that failed should be seen.
      return e.isError ? (
        <div className="flex items-center gap-2 rounded-field bg-error/10 px-3 py-2 text-xs font-medium text-error">
          <CircleX size={14} /> Turn ended with an error
        </div>
      ) : (
        <div className="faint flex items-center gap-2 py-0.5 text-xs">
          <CircleCheck size={13} className="shrink-0 text-success" />
          {/* A turn over within the second has no time worth telling. */}
          {took != null && took >= 1000 ? `Worked for ${duration(took)}` : 'Turn finished'}
          <span className="h-px flex-1 bg-base-content/8" />
        </div>
      )
    case 'error':
      return <Banner tone="error">{e.text.slice(0, 800)}</Banner>
    case 'system':
      return <p className="faint text-xs">{e.text}</p>
  }
}

/** While Claude is busy, messages queue (sent when the turn ends); "Send now" steers the running turn. */
/** How often a message can repeat, in minutes, and how that reads. */
const REPEATS = [30, 60, 120, 360, 720, 1440]
const span = (minutes: number) => (minutes < 60 ? `${minutes} minutes` : minutes === 60 ? 'hour' : `${minutes / 60} hours`)
const NONE: RepeatedMessage[] = []

/** `entries`: the conversation, for recalling an earlier prompt with the arrow keys. */
function Composer({ x, queued, repeated, dense, entries }: { x: Session; queued: QueuedMessage[]; repeated: RepeatedMessage[]; dense: boolean; entries: TranscriptEntry[] | null }) {
  const [text, setText] = useState('')
  // Which earlier prompt is in the box (counted from the oldest), while the arrow keys walk through them.
  const [recalled, setRecalled] = useState<number | null>(null)
  /** Up in an empty box brings back the prompt before; Down goes forward again, and past the newest empties the box. */
  const recall = (step: -1 | 1) => {
    const sent = [...new Set((entries ?? []).filter((e) => e.kind === 'user').map((e) => withoutImages(e.text)).filter(Boolean))]
    const at = (recalled ?? sent.length) + step
    if (at < 0 || !sent.length) return
    setRecalled(at < sent.length ? at : null)
    setText(sent[at] ?? '')
  }
  const images = useAttachments()
  const busy = isLive(x.status)
  const who = AGENT_LABEL[x.agent]
  const ready = text.trim() !== '' || images.images.length > 0
  /** `every`: also send it again every that many minutes from now on. */
  const submit = async (every = 0) => {
    if (!ready) return
    const message = await images.attachTo(text)
    if (message == null) return
    send({ type: 'sendMessage', session: x.id, text: message })
    if (every) send({ type: 'repeatMessage', session: x.id, text: message, everyMinutes: every })
    setText('')
  }
  return (
    <div className={`mt-3 border hairline p-2 transition-colors focus-within:border-primary/50 ${dense ? 'rounded-box bg-base-200' : `${COLUMN} rounded-2xl bg-base-100 shadow-lg shadow-black/10`}`}>
      {queued.length > 0 && (
        <div className="mb-2 space-y-1 border-b hairline pb-2">
          <div className="faint px-1 text-xs">Queued · sent when {who} finishes this turn</div>
          {queued.map((m) => {
            const words = withoutImages(m.text)
            const attached = splitImages(m.text).images
            return (
            <div key={m.id} className="flex items-center gap-2 rounded-md bg-base-content/4 py-1 pr-1 pl-2.5 text-sm">
              <Clock size={13} className="faint shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={words}>{words}</span>
              {attached.length > 0 && <span className="faint shrink-0 text-xs">{attached.length === 1 ? '1 image' : `${attached.length} images`}</span>}
              <button className="btn btn-ghost btn-xs shrink-0" title={`Send to ${who} now; it picks the message up at its next step`} onClick={() => send({ type: 'sendQueuedNow', session: x.id, id: m.id })}>
                <Send size={12} /> Send now
              </button>
              <button
                className="btn btn-ghost btn-xs btn-square shrink-0"
                aria-label="Edit this message"
                title="Take it back into the box to change it"
                onClick={() => {
                  setText((draft) => [draft.trim(), m.text].filter(Boolean).join('\n\n'))
                  send({ type: 'removeQueued', session: x.id, id: m.id })
                }}
              >
                <Pencil size={12} />
              </button>
              <button className="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Remove from queue" title="Remove from queue" onClick={() => send({ type: 'removeQueued', session: x.id, id: m.id })}>
                <X size={13} />
              </button>
            </div>
            )
          })}
        </div>
      )}
      {repeated.length > 0 && (
        <div className="mb-2 space-y-1 border-b hairline pb-2">
          {repeated.map((m) => (
            <div key={m.id} className="flex items-center gap-2 rounded-md bg-base-content/4 py-1 pr-1 pl-2.5 text-sm">
              <Repeat size={13} className="faint shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={m.text}>{withoutImages(m.text)}</span>
              <span className="faint shrink-0 text-xs tabular-nums">every {span(m.everyMinutes)} · next {clockSecs(m.next).slice(0, 5)}</span>
              <button className="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Stop repeating" title="Stop repeating" onClick={() => send({ type: 'removeRepeated', session: x.id, id: m.id })}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <PickedAttachments images={images} className="px-1 pt-1 pb-2" />
      {/* The box is one line that grows with what is typed, so the conversation keeps the height. In a pane the buttons sit beside it. */}
      <div className={dense ? 'flex items-end gap-1' : ''}>
        <textarea
          {...images.box}
          className={`min-w-0 resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-faint [field-sizing:content] ${dense ? 'max-h-32 flex-1' : 'max-h-48 w-full'}`}
          // Only where the browser cannot size the box by its text: there it stays this tall.
          rows={dense ? 1 : 2}
          aria-label={`Message to ${x.title}`}
          placeholder={busy ? 'Queue a message…' : 'Send a follow-up…'}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setRecalled(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void submit()
            } else if ((e.key === 'ArrowUp' && (text === '' || recalled != null)) || (e.key === 'ArrowDown' && recalled != null)) {
              e.preventDefault()
              recall(e.key === 'ArrowUp' ? -1 : 1)
            }
          }}
        />
        <div className={`flex shrink-0 items-center gap-1 ${dense ? '' : 'pr-1'}`}>
          <AttachButton images={images} />
          <div className="dropdown dropdown-top">
            <button type="button" tabIndex={0} className="btn btn-ghost btn-sm btn-square shrink-0" disabled={!ready} title="Send now, and again on a schedule" aria-label="Send now, and again on a schedule">
              <Repeat size={15} />
            </button>
            <ul tabIndex={0} className="dropdown-content menu menu-sm z-10 w-56 rounded-box border hairline bg-base-100 p-1 shadow-xl">
              <li className="menu-title text-xs">Send now, then again every</li>
              {REPEATS.map((minutes) => (
                <li key={minutes}>
                  <button
                    type="button"
                    onClick={() => {
                      void submit(minutes)
                      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
                    }}
                  >
                    {span(minutes)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {!dense && (
            <span className="faint mr-auto text-xs max-md:invisible">
              <Kbd>Ctrl Enter</Kbd> to {busy ? 'queue' : 'send'}
            </span>
          )}
          <button className={`btn btn-primary btn-sm ${dense ? 'btn-square' : ''}`} disabled={!ready} title={`${busy ? 'Queue' : 'Send'} (Ctrl Enter)`} onClick={() => void submit()}>
            {busy ? <Clock size={14} /> : <Send size={14} />} {!dense && (busy ? 'Queue' : 'Send')}
          </button>
        </div>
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
