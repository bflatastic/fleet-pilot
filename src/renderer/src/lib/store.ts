// Renderer state: the engine's AppState (pushed from main) plus local UI state (page,
// selection, dialogs, toasts). Both use useSyncExternalStore, so only subscribers re-render.

import { useSyncExternalStore } from 'react'

import type { AppState, Command } from '../../../shared/api'
import type { Id, Level } from '../../../shared/model'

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
window.api.onState((s) => {
  appState = s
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

export type Dialog =
  | { kind: 'newTask'; repoId?: Id | null }
  | { kind: 'newSession'; repoId?: Id | null }
  | { kind: 'confirm'; title: string; body: string; confirm: string; danger: boolean; commands: Command[] }
  | { kind: 'merge'; repoId: Id; number: number; title: string }
  | { kind: 'approve'; repoId: Id; number: number }
  | { kind: 'comment'; repoId: Id; number: number; isPr: boolean }
  | { kind: 'close'; repoId: Id; number: number; isPr: boolean }
  | { kind: 'addRepo'; projectId: Id | null }
  | { kind: 'newProject' }
  | { kind: 'newWorkflow' }
  | { kind: 'newRule'; scope: 'global' | 'repo' | 'workflow'; repoId: Id | null; workflow: string | null }
  | { kind: 'shortcuts' }

interface UiState {
  page: Page
  selection: Selection
  dialog: Dialog | null
  palette: boolean
  toasts: Toast[]
  sidebarCollapsed: boolean
  sessionsView: SessionsView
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
})

ui.subscribe(() => {
  const { page, sidebarCollapsed, sessionsView } = ui.get()
  try {
    localStorage.setItem('ui', JSON.stringify({ page, sidebarCollapsed, sessionsView }))
  } catch {
    // Storage is a convenience only.
  }
})

export function useUi<T>(select: (s: UiState) => T): T {
  return useSyncExternalStore(ui.subscribe, () => select(ui.get()))
}

export const go = (page: Page) => ui.set({ page })
export const select = (page: Page, sel: Partial<Selection>) => ui.set((s) => ({ page, selection: { ...s.selection, ...sel } }))
export const openTask = (id: Id) => {
  select('tasks', { task: id })
  send({ type: 'loadTaskEvents', id })
}
// The detail panel lives in the list view, so opening a session from the timeline switches back.
export const openSession = (id: string) => ui.set((s) => ({ page: 'sessions', sessionsView: 'list', selection: { ...s.selection, session: id } }))
export const openRepo = (id: Id) => select('repos', { repo: id })
export const openRule = (id: Id) => select('rules', { rule: id })
export const openGithub = (repoId: Id, number: number, isPr: boolean) => {
  select('github', { github: [repoId, number, isPr] })
  if (isPr) send({ type: 'loadPrDetail', repoId, number })
}
export const openDialog = (dialog: Dialog) => ui.set({ dialog })
export const closeDialog = () => ui.set({ dialog: null })
export const confirmThen = (title: string, body: string, confirm: string, danger: boolean, commands: Command[]) =>
  openDialog({ kind: 'confirm', title, body, confirm, danger, commands })

let toastId = 0
export function toast(level: Level, text: string) {
  const id = ++toastId
  ui.set((s) => ({ toasts: [...s.toasts.slice(-3), { id, level, text }] }))
  setTimeout(() => ui.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 6000)
}
