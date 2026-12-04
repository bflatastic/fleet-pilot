// Formatting helpers shared by pages.

const pad = (n: number) => String(n).padStart(2, '0')

/** "just now", "4m ago", "3h ago", "Tue 14:05", "12 Nov". */
export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  const d = new Date(ms)
  if (s < 604_800) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(ms)}`
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** The same, as short as a list row needs: "now", "4m", "3h", "2d", "12 Nov". */
export function agoShort(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 45) return 'now'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  if (s < 604_800) return `${Math.floor(s / 86_400)}d`
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export const agoIso = (iso: string) => (iso ? ago(Date.parse(iso)) : '')

/** "42s", "7m 05s", "2h 14m", "3d 4h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`
}

export const clock = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const clockSecs = (ms: number) => `${clock(ms)}:${pad(new Date(ms).getSeconds())}`
export const dateTime = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

/** A time ahead: "14:05" when it is today, otherwise "Tue 14:05". */
export const upcoming = (ms: number) => (ms < startOfToday() + 86_400_000 ? clock(ms) : `${new Date(ms).toLocaleDateString(undefined, { weekday: 'short' })} ${clock(ms)}`)

export function startOfToday(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function dayLabel(ms: number): string {
  const start = startOfToday()
  if (ms >= start) return 'Today'
  if (ms >= start - 86_400_000) return 'Yesterday'
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
}

export function bytes(b: number): string {
  const gb = 1024 ** 3
  return b >= gb ? `${(b / gb).toFixed(1)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`
}

/**
 * What sessions cost, optionally only those started since `since` or belonging to one task. A
 * session's cost counts where it started, also when it was continued later.
 */
export const spend = (sessions: { costUsd: number; startedAt: number; taskId: number | null }[], since = 0, taskId?: number) =>
  sessions.reduce((sum, x) => (x.startedAt >= since && (taskId == null || x.taskId === taskId) ? sum + x.costUsd : sum), 0)

export const money = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)

/** What a session used: dollars where its agent reports them (Claude), tokens where it doesn't. */
export const used = (x: { agent: string; costUsd: number; inputTokens: number; outputTokens: number }) => (x.agent === 'claude' ? money(x.costUsd) : `${tokens(x.inputTokens + x.outputTokens)} tokens`)

export function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

export const shortModel = (m: string) => m.replace(/^claude-/, '')

/** Subsequence fuzzy match; higher is better, null when the query doesn't match. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return 0
  const t = text.toLowerCase()
  let score = 0
  let last = -2
  let from = 0
  for (const ch of q) {
    const idx = t.indexOf(ch, from)
    if (idx < 0) return null
    score += idx === last + 1 ? 6 : idx === 0 ? 8 : 1
    if (idx > 0 && ' -/#'.includes(t[idx - 1])) score += 4
    last = idx
    from = idx + 1
  }
  if (t.includes(query.toLowerCase())) score += 20
  return score - Math.floor(text.length / 16)
}

export const priorityLabel = (p: number) => ['Low', 'Normal', 'High', 'Urgent'][p] ?? 'Normal'
