import { useEffect, useRef, type ReactNode } from 'react'

import type { AppState } from '../../shared/api'
import { interrupts } from '../../shared/model'
import { CommandPalette } from './components/CommandPalette'
import { ContextMenu } from './components/ContextMenu'
import { Dialogs } from './components/Dialogs'
import { NotificationBell } from './components/Notifications'
import { needsYou, Sidebar, SidebarSheet } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { TitleBar } from './components/TitleBar'
import { Spinner } from './components/ui'
import { FLEET, go, isPhone, openDialog, openRepoId, send, stepThrough, toast, toggleSide, toggleTerminal, ui, useAppState, useUi, type Page } from './lib/store'
import { REMOTE, useOnline } from './lib/web-api'
import { ActivityPage } from './pages/Activity'
import { GithubPage } from './pages/Github'
import { InboxPage } from './pages/Inbox'
import { OverviewPage } from './pages/Overview'
import { ReposPage } from './pages/Repos'
import { RulesPage } from './pages/Rules'
import { SessionsPage } from './pages/Sessions'
import { SettingsPage } from './pages/Settings'
import { TasksPage } from './pages/Tasks'
import { TimelinePage } from './pages/Timeline'

function applyTheme(theme: AppState['settings']['theme']) {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'fleet-dark' : 'fleet-light'
}

const isDark = () => document.documentElement.dataset.theme !== 'fleet-light'

const toggleTheme = () => send({ type: 'updateSettings', settings: { theme: isDark() ? 'light' : 'dark' } })

/** Global keyboard shortcuts. */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      // In a terminal the keys are the shell's (Ctrl D ends input, Ctrl B is tmux's); it lets only
      // the palette and its own drawer through (components/Terminal.tsx).
      if (e.target instanceof Element && e.target.closest('.xterm') && !(mod && (k === 'k' || k === 'j'))) return
      if (mod && k === 'k') {
        e.preventDefault()
        ui.set((u) => ({ palette: !u.palette }))
        return
      }
      if (ui.get().dialog || ui.get().palette) return
      if (e.key === 'F1') return openDialog({ kind: 'shortcuts' })
      if (e.key === 'Escape' && ui.get().sheet) return ui.set({ sheet: false })
      if (!mod) return
      if (k === 'n') {
        e.preventDefault()
        return openDialog(e.shiftKey ? { kind: 'newSession', repoId: openRepoId() } : { kind: 'newTask' })
      }
      if (e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        e.preventDefault()
        return stepThrough(e.code === 'BracketRight' ? 1 : -1)
      }
      // The browser's own (bookmark, downloads) give way to the session's panels.
      if (k === 'd' && !e.shiftKey) {
        e.preventDefault()
        return toggleSide()
      }
      if (k === 'j') {
        e.preventDefault()
        return toggleTerminal()
      }
      if (k === 'b') return ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed }))
      if (k === ',') return go('settings')
      if (k === 'l' && e.shiftKey) {
        e.preventDefault()
        return toggleTheme()
      }
      const page = /^[1-9]$/.test(e.key) ? FLEET[Number(e.key) - 1] : undefined
      if (page) {
        e.preventDefault()
        go(page)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** Activity that needs you (see `interrupts`) becomes a toast; on a phone it waits in the bell menu. */
function useActivityToasts(s: AppState | null) {
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (!s) return
    const newest = s.activity[0]?.id ?? 0
    if (seen.current != null) {
      if (!isPhone()) {
        for (const a of s.activity.filter((x) => x.id > seen.current!).reverse()) {
          if (interrupts(a)) toast(a.level, a.message)
        }
      }
    } else if (ui.get().notesSeen == null) ui.set({ notesSeen: newest })
    seen.current = Math.max(seen.current ?? 0, newest)
  }, [s])
}

const PAGE_COMPONENT: Record<Page, (p: { s: AppState }) => ReactNode> = {
  overview: OverviewPage,
  inbox: InboxPage,
  activity: ActivityPage,
  github: GithubPage,
  tasks: TasksPage,
  timeline: TimelinePage,
  sessions: SessionsPage,
  repos: ReposPage,
  rules: RulesPage,
  settings: SettingsPage,
}

export function App() {
  const s = useAppState()
  const page = useUi((u) => u.page)
  const online = useOnline()
  useShortcuts()
  useActivityToasts(s)
  useEffect(() => {
    if (s) applyTheme(s.settings.theme)
  }, [s?.settings.theme])

  if (!s) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner label="Starting Fleet Pilot…" />
      </div>
    )
  }
  const Current = PAGE_COMPONENT[page]
  return (
    <div className="flex h-full flex-col">
      <TitleBar dark={isDark()} onToggleTheme={toggleTheme} alert={needsYou(s)}>
        {REMOTE && <NotificationBell s={s} />}
      </TitleBar>
      {!online && (
        <div role="status" className="shrink-0 bg-warning/15 py-1 text-center text-xs font-medium text-warning">
          Reconnecting to your computer…
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <Sidebar s={s} />
        {/* Content sits in an inset panel on the window chrome; on a phone it fills the width. */}
        <div className="min-w-0 flex-1 md:pr-2 md:pb-2">
          <main className="panel flex h-full flex-col overflow-hidden border-base-content/8 max-md:border-t md:rounded-xl md:border">
            {/* A phone has no bar below the page any more: the page keeps clear of the home indicator itself. */}
            <div key={page} className="page-root flex min-h-0 flex-1 flex-col px-4 pb-6 animate-in max-md:pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:px-6">
              <Current s={s} />
            </div>
          </main>
        </div>
      </div>
      <SidebarSheet s={s} />
      <CommandPalette s={s} />
      <Dialogs s={s} />
      <ContextMenu />
      <Toasts className="fixed top-11 right-3 left-3 md:hidden" />
    </div>
  )
}
