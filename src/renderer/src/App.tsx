import {
  Keyboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Search,
  Sun,
} from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import type { AppState } from '../../shared/api'
import { isLive } from '../../shared/model'
import { CommandPalette } from './components/CommandPalette'
import { Dialogs } from './components/Dialogs'
import { Toasts } from './components/Toasts'
import { Dot, Kbd, Spinner } from './components/ui'
import { PAGE_META } from './lib/pages'
import { go, openDialog, PAGES, send, toast, ui, useAppState, useUi, type Page } from './lib/store'
import { ActivityPage } from './pages/Activity'
import { GithubPage } from './pages/Github'
import { InboxPage } from './pages/Inbox'
import { OverviewPage } from './pages/Overview'
import { ReposPage } from './pages/Repos'
import { ResourcesPage } from './pages/Resources'
import { RulesPage } from './pages/Rules'
import { SessionsPage } from './pages/Sessions'
import { SettingsPage } from './pages/Settings'
import { TasksPage } from './pages/Tasks'
import { TimelinePage } from './pages/Timeline'

const GROUPS: [string, Page[]][] = [
  ['Workspace', ['overview', 'timeline', 'inbox']],
  ['Work', ['tasks', 'sessions', 'github']],
  ['Configure', ['repos', 'rules', 'resources', 'activity']],
]

function applyTheme(theme: AppState['settings']['theme']) {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'craft-dark' : 'craft-light'
}

const isDark = () => document.documentElement.dataset.theme !== 'craft-light'

function toggleTheme(s: AppState) {
  send({ type: 'updateSettings', settings: { ...s.settings, theme: isDark() ? 'light' : 'dark' } })
}

/** Global keyboard shortcuts. */
function useShortcuts(s: AppState | null) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        ui.set((u) => ({ palette: !u.palette }))
        return
      }
      if (ui.get().dialog || ui.get().palette) return
      if (e.key === 'F1') return openDialog({ kind: 'shortcuts' })
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 'n') {
        e.preventDefault()
        return openDialog({ kind: e.shiftKey ? 'newSession' : 'newTask' })
      }
      if (k === 'b') return ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed }))
      if (k === ',') return go('settings')
      if (k === 'l' && e.shiftKey && s) {
        e.preventDefault()
        return toggleTheme(s)
      }
      const digit = '1234567890'.indexOf(e.key)
      if (digit >= 0) {
        e.preventDefault()
        go(PAGES[digit])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [s])
}

/** Warnings, errors and successes from the engine become toasts. */
function useActivityToasts(s: AppState | null) {
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (!s) return
    const newest = s.activity[0]?.id ?? 0
    if (seen.current != null) {
      for (const a of s.activity.filter((x) => x.id > seen.current!).reverse()) {
        if (a.level !== 'info') toast(a.level, a.message)
      }
    }
    seen.current = Math.max(seen.current ?? 0, newest)
  }, [s])
}

function NavItem({ page, collapsed, badge, badgeTone = 'badge-primary' }: { page: Page; collapsed: boolean; badge?: number; badgeTone?: string }) {
  const active = useUi((u) => u.page === page)
  const { label, icon: Icon } = PAGE_META[page]
  const shortcut = PAGES.indexOf(page)
  return (
    <li>
      <button
        className={`relative gap-3 ${active ? '!bg-base-content/8 font-medium text-base-content' : 'text-base-content/75'} ${collapsed ? 'justify-center px-0' : ''}`}
        onClick={() => go(page)}
        title={collapsed ? `${label}${shortcut >= 0 && shortcut < 10 ? `  (Ctrl ${(shortcut + 1) % 10})` : ''}` : undefined}
      >
        <Icon size={17} className={active ? 'text-primary' : 'opacity-70'} />
        {!collapsed && <span className="flex-1 text-left">{label}</span>}
        {!!badge && (collapsed ? <span className="absolute top-1 right-2 size-2 rounded-full bg-warning" /> : <span className={`badge badge-xs ${badgeTone}`}>{badge}</span>)}
      </button>
    </li>
  )
}

function Sidebar({ s }: { s: AppState }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const live = s.sessions.filter((x) => isLive(x.status)).length
  const pending = s.questions.filter((q) => q.status === 'pending').length
  const drafts = s.tasks.filter((t) => t.status === 'draft').length
  const paused = s.settings.schedulerPaused
  const badges: Partial<Record<Page, [number, string]>> = { inbox: [pending, 'badge-warning'], tasks: [drafts, 'badge-info'], sessions: [live, 'badge-primary'] }
  return (
    <aside className={`flex shrink-0 flex-col border-r hairline bg-base-300 transition-[width] duration-200 ${collapsed ? 'w-16' : 'w-60'}`}>
      <div className="drag flex h-10 shrink-0 items-center gap-2.5 px-4">
        <Logo />
        {!collapsed && <span className="text-[15px] font-semibold tracking-tight">Craft Pilot</span>}
      </div>
      <div className="px-3 pt-2 pb-1">
        <button
          className={`btn btn-sm w-full justify-start border-base-content/10 bg-base-100 font-normal text-base-content/50 hover:text-base-content/80 ${collapsed ? 'btn-square justify-center' : ''}`}
          onClick={() => ui.set({ palette: true })}
          title="Search or run a command (Ctrl K)"
        >
          <Search size={14} />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Search or run…</span>
              <Kbd>Ctrl K</Kbd>
            </>
          )}
        </button>
      </div>
      <nav className="scroll-thin flex-1 overflow-y-auto">
        {GROUPS.map(([label, pages]) => (
          <ul key={label} className="menu menu-sm w-full gap-0.5 px-2 py-1.5">
            {!collapsed ? <li className="menu-title px-2 pt-2 text-[11px] uppercase tracking-wider">{label}</li> : <li className="my-1 h-px bg-base-content/5" />}
            {pages.map((p) => (
              <NavItem key={p} page={p} collapsed={collapsed} badge={badges[p]?.[0]} badgeTone={badges[p]?.[1]} />
            ))}
          </ul>
        ))}
      </nav>
      <div className="space-y-2 border-t hairline p-3">
        {!collapsed && (
          <div className="flex items-center gap-2.5 rounded-field bg-base-100 px-3 py-2">
            <Dot tone={paused ? 'warning' : live ? 'primary' : 'success'} pulse={live > 0 && !paused} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="text-xs font-semibold">{paused ? 'Queue paused' : 'Queue running'}</div>
              <div className="faint text-[11px]">
                {live} of {s.settings.maxConcurrent} agents busy
              </div>
            </div>
            <button
              className="btn btn-ghost btn-xs btn-square"
              title={paused ? 'Resume the queue' : 'Pause the queue (running sessions continue)'}
              onClick={() => send({ type: 'setSchedulerPaused', paused: !paused })}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
            </button>
          </div>
        )}
        <ul className="menu menu-sm w-full p-0">
          <NavItem page="settings" collapsed={collapsed} />
        </ul>
        <div className={`flex gap-1 ${collapsed ? 'flex-col items-center' : ''}`}>
          <button className="btn btn-ghost btn-xs btn-square" title="Toggle sidebar (Ctrl B)" onClick={() => ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed }))}>
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <button className="btn btn-ghost btn-xs btn-square" title="Toggle theme (Ctrl Shift L)" onClick={() => toggleTheme(s)}>
            {isDark() ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button className="btn btn-ghost btn-xs btn-square" title="Keyboard shortcuts (F1)" onClick={() => openDialog({ kind: 'shortcuts' })}>
            <Keyboard size={15} />
          </button>
        </div>
      </div>
    </aside>
  )
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="shrink-0">
      <rect width="24" height="24" rx="6" className="fill-primary" />
      <path d="M12 4.5 13.4 10.6 19.5 12 13.4 13.4 12 19.5 10.6 13.4 4.5 12 10.6 10.6Z" className="fill-primary-content" />
    </svg>
  )
}

const PAGE_COMPONENT: Record<Page, (p: { s: AppState }) => ReactNode> = {
  overview: OverviewPage,
  timeline: TimelinePage,
  inbox: InboxPage,
  tasks: TasksPage,
  sessions: SessionsPage,
  github: GithubPage,
  repos: ReposPage,
  rules: RulesPage,
  resources: ResourcesPage,
  activity: ActivityPage,
  settings: SettingsPage,
}

export function App() {
  const s = useAppState()
  const page = useUi((u) => u.page)
  useShortcuts(s)
  useActivityToasts(s)
  useEffect(() => {
    if (s) applyTheme(s.settings.theme)
  }, [s?.settings.theme])

  if (!s) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner label="Starting Craft Pilot…" />
      </div>
    )
  }
  const Current = PAGE_COMPONENT[page]
  return (
    <div className="flex h-full">
      <Sidebar s={s} />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Drag region under the native window controls (title bar overlay). */}
        <div className="drag h-10 shrink-0" />
        <main key={page} className="flex min-h-0 flex-1 flex-col px-8 pb-6 animate-in">
          <Current s={s} />
        </main>
      </div>
      <CommandPalette s={s} />
      <Dialogs s={s} />
      <Toasts />
    </div>
  )
}
