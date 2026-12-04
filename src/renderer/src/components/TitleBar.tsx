// Custom title bar for the frameless window: brand + sidebar toggle over the sidebar, the
// command palette in the middle, utilities and window controls on the right. The bar is a
// drag region (double-click maximizes natively); interactive children opt out with `no-drag`.

import { Copy, Keyboard, Menu, Minus, Moon, PanelLeftClose, PanelLeftOpen, Search, Square, Sun, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { openDialog, ui, useUi } from '../lib/store'
import { REMOTE } from '../lib/web-api'
import { Kbd } from './ui'

/** The Mac window keeps its own buttons, inset at the bar's left (see index.ts); we draw none. */
const MAC = !REMOTE && navigator.userAgent.includes('Macintosh')

/** The brand mark, same geometry as build/logo.svg: a two-tone pilot arrowhead in the theme's teals. */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="8.6 8.7 14.7 14.7" className="shrink-0" aria-hidden>
      <path d="M22.6 9.4 9.3 15.1 15.4 16.6Z" className="fill-accent" />
      <path d="M22.6 9.4 16.9 22.7 15.4 16.6Z" className="fill-primary" />
    </svg>
  )
}

export function IconButton({ title, onClick, children, className = '', expanded }: { title: string; onClick: () => void; children: ReactNode; className?: string; expanded?: boolean }) {
  return (
    <button title={title} aria-label={title} aria-expanded={expanded} onClick={onClick} className={`no-drag grid size-8 place-items-center rounded-md text-base-content/60 transition-colors hover:bg-base-content/8 hover:text-base-content ${className}`}>
      {children}
    </button>
  )
}

function WindowButton({ title, onClick, danger = false, children }: { title: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button
      title={title}
      aria-label={title}
      onClick={onClick}
      className={`no-drag grid h-10 w-[46px] place-items-center text-base-content/70 transition-colors ${danger ? 'hover:bg-[#e81123] hover:text-white' : 'hover:bg-base-content/8 hover:text-base-content'}`}
    >
      {children}
    </button>
  )
}

/** `children` are extra buttons beside the theme toggle (the phone's bell). `alert`: the phone's menu button carries a dot. */
export function TitleBar({ dark, onToggleTheme, alert, children }: { dark: boolean; onToggleTheme: () => void; alert: boolean; children?: ReactNode }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const width = useUi((u) => u.sidebarWidth)
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    void window.api.window.isMaximized().then(setMaximized)
    return window.api.window.onMaximized(setMaximized)
  }, [])
  const toggleSidebar = () => ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed }))

  return (
    <header className="drag flex h-10 shrink-0 items-center bg-base-300 select-none">
      {MAC && <div className="w-[72px] shrink-0" />}
      {/* A phone has no sidebar beside the page: this button opens it as a sheet. */}
      <IconButton className="relative ml-1.5 md:hidden" title="Menu" onClick={() => ui.set({ sheet: true })}>
        <Menu size={18} />
        {alert && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warning ring-2 ring-base-300" />}
      </IconButton>
      {/* As wide as the sidebar below, so the brand lines up with it; with the sidebar hidden, only the mark and the button. */}
      <div className={`flex h-full shrink-0 items-center transition-[width] duration-200 ease-out max-md:!w-auto max-md:!pr-0 max-md:!pl-1 ${collapsed ? 'gap-1 pr-1 pl-3.5' : 'justify-between pr-2 pl-5'}`} style={collapsed ? undefined : { width: width + 8 }}>
        <div className="flex min-w-0 items-center gap-2">
          <Logo />
          {!collapsed && <span className="truncate text-[13px] font-semibold tracking-tight max-md:hidden">Fleet Pilot</span>}
        </div>
        <IconButton className="max-md:hidden" title={collapsed ? 'Show the sidebar (Ctrl B)' : 'Hide the sidebar (Ctrl B)'} onClick={toggleSidebar}>
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </IconButton>
      </div>

      <div className="flex min-w-0 flex-1 justify-center px-4">
        <button
          onClick={() => ui.set({ palette: true })}
          className="no-drag flex h-7 w-full max-w-[440px] items-center gap-2 rounded-md border border-base-content/8 bg-base-content/4 px-2.5 text-[13px] text-faint transition-colors hover:border-base-content/12 hover:bg-base-content/7 hover:text-muted"
        >
          <Search size={14} />
          <span className="flex-1 truncate text-left">Search tasks, sessions, PRs or run a command…</span>
          <span className="max-md:hidden"><Kbd>Ctrl K</Kbd></span>
        </button>
      </div>

      <div className="flex h-full shrink-0 items-center">
        <div className="flex items-center gap-1 pr-2">
          {children}
          <IconButton title={dark ? 'Light theme (Ctrl Shift L)' : 'Dark theme (Ctrl Shift L)'} onClick={onToggleTheme}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </IconButton>
          <IconButton className="max-md:hidden" title="Keyboard shortcuts (F1)" onClick={() => openDialog({ kind: 'shortcuts' })}>
            <Keyboard size={16} />
          </IconButton>
        </div>
        {/* A browser has its own window controls. */}
        {!REMOTE && !MAC && (
          <>
            <WindowButton title="Minimize" onClick={() => window.api.window.minimize()}>
              <Minus size={16} strokeWidth={1.5} />
            </WindowButton>
            <WindowButton title={maximized ? 'Restore' : 'Maximize'} onClick={() => window.api.window.toggleMaximize()}>
              {maximized ? <Copy size={13} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={13} strokeWidth={1.5} />}
            </WindowButton>
            <WindowButton title="Close" danger onClick={() => window.api.window.close()}>
              <X size={17} strokeWidth={1.5} />
            </WindowButton>
          </>
        )}
      </div>
    </header>
  )
}
