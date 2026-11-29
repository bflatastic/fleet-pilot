// Claude plan and usage against its limits, as Claude Code reports them with every turn: a meter
// for the sidebar and the full card for Overview.

import type { CSSProperties } from 'react'

import { usageWindows, type ClaudeAccount, type UsageWindow } from '../../../shared/model'
import { ago, upcoming } from '../lib/format'
import { Badge, Card } from './ui'

type UsageTone = 'primary' | 'warning' | 'error'
const usageTone = (used: number): UsageTone => (used >= 0.9 ? 'error' : used >= 0.75 ? 'warning' : 'primary')
const PROGRESS: Record<UsageTone, string> = { primary: 'progress-primary', warning: 'progress-warning', error: 'progress-error' }
const RING: Record<UsageTone, string> = { primary: 'text-primary', warning: 'text-warning', error: 'text-error' }
const percent = (w: UsageWindow) => Math.min(100, Math.round(w.used * 100))
const resets = (w: UsageWindow) => (w.resetsAt ? `Resets ${upcoming(w.resetsAt)}` : '')
const NONE = 'Usage shows after the next Claude turn.'

function Bar({ label, w }: { label: string; w: UsageWindow }) {
  const pct = percent(w)
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[11px] leading-4">
        <span className="muted truncate">{label}</span>
        <span className="font-medium tabular-nums">{pct}%</span>
      </div>
      <progress className={`progress my-1 block h-1 w-full ${PROGRESS[usageTone(w.used)]}`} value={pct} max={100} aria-label={`${label} usage`} />
      <div className="faint truncate text-[11px] leading-4">{resets(w)}</div>
    </div>
  )
}

/** Sidebar: the account's windows as thin bars; collapsed, a ring for the fullest one. */
export function UsageMeter({ account, collapsed, onClick }: { account: ClaudeAccount; collapsed: boolean; onClick: () => void }) {
  const windows = usageWindows(account, Date.now())
  const title = `Claude${account.plan ? ` ${account.plan}` : ''}`
  if (collapsed) {
    const top = windows.reduce<(typeof windows)[number] | null>((a, b) => (a && a[2].used >= b[2].used ? a : b), null)
    const pct = top ? percent(top[2]) : 0
    return (
      <button className="grid h-8 w-full place-items-center rounded-lg hover:bg-base-content/5" title={top ? `${title}: ${top[1]} ${pct}% used. ${resets(top[2])}` : `${title}. ${NONE}`} onClick={onClick}>
        <span
          role="progressbar"
          aria-valuenow={pct}
          aria-label="Claude usage"
          className={`radial-progress ${top ? RING[usageTone(top[2].used)] : 'text-faint'}`}
          style={{ '--value': pct, '--size': '1.125rem', '--thickness': '3px' } as CSSProperties}
        />
      </button>
    )
  }
  return (
    <button className="block w-full space-y-1.5 rounded-lg border border-base-content/8 bg-base-content/3 px-3 py-2 text-left hover:border-base-content/16" onClick={onClick}>
      <div className="flex items-baseline justify-between gap-2 text-xs leading-4 font-medium">
        <span>Claude</span>
        <span className="faint truncate">{account.plan}</span>
      </div>
      {windows.length ? windows.map(([name, label, w]) => <Bar key={name} label={label} w={w} />) : <div className="faint text-[11px] leading-4">{NONE}</div>}
    </button>
  )
}

export function UsageCard({ account }: { account: ClaudeAccount }) {
  const windows = usageWindows(account, Date.now())
  return (
    <Card title="Claude usage" action={account.plan && <Badge tone="primary">{account.plan}</Badge>}>
      <div className="space-y-3">
        {windows.map(([name, label, w]) => (
          <Bar key={name} label={label} w={w} />
        ))}
        <p className="faint truncate text-xs">{[account.email, windows.length ? account.usageAt && `updated ${ago(account.usageAt)}` : NONE].filter(Boolean).join(' · ')}</p>
      </div>
    </Card>
  )
}
