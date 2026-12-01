import { Ellipsis, Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { AppState } from '../../shared/api'
import { activeAccount, interrupts, isLive } from '../../shared/model'
import { CommandPalette } from './components/CommandPalette'
import { ContextMenu } from './components/ContextMenu'
import { Dialogs } from './components/Dialogs'
import { NotificationBell } from './components/Notifications'
import { Toasts } from './components/Toasts'
import { UsageMeter } from './components/Usage'
import { TitleBar } from './components/TitleBar'
import { Dot, Spinner, toneText } from './components/ui'
import { PAGE_META } from './lib/pages'
import { go, isPhone, openDialog, PAGES, send, toast, ui, useAppState, useUi, type Page } from './lib/store'
import { REMOTE, useOnline } from './lib/web-api'
import { ActivityPage } from './pages/Activity'
import { GithubPage } from './pages/Github'
import { decisionCount, InboxPage } from './pages/Inbox'
import { OverviewPage } from './pages/Overview'
import { ReposPage } from './pages/Repos'
import { RulesPage } from './pages/Rules'
import { SessionsPage } from './pages/Sessions'
import { SettingsPage } from './pages/Settings'
import { TasksPage } from './pages/Tasks'

// Same order as PAGES, so Ctrl+1…9 follow the sidebar top to bottom.
const GROUPS: [string, Page[]][] = [
  ['Workspace', ['overview', 'inbox', 'activity']],
  ['Work', ['github', 'tasks', 'sessions']],
  ['Setup', ['repos', 'rules']],
]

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
      if (k === 'l' && e.shiftKey) {
        e.preventDefault()
        return toggleTheme()
      }
      const page = /^[1-9]$/.test(e.key) ? PAGES[Number(e.key) - 1] : undefined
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
      title={collapsed ? `${label}  (Ctrl ${shortcut + 1})` : undefined}
      aria-current={active ? 'page' : undefined}
      className={`group relative flex h-7 w-full items-center gap-2.5 rounded-md text-[13px] font-medium transition-colors ${collapsed ? 'justify-center' : 'px-2'} ${
        active ? 'bg-base-content/7 text-base-content shadow-[inset_0_1px_0_var(--edge)]' : 'text-muted hover:bg-base-content/4 hover:text-base-content'
      }`}
    >
      <Icon size={16} className={active ? 'text-primary' : 'text-faint transition-colors group-hover:text-muted'} />
      {!collapsed && <span className="flex-1 truncate text-left">{label}</span>}
      {!!badge &&
        (collapsed ? (
          <span className={`absolute top-1 right-2.5 size-1.5 rounded-full ${tone === 'warning' ? 'bg-warning' : tone === 'info' ? 'bg-info' : 'bg-primary'}`} />
        ) : (
          <span className={`grid h-[18px] min-w-[18px] place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${BADGE_TONE[tone]}`}>{badge}</span>
        ))}
    </button>
  )
}

type Badges = Partial<Record<Page, [number, keyof typeof BADGE_TONE]>>
const liveCount = (s: AppState) => s.sessions.filter((x) => isLive(x.status)).length
const navBadges = (s: AppState, live: number): Badges => ({ inbox: [decisionCount(s), 'warning'], sessions: [live, 'primary'] })

function Sidebar({ s }: { s: AppState }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const live = liveCount(s)
  const paused = s.settings.schedulerPaused
  const badges = navBadges(s, live)
  return (
    <aside className={`hidden shrink-0 flex-col bg-base-300 transition-[width] duration-200 md:flex ${collapsed ? 'w-[60px] px-2.5' : 'w-60 px-3'}`}>
      <nav className="scroll-thin -mx-1 flex-1 overflow-y-auto px-1 pt-1">
        {GROUPS.map(([label, pages], i) => (
          <div key={label} className={i ? 'mt-5' : ''}>
            {collapsed ? (
              i > 0 && <div className="mx-2 mb-5 h-px bg-base-content/8" />
            ) : (
              <div className="section-label flex h-7 items-center px-2">{label}</div>
            )}
            <div className="space-y-px">
              {pages.map((p) => (
                <NavItem key={p} page={p} collapsed={collapsed} badge={badges[p]?.[0]} tone={badges[p]?.[1]} />
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="relative space-y-2 py-3">
        {/* Toasts dock over the sidebar's empty part, where they cover no content and no message box. */}
        <Toasts className="absolute bottom-full left-0 w-[216px]" />
        <UsageMeter account={activeAccount(s)} named={s.accounts.length > 1} collapsed={collapsed} onClick={() => go('settings')} />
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
              <div className="faint text-[11px] leading-4">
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

// The pages you reach for on a phone; the rest sit behind More.
const TABS: Page[] = ['inbox', 'sessions', 'tasks', 'github']
const MORE = PAGES.filter((p) => !TABS.includes(p))
const TAB = 'relative flex h-full flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium'

/** Phone navigation: a tab bar in place of the sidebar. */
function TabBar({ s }: { s: AppState }) {
  const page = useUi((u) => u.page)
  const [more, setMore] = useState(false)
  const badges = navBadges(s, liveCount(s))
  return (
    <nav className="relative flex h-14 shrink-0 border-t border-base-content/8 bg-base-300 pb-[env(safe-area-inset-bottom)] box-content md:hidden">
      {TABS.map((p) => {
        const { label, icon: Icon } = PAGE_META[p]
        const active = page === p
        return (
          <button key={p} onClick={() => go(p)} aria-current={active ? 'page' : undefined} className={`${TAB} ${active ? 'text-base-content' : 'text-faint'}`}>
            <Icon size={20} className={active ? 'text-primary' : ''} />
            <span className="max-w-full truncate px-1">{label}</span>
            {!!badges[p]?.[0] && (
              <span className={`absolute top-1.5 left-1/2 ml-2 grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] font-semibold tabular-nums ${toneText(badges[p]![1])} bg-base-300 ring-1 ring-current`}>{badges[p]![0]}</span>
            )}
          </button>
        )
      })}
      <button onClick={() => setMore((v) => !v)} aria-expanded={more} className={`${TAB} ${more || MORE.includes(page) ? 'text-base-content' : 'text-faint'}`}>
        <Ellipsis size={20} className={MORE.includes(page) ? 'text-primary' : ''} />
        More
      </button>
      {more && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMore(false)} />
          {/* Any choice closes the menu. */}
          <div className="surface absolute right-2 bottom-full z-50 mb-2 w-56 space-y-px p-1.5 shadow-2xl animate-in" onClick={() => setMore(false)}>
            {MORE.map((p) => (
              <NavItem key={p} page={p} collapsed={false} />
            ))}
          </div>
        </>
      )}
    </nav>
  )
}

const PAGE_COMPONENT: Record<Page, (p: { s: AppState }) => ReactNode> = {
  overview: OverviewPage,
  inbox: InboxPage,
  activity: ActivityPage,
  github: GithubPage,
  tasks: TasksPage,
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
      <TitleBar dark={isDark()} onToggleTheme={toggleTheme}>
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
            <div key={page} className="page-root flex min-h-0 flex-1 flex-col px-4 pb-6 animate-in md:px-6">
              <Current s={s} />
            </div>
          </main>
        </div>
      </div>
      <TabBar s={s} />
      <CommandPalette s={s} />
      <Dialogs s={s} />
      <ContextMenu />
      <Toasts className="fixed top-11 right-3 left-3 md:hidden" />
    </div>
  )
}
