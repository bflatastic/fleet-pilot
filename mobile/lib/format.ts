// Times and money as the desktop shows them (src/renderer/src/lib/format.ts).

const pad = (n: number) => String(n).padStart(2, '0')
export const clock = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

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

/** "42s", "7m 05s", "2h 14m", "3d 4h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`
}

export const money = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)

export const startOfToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
