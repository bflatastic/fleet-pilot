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
    // Docked over the sidebar's empty lower part (above the queue card), where they cover no content and
    // no message box. A phone has no sidebar: there they sit under the title bar.
    <div className="toast toast-start toast-bottom bottom-28 left-3 z-50 w-[216px] p-0 max-md:top-11 max-md:right-3 max-md:bottom-auto max-md:left-3 max-md:w-auto">
      {toasts.map((t) => {
        const [cls, Icon] = STYLE[t.level]
        return (
          <div key={t.id} role="status" className={`alert alert-soft ${cls} flex items-start gap-2 border border-base-content/10 bg-base-100 px-3 py-2.5 text-[13px] leading-snug shadow-xl animate-in`}>
            <Icon size={16} className="mt-0.5 shrink-0" />
            {/* Long commands and paths wrap anywhere and stop after six lines; Activity has the full text. */}
            <span className="line-clamp-6 min-w-0 flex-1 text-base-content [overflow-wrap:anywhere]" title={t.text}>{t.text}</span>
            <button className="btn btn-ghost btn-xs btn-square -my-1 shrink-0" onClick={() => ui.set((u) => ({ toasts: u.toasts.filter((x) => x.id !== t.id) }))} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
