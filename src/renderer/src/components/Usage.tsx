// Claude plan and usage against its limits, as Claude Code reports them with every turn: a meter
// for the sidebar, the full card for Overview, and the banner that offers another account.

import type { CSSProperties } from 'react'

import type { AppState } from '../../../shared/api'
import { activeAccount, isLimited, usageLevel, usageWindows, type ClaudeAccount, type UsageWindow } from '../../../shared/model'
import { ago, upcoming } from '../lib/format'
import { send } from '../lib/store'
import { Badge, Banner, Card } from './ui'

type UsageTone = 'primary' | 'warning' | 'error'
const usageTone = (used: number): UsageTone => (used >= 0.9 ? 'error' : used >= 0.75 ? 'warning' : 'primary')
const PROGRESS: Record<UsageTone, string> = { primary: 'progress-primary', warning: 'progress-warning', error: 'progress-error' }
const RING: Record<UsageTone, string> = { primary: 'text-primary', warning: 'text-warning', error: 'text-error' }
const percent = (w: UsageWindow) => Math.min(100, Math.round(w.used * 100))
const resets = (at: number | null) => (at ? `Resets ${upcoming(at)}` : '')
const NONE = 'Usage shows after the next Claude turn.'

/** "Weekly 69% · 5-hour session 12%", or that there is nothing to say yet. */
export const usageSummary = (a: ClaudeAccount) =>
  usageWindows(a, Date.now())
    .map(([, label, w]) => `${label} ${percent(w)}%`)
    .join(' · ') || 'Usage not known yet'

/** With several accounts the one in use is named. */
const accountLabel = (a: ClaudeAccount, named: boolean) => (named ? [a.name, a.plan].filter(Boolean).join(' · ') : a.plan)

function Bar({ label, w }: { label: string; w: UsageWindow }) {
  const pct = percent(w)
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[11px] leading-4">
        <span className="muted truncate">{label}</span>
        <span className="font-medium tabular-nums">{pct}%</span>
      </div>
      <progress className={`progress my-1 block h-1 w-full ${PROGRESS[usageTone(w.used)]}`} value={pct} max={100} aria-label={`${label} usage`} />
      <div className="faint truncate text-[11px] leading-4">{resets(w.resetsAt)}</div>
    </div>
  )
}

function Bars({ account }: { account: ClaudeAccount }) {
  const windows = usageWindows(account, Date.now())
  return (
    <>
      {isLimited(account, Date.now()) && <div className="text-[11px] leading-4 font-medium text-error">Limit reached. Work waits for the reset.</div>}
      {windows.length ? windows.map(([name, label, w]) => <Bar key={name} label={label} w={w} />) : <div className="faint text-[11px] leading-4">{NONE}</div>}
    </>
  )
}

/** Sidebar: the account's windows as thin bars; collapsed, a ring for the fullest one. */
export function UsageMeter({ account, named, collapsed, onClick }: { account: ClaudeAccount; named: boolean; collapsed: boolean; onClick: () => void }) {
  if (collapsed) {
    const top = usageWindows(account, Date.now()).reduce<[string, string, UsageWindow] | null>((a, b) => (a && a[2].used >= b[2].used ? a : b), null)
    const pct = top ? percent(top[2]) : 0
    const title = `Claude ${accountLabel(account, named) ?? ''}`.trim()
    return (
      <button className="grid h-8 w-full place-items-center rounded-lg hover:bg-base-content/5" title={top ? `${title}: ${top[1]} ${pct}% used. ${resets(top[2].resetsAt)}` : `${title}. ${NONE}`} onClick={onClick}>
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
    <button className="block w-full space-y-1.5 rounded-lg border border-base-content/8 bg-base-content/3 px-3 py-2 text-left hover:border-base-content/16" title="Claude accounts and limits" onClick={onClick}>
      <div className="flex items-baseline justify-between gap-2 text-xs leading-4 font-medium">
        <span>Claude</span>
        <span className="faint min-w-0 truncate">{accountLabel(account, named)}</span>
      </div>
      <Bars account={account} />
    </button>
  )
}

export function UsageCard({ account, named }: { account: ClaudeAccount; named: boolean }) {
  const label = accountLabel(account, named)
  return (
    <Card title="Claude usage" action={label && <Badge tone="primary">{label}</Badge>}>
      <div className="space-y-3">
        <Bars account={account} />
        <p className="faint truncate text-xs">{[account.email, account.usageAt && `updated ${ago(account.usageAt)}`].filter(Boolean).join(' · ')}</p>
      </div>
    </Card>
  )
}

/** A banner when the account in use is at or near its limit, offering one that has room; otherwise null. */
export function limitBanner(s: AppState) {
  const now = Date.now()
  const a = activeAccount(s)
  const limited = isLimited(a, now)
  const close = usageWindows(a, now).find(([, , w]) => usageLevel(w.used) > 0)
  if (!limited && !close) return null
  const other = s.accounts.find((x) => x.id !== a.id && !isLimited(x, now))
  return (
    <Banner
      key="limit"
      tone={limited ? 'error' : 'warning'}
      action={
        other && (
          <button className="btn btn-xs btn-ghost" onClick={() => send({ type: 'switchAccount', id: other.id })}>
            Switch to {other.name}
          </button>
        )
      }
    >
      {limited
        ? `${a.name} has reached its Claude limit. Work waits until ${upcoming(a.limitedUntil!)} and then carries on by itself.`
        : `${close![1]} usage is at ${percent(close![2])}% on ${a.name}. ${resets(close![2].resetsAt)}.`}
    </Banner>
  )
}
