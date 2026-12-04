// Claude plan and usage against its limits, as Claude Code reports them with every turn: a meter
// for the sidebar, the full card for Overview, and the banner that offers another account.

import type { AppState } from '../../../shared/api'
import { activeAccount, isLimited, usageLevel, usageWindows, type ClaudeAccount, type UsageWindow } from '../../../shared/model'
import { ago, upcoming } from '../lib/format'
import { send } from '../lib/store'
import { Badge, Banner, Card } from './ui'

type UsageTone = 'primary' | 'warning' | 'error'
const usageTone = (used: number): UsageTone => (used >= 0.9 ? 'error' : used >= 0.75 ? 'warning' : 'primary')
const PROGRESS: Record<UsageTone, string> = { primary: 'progress-primary', warning: 'progress-warning', error: 'progress-error' }
const percent = (w: UsageWindow) => Math.min(100, Math.round(w.used * 100))
const resets = (at: number | null) => (at ? `Resets ${upcoming(at)}` : '')
const NONE = 'Usage shows after the next Claude turn.'
const LimitNote = () => <div className="text-[11px] leading-4 font-medium text-error">Limit reached. Work waits for the reset.</div>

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
      {isLimited(account, Date.now()) && <LimitNote />}
      {windows.length ? windows.map(([name, label, w]) => <Bar key={name} label={label} w={w} />) : <div className="faint text-[11px] leading-4">{NONE}</div>}
    </>
  )
}

/** Sidebar: one line per window (its name, a thin bar, the percent), the reset time in its tooltip. */
export function UsageMeter({ account, named, onClick }: { account: ClaudeAccount; named: boolean; onClick: () => void }) {
  const windows = usageWindows(account, Date.now())
  return (
    <button className="block w-full space-y-1 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-base-content/4" title={['Claude accounts and limits', accountLabel(account, named)].filter(Boolean).join(' · ')} onClick={onClick}>
      {isLimited(account, Date.now()) && <LimitNote />}
      {windows.length ? (
        windows.map(([name, label, w]) => (
          <div key={name} className="flex items-center gap-2 text-[11px] leading-4" title={resets(w.resetsAt) || undefined}>
            <span className="muted w-[5.5rem] shrink-0 truncate">{label}</span>
            <progress className={`progress h-1 min-w-0 flex-1 ${PROGRESS[usageTone(w.used)]}`} value={percent(w)} max={100} aria-label={`${label} usage`} />
            <span className="w-8 shrink-0 text-right font-medium tabular-nums">{percent(w)}%</span>
          </div>
        ))
      ) : (
        <div className="faint text-[11px] leading-4">{NONE}</div>
      )}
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
