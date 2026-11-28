import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'

import { ui, useUi } from '../lib/store'

const STYLE = {
  info: ['alert-info', Info],
  success: ['alert-success', CheckCircle2],
  warning: ['alert-warning', AlertTriangle],
  error: ['alert-error', AlertCircle],
} as const

export function Toasts() {
  const toasts = useUi((u) => u.toasts)
  if (!toasts.length) return null
  return (
    <div className="toast toast-end toast-bottom z-50 w-96 max-w-[calc(100vw-2rem)]">
      {toasts.map((t) => {
        const [cls, Icon] = STYLE[t.level]
        return (
          <div key={t.id} role="status" className={`alert alert-soft ${cls} flex items-start border border-base-content/10 bg-base-100 py-2.5 text-sm shadow-xl animate-in`}>
            <Icon size={16} className="mt-0.5 shrink-0" />
            {/* Long commands and paths wrap anywhere and stop after four lines; Activity has the full text. */}
            <span className="line-clamp-4 min-w-0 flex-1 text-base-content [overflow-wrap:anywhere]" title={t.text}>{t.text}</span>
            <button className="btn btn-ghost btn-xs btn-square -my-1 shrink-0" onClick={() => ui.set((u) => ({ toasts: u.toasts.filter((x) => x.id !== t.id) }))} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
