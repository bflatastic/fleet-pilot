// Custom title bar for the frameless window: brand + sidebar toggle over the sidebar, the
// command palette in the middle, utilities and window controls on the right. The bar is a
// drag region (double-click maximizes natively); interactive children opt out with `no-drag`.

import { Copy, Keyboard, Minus, Moon, PanelLeftClose, PanelLeftOpen, Search, Square, Sun, X } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'

import { openDialog, ui, useUi } from '../lib/store'
import { Kbd } from './ui'

/** The brand mark, same geometry as build/logo.svg: a two-tone pilot arrowhead on a teal tile. */
export function Logo({ size = 20 }: { size?: number }) {
  const tile = useId()
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className="shrink-0" aria-hidden>
      <defs>
        <linearGradient id={tile} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3dd6c6" />
          <stop offset="1" stopColor="#0a7d72" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${tile})`} />
      <path d="M22.6 9.4 9.3 15.1 15.4 16.6Z" fill="#fff" />
      <path d="M22.6 9.4 16.9 22.7 15.4 16.6Z" fill="#fff" fillOpacity="0.72" />
    </svg>
  )
}

function IconButton({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button title={title} aria-label={title} onClick={onClick} className="no-drag grid size-8 place-items-center rounded-md text-base-content/60 transition-colors hover:bg-base-content/8 hover:text-base-content">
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

export function TitleBar({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const collapsed = useUi((u) => u.sidebarCollapsed)
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    void window.api.window.isMaximized().then(setMaximized)
    return window.api.window.onMaximized(setMaximized)
  }, [])
  const toggleSidebar = () => ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed }))

  return (
    <header className="drag flex h-10 shrink-0 items-center bg-base-300 select-none">
      {/* Same width as the sidebar below, so the brand lines up with the navigation. */}
      <div className={`flex h-full shrink-0 items-center transition-[width] duration-200 ${collapsed ? 'w-[60px] justify-center' : 'w-60 justify-between pr-2 pl-4'}`}>
        {!collapsed && (
          <div className="flex items-center gap-2">
            <Logo />
            <span className="text-[13px] font-semibold tracking-tight">Craft Pilot</span>
          </div>
        )}
        <IconButton title={collapsed ? 'Expand sidebar (Ctrl B)' : 'Collapse sidebar (Ctrl B)'} onClick={toggleSidebar}>
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </IconButton>
      </div>

      <div className="flex min-w-0 flex-1 justify-center px-4">
        <button
          onClick={() => ui.set({ palette: true })}
          className="no-drag flex h-7 w-full max-w-[440px] items-center gap-2 rounded-md border border-base-content/8 bg-base-content/4 px-2.5 text-[13px] text-base-content/50 transition-colors hover:border-base-content/12 hover:bg-base-content/7 hover:text-base-content/70"
        >
          <Search size={14} />
          <span className="flex-1 truncate text-left">Search tasks, sessions, PRs or run a command…</span>
          <Kbd>Ctrl K</Kbd>
        </button>
      </div>

      <div className="flex h-full shrink-0 items-center">
        <div className="flex items-center gap-1 pr-2">
          <IconButton title={dark ? 'Light theme (Ctrl Shift L)' : 'Dark theme (Ctrl Shift L)'} onClick={onToggleTheme}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </IconButton>
          <IconButton title="Keyboard shortcuts (F1)" onClick={() => openDialog({ kind: 'shortcuts' })}>
            <Keyboard size={16} />
          </IconButton>
        </div>
        <WindowButton title="Minimize" onClick={() => window.api.window.minimize()}>
          <Minus size={16} strokeWidth={1.5} />
        </WindowButton>
        <WindowButton title={maximized ? 'Restore' : 'Maximize'} onClick={() => window.api.window.toggleMaximize()}>
          {maximized ? <Copy size={13} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={13} strokeWidth={1.5} />}
        </WindowButton>
        <WindowButton title="Close" danger onClick={() => window.api.window.close()}>
          <X size={17} strokeWidth={1.5} />
        </WindowButton>
      </div>
    </header>
  )
}
