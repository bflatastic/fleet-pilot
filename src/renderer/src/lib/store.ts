// Renderer state: the engine's AppState (pushed from main) plus local UI state (page,
// selection, dialogs, toasts). Both use useSyncExternalStore, so only subscribers re-render.

import { useSyncExternalStore, type ComponentType, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'

import type { AppState, Command } from '../../../shared/api'
import type { Id, Level, Segment } from '../../../shared/model'
import { closeOnePane, openInNewPane, sessionGroups, showInPane, stepSession } from '../../../shared/panes'
import { applyPatch, type StatePatch } from '../../../shared/state-patch'
import { REMOTE } from './web-api'

/** Minimal external store with selector subscriptions. */
function createStore<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next: Partial<T> | ((v: T) => Partial<T>)) {
      value = { ...value, ...(typeof next === 'function' ? next(value) : next) }
      listeners.forEach((l) => l())
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}

// ----- engine state ------------------------------------------------------------------------

let appState: AppState | null = null
const stateListeners = new Set<() => void>()
window.api.onState((patch) => {
  appState = applyPatch(appState, JSON.parse(patch) as StatePatch)
  stateListeners.forEach((l) => l())
})

export function useAppState(): AppState | null {
  return useSyncExternalStore(
    (l) => {
      stateListeners.add(l)
      return () => void stateListeners.delete(l)
    },
    () => appState,
  )
}

/** The state as it is now, for handlers that run later (a menu opened on a row that was drawn earlier). */
export const getAppState = () => appState!

export const send = (c: Command) => window.api.send(c)

/** Each timeline, by session: worked out once per change of the timeline, not on every draw. */
const bySession = new WeakMap<Segment[], Map<string, Segment[]>>()
export function sessionSegments(segments: Segment[]): Map<string, Segment[]> {
  let m = bySession.get(segments)
  if (!m) {
    m = new Map()
    for (const g of segments) {
      const list = m.get(g.sessionId)
      if (list) list.push(g)
      else m.set(g.sessionId, [g])
    }
    bySession.set(segments, m)
  }
  return m
}
/** What a session is doing now: its open timeline segment. */
export const currentSegment = (segments: Segment[], sessionId: string) => sessionSegments(segments).get(sessionId)?.findLast((g) => g.end == null)

// ----- UI state ----------------------------------------------------------------------------

/**
 * The sidebar's fleet list, in order (Ctrl+1…9 follow it), then `sessions`: the open session (or
 * sessions side by side), reached from the sessions listed below the fleet list.
 */
export const PAGES = ['overview', 'inbox', 'github', 'tasks', 'timeline', 'activity', 'repos', 'rules', 'settings', 'sessions'] as const
export type Page = (typeof PAGES)[number]
export const FLEET = PAGES.filter((p): p is Exclude<Page, 'sessions'> => p !== 'sessions')
/** What the open session shows beside its conversation (on a phone: instead of it). */
export type SessionSide = 'changes' | 'tools' | 'instructions'

export interface Selection {
  task: Id | null
  session: string | null
  repo: Id | null
  /** [repoId, number, isPr] */
  github: [Id, number, boolean] | null
  rule: Id | null
}

export interface Toast {
  id: number
  level: Level
  text: string
}

/** Where a repository comes from in the Add repository dialog. */
export type RepoSource = 'github' | 'local' | 'new'

export type Dialog =
  | { kind: 'newTask'; repoId?: Id | null; workflow?: string; title?: string }
  | { kind: 'newSession'; repoId?: Id | null }
  | { kind: 'confirm'; title: string; body: string; confirm: string; danger: boolean; commands: Command[] }
  | { kind: 'merge'; repoId: Id; number: number; title: string }
  | { kind: 'approve'; repoId: Id; number: number }
  | { kind: 'comment'; repoId: Id; number: number; isPr: boolean }
  | { kind: 'close'; repoId: Id; number: number; isPr: boolean }
  | { kind: 'addRepo'; projectId: Id | null; source?: RepoSource }
  | { kind: 'newProject' }
  | { kind: 'renameSession'; id: string; title: string }
  | { kind: 'newWorkflow' }
  | { kind: 'newScript'; repoId: Id }
  | { kind: 'nonStop'; repoId: Id }
  | { kind: 'messageNonStop' }
  /** One task for the listed issues or pull requests of a repository; `workflow` is the one suggested. */
  | { kind: 'batch'; repoId: Id; numbers: number[]; isPr: boolean; workflow: string }
  /** Who does a workflow's work and who reviews it. */
  | { kind: 'workflowAgents'; key: string }
  | { kind: 'newRule'; scope: 'global' | 'repo' | 'workflow'; repoId: Id | null; workflow: string | null }
  | { kind: 'shortcuts' }

/**
 * Something that can be done to a row: a button in its detail panel and a line in its right-click
 * menu, so the two never drift apart. `tone` is how the button stands out (in a menu, `danger`
 * and `caution` are red); `hint` is the longer tooltip.
 */
export interface Action {
  label: string
  icon: ComponentType<{ size?: number }>
  run: () => void
  tone?: 'primary' | 'ghost' | 'caution' | 'danger'
  hint?: string
  disabled?: boolean
}
/** A list written with conditions inline: `live && { … }`. */
export type Actions = (Action | false | null | undefined)[]
export const actions = (list: Actions) => list.filter((a): a is Action => !!a)

interface UiState {
  page: Page
  selection: Selection
  dialog: Dialog | null
  palette: boolean
  toasts: Toast[]
  /** The sidebar is hidden (Ctrl+B); its width, dragged at its edge. */
  sidebarCollapsed: boolean
  sidebarWidth: number
  /** The fleet list shows as one row of icons. */
  fleetFolded: boolean
  /** Repositories whose sessions the sidebar hides. */
  foldedRepos: Id[]
  /** The sidebar lists the archived sessions instead. */
  showArchived: boolean
  /** Phone: the sidebar is open as a sheet. */
  sheet: boolean
  /** The open session's right panel (Ctrl+D), and its width. */
  sessionSide: SessionSide | null
  sideWidth: number
  /** The open session's terminal drawer (Ctrl+J), and its height. */
  sessionTerminal: boolean
  terminalHeight: number
  /** Sessions shown side by side (see shared/panes.ts). */
  sessionPanes: string[]
  /** A message to show in its conversation: found by search. */
  focusEntry: Id | null
  /** A command waiting to be typed into a session's terminal, which opens for it. */
  typed: { session: string; command: string } | null
  /** The open right-click menu: where, its groups of lines, and the row it belongs to. */
  menu: { x: number; y: number; groups: Action[][]; opener: HTMLElement } | null
  /** The newest notification seen in the phone's bell menu; null until the first state arrives. */
  notesSeen: number | null
}

/** What the window remembers between starts; the rest of the UI state starts afresh. */
const KEPT = ['page', 'sidebarCollapsed', 'sidebarWidth', 'fleetFolded', 'foldedRepos', 'sessionSide', 'sideWidth', 'sessionTerminal', 'terminalHeight', 'notesSeen'] as const
type Kept = Pick<UiState, (typeof KEPT)[number]> & { session: string | null }

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('ui') ?? '{}') as Partial<Kept>
  } catch {
    return {}
  }
})()
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

export const SIDEBAR_WIDTH = 272
export const SIDE_WIDTH = 520
export const TERMINAL_HEIGHT = 280

export const ui = createStore<UiState>({
  page: PAGES.includes(saved.page as Page) ? (saved.page as Page) : 'overview',
  // The session open when the window last closed opens again.
  selection: { task: null, session: typeof saved.session === 'string' ? saved.session : null, repo: null, github: null, rule: null },
  dialog: null,
  palette: false,
  toasts: [],
  sidebarCollapsed: saved.sidebarCollapsed === true,
  sidebarWidth: num(saved.sidebarWidth, SIDEBAR_WIDTH),
  fleetFolded: saved.fleetFolded === true,
  foldedRepos: Array.isArray(saved.foldedRepos) ? saved.foldedRepos.filter((x) => typeof x === 'number') : [],
  showArchived: false,
  sheet: false,
  sessionSide: saved.sessionSide === 'changes' || saved.sessionSide === 'tools' || saved.sessionSide === 'instructions' ? saved.sessionSide : null,
  sideWidth: num(saved.sideWidth, SIDE_WIDTH),
  sessionTerminal: saved.sessionTerminal === true,
  terminalHeight: num(saved.terminalHeight, TERMINAL_HEIGHT),
  sessionPanes: [],
  focusEntry: null,
  typed: null,
  menu: null,
  notesSeen: typeof saved.notesSeen === 'number' ? saved.notesSeen : null,
})

let kept = ''
ui.subscribe(() => {
  const u = ui.get()
  const next = JSON.stringify({ ...Object.fromEntries(KEPT.map((k) => [k, u[k]])), session: u.selection.session })
  // Most changes (a toast, a menu) touch nothing kept: no write for those.
  if (next === kept) return
  kept = next
  try {
    localStorage.setItem('ui', next)
  } catch {
    // Storage is a convenience only.
  }
})

export function useUi<T>(select: (s: UiState) => T): T {
  return useSyncExternalStore(ui.subscribe, () => select(ui.get()))
}

/** The pages with a list and a detail panel, and the selection that opens the panel. */
const DETAIL: Partial<Record<Page, keyof Selection>> = { tasks: 'task', sessions: 'session', github: 'github', repos: 'repo' }
const detailOpen = (u: Pick<UiState, 'page' | 'selection'>) => {
  const key = DETAIL[u.page]
  return key != null && u.selection[key] != null
}
/** Closes the current page's detail panel. */
export const closeDetail = () =>
  ui.set((u) => {
    const key = DETAIL[u.page]
    return key ? { selection: { ...u.selection, [key]: null } } : {}
  })

// On a phone, opening a detail is a push: it slides in over the list, and the system back gesture
// (or back button) closes it. The sidebar's sheet works the same way. One history entry stands for
// each of them while open. Browser only; the desktop window keeps both panes side by side.
const phone = REMOTE ? matchMedia('(max-width: 767px)') : null
/** A phone browser: notifications wait behind the title bar's bell instead of popping up. */
export const isPhone = () => !!phone?.matches
if (phone) {
  const apply = ui.set
  /** How many history entries the state stands for: an open detail, and the open sheet over it. */
  const depth = (u: UiState) => Number(detailOpen(u)) + Number(u.sheet)
  /** The change comes from a back gesture: history has already moved. */
  let popping = false
  /** The browser animated that back gesture itself (iOS edge swipe), so we don't animate again. */
  let animated = false
  /** `history.go()` calls of ours whose popstate is still to come. */
  let ownBacks = 0
  // A session open since the last visit is a detail too: back closes it rather than leaving the page.
  if (detailOpen(ui.get()) && !history.state?.detail) history.pushState({ detail: true }, '')
  ui.set = (next) => {
    const before = ui.get()
    const patch = typeof next === 'function' ? next(before) : next
    const after = { ...before, ...patch }
    const step = depth(after) - depth(before)
    // Whether what the page shows changes: another page, or a detail opening or closing.
    const detailStep = Number(detailOpen(after)) - Number(detailOpen(before))
    const moved = after.page !== before.page || detailStep !== 0
    if (!phone.matches || (step === 0 && !moved)) return apply(patch)
    // A choice in the sheet that opens a detail closes the sheet: its entry then stands for the detail.
    for (let i = 0; i < step; i++) history.pushState({ detail: true }, '')
    if (step < 0 && !popping && history.state?.detail) {
      ownBacks++
      history.go(step)
    }
    if (!moved || !document.startViewTransition || animated) return apply(patch)
    // styles.css animates the page by direction.
    // A change of page alone is a tab switch, even when it lands on (or leaves) an open detail.
    document.documentElement.dataset.nav = !patch.selection || detailStep === 0 ? 'tab' : detailStep > 0 ? 'forward' : 'back'
    // The transition applies the change on the next frame. A renderer that isn't drawing (a
    // background tab) may not get one for a while, so the change never waits longer than this.
    let applied = false
    const run = () => {
      if (applied) return
      applied = true
      flushSync(() => apply(patch))
    }
    document.startViewTransition(run)
    setTimeout(run, 150)
  }
  window.addEventListener('popstate', (e) => {
    if (ownBacks) return void ownBacks--
    const sheet = ui.get().sheet
    if (!sheet && !detailOpen(ui.get())) return
    popping = true
    animated = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true
    // The sheet lies over the page: back closes it first.
    if (sheet) ui.set({ sheet: false })
    else closeDetail()
    popping = animated = false
  })
}

// Every way to another page closes the phone's sheet: it was only the way there.
export const go = (page: Page) => ui.set({ page, sheet: false })
export const select = (page: Page, sel: Partial<Selection>) => ui.set((s) => ({ page, sheet: false, selection: { ...s.selection, ...sel } }))
export const openTask = (id: Id) => {
  select('tasks', { task: id })
  send({ type: 'loadTaskEvents', id })
}
// The session is shown alone: any sessions open beside each other give way.
/** `entry`: a message of the session to scroll to and mark. */
export const openSession = (id: string, entry: Id | null = null) => ui.set((s) => ({ page: 'sessions', sheet: false, sessionPanes: [id], selection: { ...s.selection, session: id }, focusEntry: entry }))

// A tapped phone notification opens its session (see public/sw.js): from the address when it
// opened the page, or by a message when the page was already open.
if (REMOTE) {
  const opened = new URLSearchParams(location.search).get('session')
  if (opened) {
    history.replaceState(history.state, '', location.pathname)
    openSession(opened)
  }
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; session?: string }>) => {
    if (e.data?.type === 'openSession' && e.data.session) openSession(e.data.session)
  })
}
/** Opens a session's terminal with `command` typed in. It is not run: the developer presses Enter there. */
export const typeInTerminal = (session: string, command: string) => {
  openSession(session)
  ui.set({ typed: { session, command }, sessionTerminal: true })
}
const applyPanes = (f: typeof showInPane) => (id: string) => {
  const u = ui.get()
  const [sessionPanes, session] = f(u.selection.session, u.sessionPanes, id)
  ui.set({ page: 'sessions', sheet: false, sessionPanes, selection: { ...u.selection, session } })
}
/** Opens the open session's right panel on `side` (Changes when none is named), or closes it when it shows that already. */
export const toggleSide = (side?: SessionSide) => ui.set((u) => ({ sessionSide: u.sessionSide && (!side || u.sessionSide === side) ? null : (side ?? 'changes') }))
export const toggleTerminal = () => ui.set((u) => ({ sessionTerminal: !u.sessionTerminal }))
/** Opens the session `step` places from the open one, in the sidebar's order. */
export function stepThrough(step: 1 | -1) {
  const s = getAppState()
  const id = stepSession(sessionGroups(s.sessions, s.repos, false), ui.get().selection.session, step)
  if (id) openSession(id)
}
/** The repository of the open session, where a new session started from the keyboard goes. */
export const openRepoId = () => {
  const u = ui.get()
  return u.page === 'sessions' ? (getAppState().sessions.find((x) => x.id === u.selection.session)?.repoId ?? null) : null
}
/** Sessions side by side (see shared/panes.ts). */
export const showSession = applyPanes(showInPane)
export const openBeside = applyPanes(openInNewPane)
export const closePane = applyPanes(closeOnePane)

export const openRepo = (id: Id) => select('repos', { repo: id })
export const openRule = (id: Id) => select('rules', { rule: id })
export const openGithub = (repoId: Id, number: number, isPr: boolean) => {
  select('github', { github: [repoId, number, isPr] })
  if (isPr) send({ type: 'loadPrDetail', repoId, number })
}
/** Opens a right-click menu at the pointer. With nothing to offer, the click is left alone. */
export const openMenu = (e: MouseEvent<HTMLElement>, groups: Actions[]) => {
  const shown = groups.map(actions).filter((g) => g.length)
  if (!shown.length) return
  e.preventDefault()
  e.stopPropagation()
  // Opened from the keyboard (Shift+F10) there may be no pointer position: it opens at the row.
  const box = e.currentTarget.getBoundingClientRect()
  const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 24, y: box.bottom - 4 }
  ui.set({ menu: { ...at, groups: shown, opener: e.currentTarget } })
}
export const closeMenu = () => ui.set({ menu: null })
export const openDialog = (dialog: Dialog) => ui.set({ dialog, sheet: false })
export const closeDialog = () => ui.set({ dialog: null })
export const confirmThen = (title: string, body: string, confirm: string, danger: boolean, commands: Command[]) =>
  openDialog({ kind: 'confirm', title, body, confirm, danger, commands })

/** Asks before deleting build output from idle worktrees: it comes back, but only with the next build. */
export const confirmFreeSpace = () =>
  confirmThen(
    'Free disk space?',
    'Deletes build output (target, node_modules, dist, build, out, .next, .turbo) from the worktrees of tasks no agent is working in. Only folders git ignores are deleted: your files, uncommitted work and .env files stay. The next build in such a worktree starts from scratch.',
    'Delete build output',
    false,
    [{ type: 'freeSpace' }],
  )

let toastId = 0
export function toast(level: Level, text: string) {
  const id = ++toastId
  ui.set((s) => ({ toasts: [...s.toasts.slice(-3), { id, level, text }] }))
  setTimeout(() => ui.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 6000)
}
