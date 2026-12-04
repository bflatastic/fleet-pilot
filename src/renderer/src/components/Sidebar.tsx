// The sidebar: the fleet's pages at the top, every session below it under its repository, and the
// queue, usage and settings at the bottom. A phone has a tab bar instead; its More opens the same
// list as a sheet over the page.

import { Archive, ArchiveRestore, ChevronRight, Columns2, Ellipsis, FolderGit2, ListTodo, Pause, Pin, PinOff, Play, Plus, SquarePen, X, type LucideIcon } from 'lucide-react'
import { memo, useMemo, useState, useSyncExternalStore } from 'react'

import type { AppState } from '../../../shared/api'
import { activeAccount, isLive, type Repo, type Session } from '../../../shared/model'
import { sessionGroups, sessionPanes, type SessionGroup } from '../../../shared/panes'
import { agoShort } from '../lib/format'
import { PAGE_META } from '../lib/pages'
import { FLEET, getAppState, go, openBeside, openDialog, openMenu, openRepo, send, showSession, SIDEBAR_WIDTH, ui, useUi, type Page } from '../lib/store'
import { decisionCount } from '../pages/Inbox'
import { sessionMenu } from '../pages/Sessions'
import { Logo } from './TitleBar'
import { Toasts } from './Toasts'
import { Dot, ResizeHandle, Row, sessionLook, toneText, type Tone } from './ui'
import { UsageMeter } from './Usage'
import { useMedia } from '../lib/web-api'

/** Relative times in the list move on once a minute: one clock for every row. */
let minute = Date.now()
const minuteListeners = new Set<() => void>()
setInterval(() => {
  minute = Date.now()
  minuteListeners.forEach((l) => l())
}, 60_000)
const useMinute = () =>
  useSyncExternalStore(
    (l) => {
      minuteListeners.add(l)
      return () => void minuteListeners.delete(l)
    },
    () => minute,
  )

const WIDE = '(min-width: 1024px)'

/** Sessions a repository shows before "Show more"; pinned and running ones always show. */
const SHOWN = 6

const BADGE_TONE = {
  warning: 'bg-warning/15 text-warning',
} as const

/** A page in the fleet list. `icon`: the folded list's square button, the label as its tooltip. */
function NavItem({ page, badge, icon = false }: { page: Page; badge?: number; icon?: boolean }) {
  const active = useUi((u) => u.page === page)
  const { label, icon: Icon } = PAGE_META[page]
  const key = FLEET.indexOf(page as (typeof FLEET)[number]) + 1
  const tip = key > 0 ? `${label}  (Ctrl ${key})` : label
  return (
    <button
      onClick={() => go(page)}
      title={icon ? tip : undefined}
      aria-label={icon ? label : undefined}
      aria-current={active ? 'page' : undefined}
      className={`group relative flex h-7 items-center rounded-md pointer-coarse:h-9 text-[13px] font-medium transition-colors ${icon ? 'w-7 justify-center' : 'w-full gap-2.5 px-2'} ${
        active ? 'bg-base-content/7 text-base-content shadow-[inset_0_1px_0_var(--edge)]' : 'text-muted hover:bg-base-content/4 hover:text-base-content'
      }`}
    >
      <Icon size={icon ? 15 : 16} className={active ? 'text-primary' : 'text-faint transition-colors group-hover:text-muted'} />
      {!icon && <span className="flex-1 truncate text-left">{label}</span>}
      {!!badge &&
        (icon ? (
          <span className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" />
        ) : (
          <span className={`grid h-[18px] min-w-[18px] place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${BADGE_TONE.warning}`}>{badge}</span>
        ))}
    </button>
  )
}

/** A small heading of the sidebar, with buttons on the right. `onToggle` makes it fold what is under it. */
function SectionHeading({ label, folded, onToggle, className = '', children }: { label: string; folded?: boolean; onToggle?: () => void; className?: string; children?: React.ReactNode }) {
  return (
    <div className={`flex h-7 items-center gap-1 pl-2 ${className}`}>
      {onToggle ? (
        <button className="section-label group flex min-w-0 flex-1 items-center gap-1 text-left hover:text-muted" aria-expanded={!folded} onClick={onToggle}>
          {label}
          <ChevronRight size={12} className={`opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100 ${folded ? '' : 'rotate-90'}`} />
        </button>
      ) : (
        <span className="section-label min-w-0 flex-1 truncate">{label}</span>
      )}
      {children}
    </div>
  )
}

const SMALL = 'grid size-6 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-base-content/8 hover:text-base-content'

/** The fleet's pages. Folded, they make one row of icons and leave the sessions more room. */
function Fleet({ s }: { s: AppState }) {
  const folded = useUi((u) => u.fleetFolded)
  const inbox = decisionCount(s)
  // Settings sits at the bottom of the sidebar.
  const pages = FLEET.filter((p) => p !== 'settings')
  return (
    <section className="shrink-0 pt-1">
      <SectionHeading label="Fleet" folded={folded} onToggle={() => ui.set({ fleetFolded: !folded })} />
      {folded ? (
        <div className="flex flex-wrap gap-px">
          {pages.map((p) => (
            <NavItem key={p} page={p} icon badge={p === 'inbox' ? inbox : 0} />
          ))}
        </div>
      ) : (
        <div className="space-y-px">
          {pages.map((p) => (
            <NavItem key={p} page={p} badge={p === 'inbox' ? inbox : 0} />
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * What a row shows of how its session is: a dot while it runs or needs you, and then a word on the
 * right. Finished and stopped sessions get no dot, so the ones that matter stand out.
 */
interface Look {
  tone: Tone
  pulse: boolean
  dot: boolean
  flag: string | null
}
const lookOf = (s: AppState, x: Session): Look => {
  const look = sessionLook(s, x)
  const flag = look.stopping || look.stalled || x.status === 'waiting' || x.status === 'failed' ? look.label : null
  return { tone: look.tone, pulse: look.pulse, dot: flag != null || isLive(x.status), flag }
}

/**
 * One session in the list. Memo: its props are the session's row, which keeps its identity until
 * the session changes, and plain values, so an update of the state redraws only the rows it touched.
 */
const SessionRow = memo(function SessionRow({ x, selected, tone, pulse, dot, flag }:{ x: Session; selected: boolean; /** Changes once a minute, so the time is drawn again. */ now: number } & Look) {
  const live = isLive(x.status)
  const beside = () => {
    const u = ui.get()
    return u.page === 'sessions' && u.selection.session != null && u.selection.session !== x.id && matchMedia(WIDE).matches
  }
  return (
    <Row
      dense
      selected={selected}
      className="group pl-6 text-[13px]"
      title={x.title}
      onClick={() => showSession(x.id)}
      // Ctrl+click adds the session beside the open ones.
      onClickCapture={(e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.stopPropagation()
        openBeside(x.id)
      }}
      onDoubleClick={() => openDialog({ kind: 'renameSession', id: x.id, title: x.title })}
      menu={() => sessionMenu(getAppState(), x, [beside() && { label: 'Open beside the open sessions', icon: Columns2, run: () => openBeside(x.id) }])}
    >
      {dot ? <Dot tone={tone} pulse={pulse} /> : <span className="size-2 shrink-0" />}
      {x.pinned && <Pin size={11} className="-mr-0.5 shrink-0 text-primary" aria-label="Pinned" />}
      <span className={`min-w-0 flex-1 truncate ${selected ? 'font-medium text-base-content' : 'text-base-content/85'}`}>{x.title}</span>
      {/* The time gives way to the row's buttons under the pointer, or when the keyboard reaches the row. */}
      <span className={`shrink-0 text-[11px] tabular-nums group-hover:hidden group-focus-visible:hidden group-has-focus-visible:hidden ${flag ? `font-medium ${toneText(tone)}` : 'faint'}`}>
        {flag ?? agoShort(x.lastActivity)}
      </span>
      <span className="-my-1 -mr-1 hidden shrink-0 items-center group-hover:flex group-focus-visible:flex group-has-focus-visible:flex">
        {!x.archived && (
          <button
            className={SMALL}
            title={x.pinned ? 'Unpin' : 'Pin to the top'}
            aria-label={x.pinned ? `Unpin ${x.title}` : `Pin ${x.title}`}
            onClick={(e) => {
              e.stopPropagation()
              send({ type: 'pinSession', id: x.id, on: !x.pinned })
            }}
          >
            {x.pinned ? <PinOff size={13} /> : <Pin size={13} />}
          </button>
        )}
        {!live && (
          <button
            className={SMALL}
            title={x.archived ? 'Bring back to the list' : 'Archive: out of the list, kept and searchable'}
            aria-label={x.archived ? `Bring back ${x.title}` : `Archive ${x.title}`}
            onClick={(e) => {
              e.stopPropagation()
              send({ type: 'archiveSession', id: x.id, on: !x.archived })
            }}
          >
            {x.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
          </button>
        )}
      </span>
    </Row>
  )
})

/** A repository's heading: folds its sessions, and starts a new one there. */
function RepoHeading({ repo, folded, busy, empty }: { repo: Repo | null; folded: boolean; busy: Tone | null; empty: boolean }) {
  const name = repo?.name ?? 'No repository'
  const toggle = () => repo && ui.set((u) => ({ foldedRepos: folded ? u.foldedRepos.filter((id) => id !== repo.id) : [...u.foldedRepos, repo.id] }))
  const repoId = repo?.id ?? null
  return (
    <div
      // A repository without sessions stays, for its +, but steps back.
      className={`group flex h-7 items-center gap-1 rounded-md pr-1 pl-1.5 pointer-coarse:h-9 text-[13px] font-medium hover:bg-base-content/4 hover:text-base-content ${empty ? 'text-faint' : 'text-muted'}`}
      onContextMenu={(e) =>
        openMenu(e, [
          [
            { label: 'New session here', icon: SquarePen, run: () => openDialog({ kind: 'newSession', repoId }) },
            { label: 'New task here', icon: ListTodo, run: () => openDialog({ kind: 'newTask', repoId }) },
            repo && { label: 'Repository settings', icon: FolderGit2, run: () => openRepo(repo.id) },
          ],
        ])
      }
    >
      <button className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left" aria-expanded={!folded} onClick={toggle} disabled={!repo || empty}>
        <ChevronRight size={13} className={`shrink-0 text-faint transition-transform ${folded ? '' : 'rotate-90'} ${repo && !empty ? '' : 'invisible'}`} />
        <span className="min-w-0 truncate">{name}</span>
        {/* Folded, a repository still says when one of its sessions runs or waits. */}
        {busy && <Dot tone={busy} />}
      </button>
      <button className={`${SMALL} opacity-0 group-hover:opacity-100 focus-visible:opacity-100`} title={`New session in ${name}`} aria-label={`New session in ${name}`} onClick={() => openDialog({ kind: 'newSession', repoId })}>
        <Plus size={14} />
      </button>
    </div>
  )
}

/** One repository and its sessions; past `SHOWN` the quieter ones wait behind "Show more". */
function Group({ s, g, folded, open, now }: { s: AppState; g: SessionGroup; folded: boolean; open: string[]; now: number }) {
  const [all, setAll] = useState(false)
  const looks = g.sessions.map((x) => lookOf(s, x))
  const busy = looks.some((l) => l.flag && l.tone === 'warning') ? 'warning' : g.sessions.some((x) => isLive(x.status)) ? 'primary' : null
  // Sorted pinned and running first, so the rest are the ones to hide; an open one always shows.
  const shown = g.sessions.flatMap((x, i) => (all || i < SHOWN || x.pinned || isLive(x.status) || open.includes(x.id) ? [[x, looks[i]!] as const] : []))
  const hidden = g.sessions.length - shown.length
  return (
    <div>
      <RepoHeading repo={g.repo} folded={folded} busy={folded ? busy : null} empty={!g.sessions.length} />
      {!folded && (
        <div className="space-y-px">
          {shown.map(([x, look]) => (
            <SessionRow key={x.id} x={x} selected={open.includes(x.id)} now={now} {...look} />
          ))}
          {(hidden > 0 || all) && g.sessions.length > SHOWN && (
            <button className="faint flex h-7 w-full items-center rounded-md pl-6 text-left text-xs hover:bg-base-content/4 hover:text-muted" onClick={() => setAll(!all)}>
              {all ? 'Show less' : `Show ${hidden} more`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const NO_PANES: string[] = []

/**
 * Every session, under its repository: the way into the conversations. Also the phone's Sessions page.
 * `lead` scrolls with the list above it (the sidebar's fleet pages); its heading then stays in view.
 */
export function SessionList({ s, lead }: { s: AppState; lead?: React.ReactNode }) {
  const archived = useUi((u) => u.showArchived)
  const folded = useUi((u) => u.foldedRepos)
  const selected = useUi((u) => (u.page === 'sessions' ? u.selection.session : null))
  const panes = useUi((u) => (u.page === 'sessions' ? u.sessionPanes : NO_PANES))
  const now = useMinute()
  const groups = useMemo(() => sessionGroups(s.sessions, s.repos, archived), [s.sessions, s.repos, archived])
  // Side by side only from 1024px (pages/Sessions.tsx): narrower, only the session with the focus is open.
  const wide = useMedia(WIDE)
  const open = wide ? sessionPanes(selected, panes) : selected ? [selected] : NO_PANES
  const live = s.sessions.filter((x) => isLive(x.status)).length
  const any = groups.some((g) => g.sessions.length)
  return (
    <section className="scroll-thin -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
      {lead}
      <SectionHeading label={archived ? 'Archived sessions' : 'Sessions'} className={lead ? 'sticky top-0 z-10 bg-base-300' : ''}>
        {live > 0 && !archived && <span className="faint mr-1 text-[11px] tabular-nums">{live} running</span>}
        <button className={`${SMALL} ${archived ? 'bg-base-content/8 text-base-content' : ''}`} title={archived ? 'Back to the sessions' : 'Show archived sessions'} aria-pressed={archived} onClick={() => ui.set({ showArchived: !archived })}>
          <Archive size={14} />
        </button>
        <button className={SMALL} title="New session (Ctrl Shift N)" aria-label="New session" onClick={() => openDialog({ kind: 'newSession' })}>
          <SquarePen size={14} />
        </button>
      </SectionHeading>
      <div className="space-y-1">
        {!s.repos.length && !any ? (
          <Hint text="Add a repository to start sessions in it." action="Add repository" onClick={() => openDialog({ kind: 'addRepo', projectId: null })} />
        ) : archived && !any ? (
          <Hint text="Nothing is archived." />
        ) : (
          <>
            {!any && <Hint text="No sessions yet. Tasks start them, or start one yourself." action="New session" onClick={() => openDialog({ kind: 'newSession' })} />}
            {/* Archived, only the repositories that have some. */}
            {groups.map((g) => (!archived || g.sessions.length > 0) && <Group key={g.repo?.id ?? 'none'} s={s} g={g} folded={g.repo != null && folded.includes(g.repo.id)} open={open} now={now} />)}
          </>
        )}
      </div>
    </section>
  )
}

function Hint({ text, action, onClick }: { text: string; action?: string; onClick?: () => void }) {
  return (
    <div className="px-2 py-3 text-xs leading-relaxed">
      <p className="faint">{text}</p>
      {action && (
        <button className="btn btn-xs mt-2" onClick={onClick}>
          <Plus size={13} /> {action}
        </button>
      )}
    </div>
  )
}

/** The Claude usage, the queue's state with its pause button, and Settings: flat rows like the pages above. */
function Footer({ s, toasts }: { s: AppState; toasts: boolean }) {
  const live = s.sessions.filter((x) => isLive(x.status)).length
  const paused = s.settings.schedulerPaused
  return (
    <div className="relative shrink-0 space-y-px border-t border-base-content/6 py-2">
      {/* Toasts dock over the sidebar's empty part, where they cover no content and no message box. */}
      {toasts && <Toasts className="absolute bottom-full left-0 w-full" />}
      <UsageMeter account={activeAccount(s)} named={s.accounts.length > 1} onClick={() => go('settings')} />
      <div className="flex h-7 items-center gap-2.5 pr-0.5 pl-2 text-[13px] pointer-coarse:h-9">
        <span className="grid w-4 shrink-0 place-items-center">
          <Dot tone={paused ? 'warning' : live ? 'primary' : 'success'} pulse={live > 0 && !paused} />
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{paused ? 'Queue paused' : 'Queue running'}</span>
          <span className="faint text-[11px] tabular-nums">
            {' '}
            · {live} of {s.settings.maxConcurrent} busy
          </span>
        </span>
        <button
          className={SMALL}
          title={paused ? 'Resume the queue' : 'Pause the queue (running sessions continue)'}
          aria-label={paused ? 'Resume the queue' : 'Pause the queue'}
          onClick={() => send({ type: 'setSchedulerPaused', paused: !paused })}
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
      </div>
      <NavItem page="settings" />
    </div>
  )
}

/** The fleet's pages scroll away with the sessions, so the list gets the sidebar's height. */
function Body({ s, toasts }: { s: AppState; toasts: boolean }) {
  return (
    <>
      <SessionList
        s={s}
        lead={
          <>
            <Fleet s={s} />
            <div className="my-2 h-px bg-base-content/6" />
          </>
        }
      />
      <Footer s={s} toasts={toasts} />
    </>
  )
}

/** The window's sidebar: as wide as dragged at its edge; Ctrl+B hides it. Phones get `SidebarSheet`. */
export function Sidebar({ s }: { s: AppState }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const width = useUi((u) => u.sidebarWidth)
  // A phone draws the list only in its sheet, when that is open.
  if (!useMedia('(min-width: 768px)')) return null
  return (
    <>
      <aside className="shrink-0 overflow-hidden bg-base-300 transition-[width] duration-200 ease-out" style={{ width: collapsed ? 0 : width }} aria-hidden={collapsed || undefined} inert={collapsed}>
        {/* As wide as the sidebar even while it folds away, so nothing in it reflows. */}
        <div className="flex h-full flex-col px-3" style={{ width }}>
          <Body s={s} toasts />
        </div>
      </aside>
      {collapsed ? (
        <div className="w-2 shrink-0" />
      ) : (
        <ResizeHandle resizes="before" min={220} max={420} reset={SIDEBAR_WIDTH} onChange={(sidebarWidth) => ui.set({ sidebarWidth })} label="Resize the sidebar" className="w-2" />
      )}
    </>
  )
}

/** Phone: the sidebar as a sheet from the left. Any choice in it, a tap beside it, or back closes it. */
export function SidebarSheet({ s }: { s: AppState }) {
  const open = useUi((u) => u.sheet)
  if (!open) return null
  const close = () => ui.set({ sheet: false })
  return (
    <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal aria-label="Navigation">
      <div className="absolute inset-0 bg-black/50 [animation:fade-in_200ms_ease-out]" onClick={close} />
      <aside className="sheet-left absolute inset-y-0 left-0 flex w-[min(calc(100vw-0.75rem),360px)] flex-col border-r border-base-content/8 bg-base-300 px-3 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-2xl">
        <div className="flex h-12 shrink-0 items-center gap-2 pl-2">
          <Logo />
          <span className="flex-1 text-[13px] font-semibold tracking-tight">Fleet Pilot</span>
          <button className="btn btn-ghost btn-sm btn-square" aria-label="Close" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <Body s={s} toasts={false} />
      </aside>
    </div>
  )
}

/** The phone's tabs: the pages used most. More opens the sidebar's sheet with the rest. */
const TABS: Page[] = ['sessions', 'tasks', 'github', 'inbox']

function Tab({ label, icon: Icon, active, badge = 0, ...rest }: { label: string; icon: LucideIcon; active: boolean; badge?: number } & React.ComponentProps<'button'>) {
  return (
    <button {...rest} className={`relative flex h-full flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${active ? 'text-base-content' : 'text-faint'}`}>
      <Icon size={20} className={active ? 'text-primary' : ''} />
      <span className="max-w-full truncate px-1">{label}</span>
      {badge > 0 && <span className="absolute top-1.5 left-1/2 ml-2 grid h-4 min-w-4 place-items-center rounded-full bg-warning px-1 text-[10px] font-semibold text-warning-content tabular-nums">{badge}</span>}
    </button>
  )
}

/** Phone: the tab bar under the page. An open session takes the whole screen without it (styles.css). */
export function TabBar({ s }: { s: AppState }) {
  const page = useUi((u) => u.page)
  const sheet = useUi((u) => u.sheet)
  const inbox = decisionCount(s)
  return (
    <nav aria-label="Pages" className="box-content flex h-14 shrink-0 border-t border-base-content/8 bg-base-300 pb-[env(safe-area-inset-bottom)] md:hidden">
      {TABS.map((p) => (
        <Tab key={p} {...PAGE_META[p]} active={!sheet && page === p} badge={p === 'inbox' ? inbox : 0} aria-current={page === p ? 'page' : undefined} onClick={() => go(p)} />
      ))}
      <Tab label="More" icon={Ellipsis} active={sheet || !TABS.includes(page)} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => ui.set({ sheet: true })} />
    </nav>
  )
}
