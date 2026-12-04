// Renderer state: the engine's AppState (pushed from main) plus local UI state (page,
// selection, dialogs, toasts). Both use useSyncExternalStore, so only subscribers re-render.

import { useSyncExternalStore, type ComponentType, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'

import type { AppState, Command } from '../../../shared/api'
import type { Id, Level, Segment } from '../../../shared/model'
import { closeOnePane, openInNewPane, showInPane } from '../../../shared/panes'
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

/** Sidebar order; Ctrl+1…9 follow it. */
export const PAGES = ['overview', 'inbox', 'activity', 'github', 'tasks', 'sessions', 'repos', 'rules', 'settings'] as const
export type Page = (typeof PAGES)[number]
export type SessionsView = 'list' | 'timeline'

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
  sidebarCollapsed: boolean
  sessionsView: SessionsView
  /** The open session takes the session list's room too. */
  sessionsFull: boolean
  /** Sessions shown side by side on the Sessions page (see shared/panes.ts). */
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

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('ui') ?? '{}') as Partial<UiState>
  } catch {
    return {}
  }
})()

export const ui = createStore<UiState>({
  page: PAGES.includes(saved.page as Page) ? (saved.page as Page) : 'overview',
  selection: { task: null, session: null, repo: null, github: null, rule: null },
  dialog: null,
  palette: false,
  toasts: [],
  sidebarCollapsed: saved.sidebarCollapsed ?? false,
  sessionsView: saved.sessionsView === 'timeline' ? 'timeline' : 'list',
  sessionsFull: saved.sessionsFull === true,
  sessionPanes: [],
  focusEntry: null,
  typed: null,
  menu: null,
  notesSeen: typeof saved.notesSeen === 'number' ? saved.notesSeen : null,
})

ui.subscribe(() => {
  const { page, sidebarCollapsed, sessionsView, sessionsFull, notesSeen } = ui.get()
  try {
    localStorage.setItem('ui', JSON.stringify({ page, sidebarCollapsed, sessionsView, sessionsFull, notesSeen }))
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
// (or back button) closes it. One history entry stands for the open detail. Browser only; the
// desktop window keeps both panes side by side.
const phone = REMOTE ? matchMedia('(max-width: 767px)') : null
/** A phone browser: notifications wait behind the title bar's bell instead of popping up. */
export const isPhone = () => !!phone?.matches
if (phone) {
  const apply = ui.set
  /** The change comes from a back gesture: history has already moved. */
  let popping = false
  /** The browser animated that back gesture itself (iOS edge swipe), so we don't animate again. */
  let animated = false
  /** `history.back()` calls of ours whose popstate is still to come. */
  let ownBacks = 0
  ui.set = (next) => {
    const before = ui.get()
    const patch = typeof next === 'function' ? next(before) : next
    const after = { ...before, ...patch }
    const step = Number(detailOpen(after)) - Number(detailOpen(before))
    if (!phone.matches || (step === 0 && after.page === before.page)) return apply(patch)
    if (step > 0) history.pushState({ detail: true }, '')
    else if (step < 0 && !popping && history.state?.detail) {
      ownBacks++
      history.back()
    }
    if (!document.startViewTransition || animated) return apply(patch)
    // styles.css animates the page by direction.
    // A change of page alone is a tab switch, even when it lands on (or leaves) an open detail.
    document.documentElement.dataset.nav = !patch.selection || step === 0 ? 'tab' : step > 0 ? 'forward' : 'back'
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
    if (!detailOpen(ui.get())) return
    popping = true
    animated = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true
    closeDetail()
    popping = animated = false
  })
}

export const go = (page: Page) => ui.set({ page })
export const select = (page: Page, sel: Partial<Selection>) => ui.set((s) => ({ page, selection: { ...s.selection, ...sel } }))
export const openTask = (id: Id) => {
  select('tasks', { task: id })
  send({ type: 'loadTaskEvents', id })
}
// The detail panel lives in the list view, so opening a session from the timeline switches back.
// It is shown alone: any sessions open beside each other give way.
/** `entry`: a message of the session to scroll to and mark. */
export const openSession = (id: string, entry: Id | null = null) => ui.set((s) => ({ page: 'sessions', sessionsView: 'list', sessionPanes: [id], selection: { ...s.selection, session: id }, focusEntry: entry }))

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
  ui.set({ typed: { session, command } })
}
const applyPanes = (f: typeof showInPane) => (id: string) => {
  const u = ui.get()
  const [sessionPanes, session] = f(u.selection.session, u.sessionPanes, id)
  ui.set({ sessionPanes, selection: { ...u.selection, session } })
}
/** Sessions side by side on the Sessions page (see shared/panes.ts). */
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
export const openDialog = (dialog: Dialog) => ui.set({ dialog })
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
