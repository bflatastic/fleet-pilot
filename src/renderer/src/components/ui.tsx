// Shared building blocks on top of daisyUI. Pages compose these instead of styling ad hoc.

import { AlertCircle, AlertTriangle, CheckCircle2, ChevronLeft, Info, Search, X, type LucideIcon } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'

import type { AppState } from '../../../shared/api'
import type { Level, SegmentState, Session, SessionStatus, TaskStatus } from '../../../shared/model'
import { SESSION_STATUS_LABEL, TASK_STATUS_LABEL } from '../../../shared/model'
import { PAGE_META } from '../lib/pages'
import { actions, openMenu, useUi, type Action, type Actions } from '../lib/store'

export type Tone = 'primary' | 'info' | 'success' | 'warning' | 'error' | 'neutral' | 'ghost'

export const TASK_TONE: Record<TaskStatus, Tone> = {
  draft: 'info',
  queued: 'neutral',
  running: 'primary',
  blocked: 'warning',
  paused: 'ghost',
  completed: 'success',
  failed: 'error',
  cancelled: 'ghost',
}
export const SESSION_TONE: Record<SessionStatus, Tone> = {
  starting: 'primary',
  working: 'primary',
  waiting: 'warning',
  ended: 'success',
  stopped: 'ghost',
  failed: 'error',
}
export const SEGMENT_TONE: Record<SegmentState, Tone> = {
  running: 'primary',
  blocked: 'warning',
  paused: 'ghost',
  completed: 'success',
  failed: 'error',
}
export const LEVEL_TONE: Record<Level, Tone> = { info: 'neutral', success: 'success', warning: 'warning', error: 'error' }

const BADGE: Record<Tone, string> = {
  primary: 'badge-primary',
  info: 'badge-info',
  success: 'badge-success',
  warning: 'badge-warning',
  error: 'badge-error',
  // Soft daisyUI badges derive from the theme colour; neutral greys would vanish on dark surfaces.
  neutral: '!border-0 !bg-base-content/10 !text-base-content/75',
  ghost: '!border-0 !bg-base-content/6 !text-faint',
}
const TEXT: Record<Tone, string> = {
  primary: 'text-primary',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  neutral: 'text-muted',
  ghost: 'text-faint',
}
const BG: Record<Tone, string> = {
  primary: 'bg-primary',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
  neutral: 'bg-base-content/40',
  ghost: 'bg-base-content/25',
}
export const toneText = (t: Tone) => TEXT[t]
export const toneBg = (t: Tone) => BG[t]

export function Badge({ tone, children, className = '' }: { tone: Tone; children: ReactNode; className?: string }) {
  return <span className={`badge badge-soft badge-sm whitespace-nowrap ${BADGE[tone]} ${className}`}>{children}</span>
}

/** A spinner the size of a small icon, for a button whose work is under way. */
export const Busy = (_: { size?: number }) => <span className="loading loading-spinner loading-xs" />

const STOPPING = 'Stopping…'
const StoppingBadge = () => (
  <Badge tone="ghost" className="gap-1">
    <span className="loading loading-spinner size-2.5" /> {STOPPING}
  </Badge>
)

/** The session was told to stop (Stop, Pause or Cancel) and its process has not exited yet. */
export const isStopping = (s: Pick<AppState, 'stopping'>, sessionId: string | null) => sessionId != null && s.stopping.includes(sessionId)

/** `stopping`: its session is winding down (see isStopping). */
export const TaskBadge = ({ status, stopping = false }: { status: TaskStatus; stopping?: boolean }) =>
  stopping ? <StoppingBadge /> : <Badge tone={TASK_TONE[status]}>{TASK_STATUS_LABEL[status]}</Badge>

/** How a session shows: winding down, quiet for long enough to be stalled, or its status. */
export function sessionLook(s: Pick<AppState, 'stalled' | 'stopping'>, x: Session): { tone: Tone; label: string; pulse: boolean; stopping: boolean; stalled: boolean } {
  if (isStopping(s, x.id)) return { tone: 'ghost', label: STOPPING, pulse: true, stopping: true, stalled: false }
  if (s.stalled.includes(x.id)) return { tone: 'warning', label: 'Stalled?', pulse: false, stopping: false, stalled: true }
  return { tone: SESSION_TONE[x.status], label: SESSION_STATUS_LABEL[x.status], pulse: x.status === 'working', stopping: false, stalled: false }
}
export const SessionDot = ({ s, x }: { s: Pick<AppState, 'stalled' | 'stopping'>; x: Session }) => {
  const look = sessionLook(s, x)
  return <Dot tone={look.tone} pulse={look.pulse} />
}
export const SessionBadge = ({ s, x }: { s: Pick<AppState, 'stalled' | 'stopping'>; x: Session }) => {
  const look = sessionLook(s, x)
  return look.stopping ? <StoppingBadge /> : <Badge tone={look.tone}>{look.label}</Badge>
}

/** Status dot; `pulse` adds a soft ping for live work. */
export function Dot({ tone, pulse = false }: { tone: Tone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-60 ${BG[tone]}`} />}
      <span className={`relative inline-flex size-2 rounded-full ${BG[tone]}`} />
    </span>
  )
}

/** The bar across the top of the content panel: page icon, title, context, and actions. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const Icon = PAGE_META[useUi((u) => u.page)].icon
  return (
    // Bleeds to the panel edges (App pads the page by px-4, px-6 from md) so the hairline spans the panel.
    <header className="-mx-4 mb-6 flex h-11 shrink-0 items-center justify-between gap-4 border-b border-base-content/6 px-4 md:-mx-6 md:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Icon size={15} className="shrink-0 text-faint" aria-hidden />
        <h1 className="shrink-0 text-[13px] font-semibold">{title}</h1>
        {subtitle && <p className="faint ml-1.5 min-w-0 truncate text-[13px] max-md:hidden">{subtitle}</p>}
      </div>
      {/* Controls sit at 28px in the 44px bar, leaving 8px above and below. On a phone, secondary buttons keep only their icon. */}
      {actions && (
        <div className="flex shrink-0 items-center gap-2 [&_.btn]:h-7 [&_.btn]:min-h-7 [&_.input]:h-7 [&_.select]:h-7 max-md:[&_.btn:not(.btn-primary)]:gap-0 max-md:[&_.btn:not(.btn-primary)]:px-2 max-md:[&_.btn:not(.btn-primary)]:text-[0px]">
          {actions}
        </div>
      )}
    </header>
  )
}

export function EmptyState({ icon: Icon, title, body, action }: { icon: LucideIcon; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center animate-in">
      <div className="mb-4 grid size-14 place-items-center rounded-full bg-primary/12 text-primary">
        <Icon size={24} />
      </div>
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="muted mt-1 max-w-md text-sm leading-relaxed">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export const Spinner = ({ label }: { label?: string }) => (
  <div className="muted flex items-center gap-2 text-sm">
    <span className="loading loading-spinner loading-sm" />
    {label}
  </div>
)

const ALERT: Record<'error' | 'warning' | 'info' | 'success', [string, LucideIcon]> = {
  error: ['alert-error', AlertCircle],
  warning: ['alert-warning', AlertTriangle],
  info: ['alert-info', Info],
  success: ['alert-success', CheckCircle2],
}
export function Banner({ tone, children, action }: { tone: keyof typeof ALERT; children: ReactNode; action?: ReactNode }) {
  const [cls, Icon] = ALERT[tone]
  return (
    <div role="alert" className={`alert alert-soft ${cls} flex items-start py-2.5 text-sm`}>
      <Icon size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</div>
      {action}
    </div>
  )
}

/** `list`: rows inside align their content with the title (hover backgrounds bleed into the padding). */
export function Card({ title, action, children, className = '', list = false }: { title?: string; action?: ReactNode; children: ReactNode; className?: string; list?: boolean }) {
  return (
    <section className={`surface p-4 ${className}`}>
      {title && (
        <div className="mb-3 flex h-6 items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {list ? <div className="-mx-3">{children}</div> : children}
    </section>
  )
}

export function Section({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-8">
      <div className="mb-3 flex h-6 items-center justify-between">
        <h3 className="section-label">{label}</h3>
        {action}
      </div>
      {children}
    </div>
  )
}

export function SearchInput({ value, onChange, placeholder, className = 'w-56', autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; className?: string; autoFocus?: boolean }) {
  return (
    <label className={`input input-sm max-w-full ${className}`}>
      <Search size={14} className="opacity-50" />
      <input type="search" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </label>
  )
}

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className="kbd kbd-xs">{children}</kbd>

export function Chip({ active, onClick, children, count }: { active: boolean; onClick: () => void; children: ReactNode; count?: number }) {
  return (
    <button className={`btn btn-xs rounded-full ${active ? 'btn-neutral' : 'btn-ghost border-base-content/10'}`} onClick={onClick}>
      {children}
      {count != null && <span className="opacity-60">{count}</span>}
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="tabs tabs-box tabs-xs flex-nowrap bg-base-300/60 whitespace-nowrap">
      {options.map(([v, label]) => (
        <button key={v} role="tab" className={`tab ${v === value ? 'tab-active' : ''}`} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  )
}

export function Stat({ icon: Icon, label, value, sub, tone, onClick }: { icon: LucideIcon; label: string; value: ReactNode; sub?: string; tone: Tone; onClick?: () => void }) {
  return (
    <button onClick={onClick} className="surface group flex flex-col p-4 text-left transition-colors hover:border-base-content/16">
      <div className="flex h-7 items-center gap-2.5">
        <span className={`grid size-7 place-items-center rounded-md bg-base-content/5 ${TEXT[tone]}`}>
          <Icon size={15} />
        </span>
        <span className="muted truncate text-[13px] font-medium">{label}</span>
      </div>
      <div className="mt-3 text-2xl leading-8 font-semibold tracking-tight tabular-nums">{value}</div>
      <div className="faint mt-1 h-4 truncate text-xs leading-4">{sub}</div>
    </button>
  )
}

/** Area sparkline for values in 0..max. */
export function Sparkline({ values, max = 100, className = 'text-primary', height = 40 }: { values: number[]; max?: number; className?: string; height?: number }) {
  if (values.length < 2) return <div style={{ height }} />
  const w = 100
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, height - (Math.min(max, Math.max(0, v)) / max) * height])
  const line = pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={`w-full ${className}`} style={{ height }}>
      <polygon points={`0,${height} ${line} ${w},${height}`} className="fill-current opacity-12" />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="faint">{k}</dt>
          <dd className="min-w-0 truncate">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Code({ children, maxHeight = 260 }: { children: string; maxHeight?: number }) {
  return (
    <pre className="scroll-thin overflow-auto rounded-field border hairline bg-base-300/70 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words select-text" style={{ maxHeight }}>
      {children}
    </pre>
  )
}

export const Prose = ({ children, className = '' }: { children: string; className?: string }) => (
  <div className={`text-sm leading-relaxed whitespace-pre-wrap break-words select-text ${className}`}>{children}</div>
)

export function Avatar({ name, size = 20 }: { name: string; size?: number }) {
  const hue = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0) % 360
  return (
    <span
      title={name}
      className="inline-grid shrink-0 place-items-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.45, background: `oklch(0.6 0.08 ${hue})` }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span className="badge badge-sm border-0 whitespace-nowrap" style={{ background: `#${color}2e`, color: `color-mix(in oklab, #${color} 65%, var(--color-base-content))` }}>
      {name}
    </span>
  )
}

/** Phone only: the way back from a full-screen detail to the page's list. */
export function BackButton({ onClick }: { onClick: () => void }) {
  const { label } = PAGE_META[useUi((u) => u.page)]
  return (
    <button className="-mt-1 mb-2 -ml-2 flex h-9 items-center pr-2 text-sm font-medium text-primary md:hidden" onClick={onClick}>
      <ChevronLeft size={22} aria-hidden /> {label}
    </button>
  )
}

/** Detail panel header with title and close button (on a phone, a back button instead). */
export function DetailHeader({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <BackButton onClick={onClose} />
      <div className="flex items-start gap-3">
        <h2 className="min-w-0 flex-1 pt-0.5 text-[17px] leading-6 font-semibold break-words">{title}</h2>
        <button className="btn btn-ghost btn-sm btn-square -mt-1 -mr-2 max-md:hidden" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </div>
      {children && <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/**
 * An edge to drag to resize the element just `before` or `after` it, across (`x`) or up and down
 * (`y`). A drag starts from the size on screen; `onChange` gets each new size, kept between `min`
 * and `max`. Double-click (or Home) goes back to `reset`; arrow keys step by 16px.
 */
export function ResizeHandle({ resizes, axis = 'x', min, max, reset, onChange, label, className = '' }: { resizes: 'before' | 'after'; axis?: 'x' | 'y'; min: number; max: number; reset: number; onChange: (size: number) => void; label: string; className?: string }) {
  const drag = useRef<{ at: number; size: number } | null>(null)
  const y = axis === 'y'
  // Growing is toward the handle for the element before it, away from it for the one after.
  const sign = resizes === 'before' ? 1 : -1
  const target = (el: HTMLElement) => (resizes === 'before' ? el.previousElementSibling : el.nextElementSibling) as HTMLElement
  const sizeOf = (el: HTMLElement) => (y ? el.offsetHeight : el.offsetWidth)
  const set = (n: number) => onChange(Math.round(Math.min(Math.max(min, n), Math.max(min, max))))
  // While dragging, styles.css keeps the whole page from animating sizes or selecting text.
  const end = () => {
    drag.current = null
    document.body.style.cursor = ''
    delete document.documentElement.dataset.resizing
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={y ? 'horizontal' : 'vertical'}
      title="Drag to resize · double-click to reset"
      className={`group flex shrink-0 touch-none justify-center outline-none ${y ? 'cursor-row-resize flex-col' : 'cursor-col-resize'} ${className}`}
      onPointerDown={(e) => {
        drag.current = { at: y ? e.clientY : e.clientX, size: sizeOf(target(e.currentTarget)) }
        e.currentTarget.setPointerCapture(e.pointerId)
        document.body.style.cursor = y ? 'row-resize' : 'col-resize'
        document.documentElement.dataset.resizing = ''
      }}
      onPointerMove={(e) => drag.current && set(drag.current.size + sign * ((y ? e.clientY : e.clientX) - drag.current.at))}
      onPointerUp={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onChange(reset)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[e.key]
        if (e.key === 'Home') onChange(reset)
        else if (step) set(sizeOf(target(e.currentTarget)) + sign * step)
        else return
        e.preventDefault()
      }}
    >
      <span className={`rounded-full transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary/70 ${y ? 'h-0.5 w-full' : 'h-full w-0.5'}`} />
    </div>
  )
}

/**
 * List with an optional resizable detail panel on the right. Width persists per page. On a phone
 * the detail takes over the page (`data-detail`, see styles.css). `share` is the least the detail
 * takes of the width, in percent. `bare`: the detail brings its own panels, so it gets no surface.
 * `solo`: the open detail takes the list's room too.
 */
export function SplitView({ id, list, detail, share = 50, bare = false, solo = false }: { id: string; list: ReactNode; detail: ReactNode | null; share?: number; bare?: boolean; solo?: boolean }) {
  const key = `split:${id}`
  const [width, setWidth] = useState(() => Number(localStorage.getItem(key)) || 520)
  const resize = (w: number) => {
    setWidth(w)
    localStorage.setItem(key, String(w))
  }
  // Beside an open detail the list shows from tablet width up, or not at all.
  const beside = solo ? 'hidden' : 'max-md:hidden'
  return (
    <div className="flex min-h-0 flex-1 gap-0" data-detail={detail ? '' : undefined}>
      <div className={`page-scroll scroll-thin -mx-2 min-w-0 flex-1 overflow-y-auto px-2 ${detail ? beside : ''}`}>{list}</div>
      {detail && (
        <>
          <ResizeHandle resizes="after" min={380} max={window.innerWidth * 0.75} reset={520} onChange={resize} label="Resize the detail panel" className={`w-4 ${beside}`} />
          <aside className={`${bare ? "min-h-0 shrink-0" : "surface scroll-thin shrink-0 overflow-y-auto p-5 animate-in max-md:-mx-4 max-md:-mb-6 max-md:!w-auto max-md:flex-1 max-md:animate-none max-md:rounded-none max-md:border-0 max-md:p-4"} ${solo ? 'flex-1' : ''}`} style={solo ? undefined : { width: `max(${width}px, ${share}%)` }}>
            {detail}
          </aside>
        </>
      )}
    </div>
  )
}

/** Selectable list row. `menu`: what a right click on it offers, in groups. `dense`: a sidebar's slim row. */
export function Row({ selected, onClick, children, className = '', menu, dense = false, ...rest }: { selected?: boolean; onClick?: () => void; children: ReactNode; className?: string; menu?: () => Actions[]; dense?: boolean } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      onContextMenu={menu && ((e) => openMenu(e, menu()))}
      className={`relative flex cursor-pointer items-center rounded-md outline-none transition-colors ${dense ? 'min-h-8 gap-2 px-2 py-1 pointer-coarse:min-h-10' : 'min-h-10 gap-3 px-3 py-2'} ${
        selected ? 'bg-base-content/8' : 'hover:bg-base-content/5'
      } focus-visible:ring-2 focus-visible:ring-primary/70 ${className}`}
      {...rest}
    >
      {selected && <span className={`absolute left-0 w-0.5 rounded-full bg-primary ${dense ? 'inset-y-2' : 'inset-y-2.5'}`} />}
      {children}
    </div>
  )
}

const ACTION_TONE: Record<NonNullable<Action['tone']>, string> = { primary: 'btn-primary', ghost: 'btn-ghost', caution: 'btn-error btn-soft', danger: 'btn-ghost text-error' }

/**
 * Actions as the buttons of a detail panel: the same list its row's right-click menu shows.
 * `small` for a tight header; `icons` for squares with only the icon, the label as the tooltip.
 */
export function ActionButtons({ items, small = false, icons = false }: { items: Actions; small?: boolean; icons?: boolean }) {
  return actions(items).map((a) => (
    <button
      key={a.label}
      className={`btn ${small ? 'btn-xs' : 'btn-sm'} ${icons ? `btn-ghost btn-square ${a.tone === 'danger' ? 'text-error' : ''}` : a.tone ? ACTION_TONE[a.tone] : ''}`}
      title={a.hint ?? (icons ? a.label : undefined)}
      aria-label={icons ? a.label : undefined}
      disabled={a.disabled}
      onClick={a.run}
    >
      <a.icon size={small && !icons ? 13 : 14} /> {!icons && a.label}
    </button>
  ))
}

/** `label` names the switch for screen readers when no <label> wraps it. */
export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <input type="checkbox" role="switch" aria-label={label} className="toggle toggle-sm toggle-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
}

/** Settings-style row: label + description, control on the right. */
export function SettingRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-16 items-center justify-between gap-x-6 gap-y-2 py-3 max-md:flex-wrap">
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        {description && <div className="faint mt-0.5 text-xs leading-relaxed">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}
