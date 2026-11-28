import { Pause, Play } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import type { AppState } from '../../shared/api'
import { isLive } from '../../shared/model'
import { CommandPalette } from './components/CommandPalette'
import { Dialogs } from './components/Dialogs'
import { Toasts } from './components/Toasts'
import { TitleBar } from './components/TitleBar'
import { Dot, Spinner } from './components/ui'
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

const BADGE_TONE = {
  primary: 'bg-primary/15 text-primary',
  warning: 'bg-warning/15 text-warning',
  info: 'bg-info/15 text-info',
} as const

function NavItem({ page, collapsed, badge, tone = 'primary' }: { page: Page; collapsed: boolean; badge?: number; tone?: keyof typeof BADGE_TONE }) {
  const active = useUi((u) => u.page === page)
  const { label, icon: Icon } = PAGE_META[page]
  const shortcut = PAGES.indexOf(page)
  return (
    <button
      onClick={() => go(page)}
      title={collapsed ? `${label}${shortcut >= 0 && shortcut < 10 ? `  (Ctrl ${(shortcut + 1) % 10})` : ''}` : undefined}
      aria-current={active ? 'page' : undefined}
      className={`relative flex h-8 w-full items-center gap-3 rounded-lg text-[13px] transition-colors ${collapsed ? 'justify-center' : 'px-3'} ${
        active ? 'bg-base-content/8 font-medium text-base-content' : 'text-base-content/70 hover:bg-base-content/5 hover:text-base-content'
      }`}
    >
      <Icon size={16} className={active ? 'text-primary' : ''} />
      {!collapsed && <span className="flex-1 truncate text-left">{label}</span>}
      {!!badge &&
        (collapsed ? (
          <span className={`absolute top-1.5 right-2.5 size-1.5 rounded-full ${tone === 'warning' ? 'bg-warning' : tone === 'info' ? 'bg-info' : 'bg-primary'}`} />
        ) : (
          <span className={`grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${BADGE_TONE[tone]}`}>{badge}</span>
        ))}
    </button>
  )
}

function Sidebar({ s }: { s: AppState }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const live = s.sessions.filter((x) => isLive(x.status)).length
  const pending = s.questions.filter((q) => q.status === 'pending').length
  const drafts = s.tasks.filter((t) => t.status === 'draft').length
  const paused = s.settings.schedulerPaused
  const badges: Partial<Record<Page, [number, keyof typeof BADGE_TONE]>> = { inbox: [pending, 'warning'], tasks: [drafts, 'info'], sessions: [live, 'primary'] }
  return (
    <aside className={`flex shrink-0 flex-col bg-base-300 transition-[width] duration-200 ${collapsed ? 'w-[60px] px-2.5' : 'w-60 px-3'}`}>
      <nav className="scroll-thin -mx-1 flex-1 overflow-y-auto px-1 pt-1">
        {GROUPS.map(([label, pages], i) => (
          <div key={label} className={i ? 'mt-4' : ''}>
            {collapsed ? (
              i > 0 && <div className="mx-2 mb-4 h-px bg-base-content/8" />
            ) : (
              <div className="flex h-8 items-center px-3 text-[11px] font-semibold tracking-wider text-base-content/40 uppercase">{label}</div>
            )}
            <div className="space-y-0.5">
              {pages.map((p) => (
                <NavItem key={p} page={p} collapsed={collapsed} badge={badges[p]?.[0]} tone={badges[p]?.[1]} />
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="space-y-2 py-3">
        {collapsed ? (
          <button
            className="grid h-8 w-full place-items-center rounded-lg hover:bg-base-content/5"
            title={paused ? 'Queue paused: resume' : `Queue running: ${live} of ${s.settings.maxConcurrent} agents busy. Click to pause.`}
            onClick={() => send({ type: 'setSchedulerPaused', paused: !paused })}
          >
            <Dot tone={paused ? 'warning' : live ? 'primary' : 'success'} pulse={live > 0 && !paused} />
          </button>
        ) : (
          <div className="flex items-center gap-3 rounded-lg border border-base-content/8 bg-base-content/3 py-2 pr-2 pl-3">
            <Dot tone={paused ? 'warning' : live ? 'primary' : 'success'} pulse={live > 0 && !paused} />
            <div className="min-w-0 flex-1">
              <div className="text-xs leading-4 font-medium">{paused ? 'Queue paused' : 'Queue running'}</div>
              <div className="text-[11px] leading-4 text-base-content/45">
                {live} of {s.settings.maxConcurrent} agents busy
              </div>
            </div>
            <button
              className="grid size-7 place-items-center rounded-md text-base-content/60 hover:bg-base-content/8 hover:text-base-content"
              title={paused ? 'Resume the queue' : 'Pause the queue (running sessions continue)'}
              onClick={() => send({ type: 'setSchedulerPaused', paused: !paused })}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
            </button>
          </div>
        )}
        <NavItem page="settings" collapsed={collapsed} />
      </div>
    </aside>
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
    <div className="flex h-full flex-col">
      <TitleBar dark={isDark()} onToggleTheme={() => toggleTheme(s)} />
      <div className="flex min-h-0 flex-1">
        <Sidebar s={s} />
        {/* Content sits in an inset panel on the window chrome. */}
        <div className="min-w-0 flex-1 pr-2 pb-2">
          <main className="flex h-full flex-col overflow-hidden rounded-xl border border-base-content/8 bg-base-200">
            <div key={page} className="flex min-h-0 flex-1 flex-col px-8 pt-6 pb-6 animate-in">
              <Current s={s} />
            </div>
          </main>
        </div>
      </div>
      <CommandPalette s={s} />
      <Dialogs s={s} />
      <Toasts />
    </div>
  )
}
