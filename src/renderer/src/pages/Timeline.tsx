// Swimlanes per session with execution stages, state colours and question markers.
// Drag to pan, Ctrl+wheel to zoom, Shift+drag to select a range, double-click to reset.

import { Radio, ZoomIn, ZoomOut } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type { AppState } from '../../../shared/api'
import type { Segment, Session } from '../../../shared/model'
import { isLive, questionSummary, SESSION_STATUS_LABEL } from '../../../shared/model'
import { PageHeader, SEGMENT_TONE, SESSION_TONE, Segmented, toneBg } from '../components/ui'
import { clock, clockSecs, dateTime, dayLabel, duration, money, startOfToday } from '../lib/format'
import { go, openSession, openTask } from '../lib/store'

const MIN = 60_000
const HOUR = 60 * MIN
const LANE = 52
const HEADER = 232
const AXIS = 30
const MAX_SPAN = 14 * 24 * HOUR
const clampSpan = (v: number) => Math.min(MAX_SPAN, Math.max(2 * MIN, v))

type Preset = '15m' | '1h' | '4h' | '12h' | 'today' | '7d' | 'custom'
const PRESETS: Record<Exclude<Preset, 'custom' | 'today'>, number> = { '15m': 15 * MIN, '1h': HOUR, '4h': 4 * HOUR, '12h': 12 * HOUR, '7d': 7 * 24 * HOUR }
const todaySpan = () => Math.max(30 * MIN, Date.now() - startOfToday()) + 10 * MIN

/** Tick spacing so labels sit roughly every 100+ px. */
export function tickStep(span: number, width: number) {
  const steps = [MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 48 * HOUR]
  const perPx = span / Math.max(1, width)
  return steps.find((st) => st / perPx >= 100) ?? 48 * HOUR
}

const FILL: Record<string, string> = {
  primary: 'var(--color-primary)',
  warning: 'var(--color-warning)',
  success: 'var(--color-success)',
  error: 'var(--color-error)',
  ghost: 'color-mix(in oklab, var(--color-base-content) 30%, transparent)',
}

interface Tip {
  x: number
  y: number
  title: string
  lines: string[]
}

/** The Sessions page's timeline view; `viewToggle` switches back to the list. */
export function SessionTimeline({ s, viewToggle }: { s: AppState; viewToggle: ReactNode }) {
  const [span, setSpan] = useState(2 * HOUR)
  const [end, setEnd] = useState(Date.now())
  const [follow, setFollow] = useState(true)
  const [preset, setPreset] = useState<Preset>('custom')
  const [scrollY, setScrollY] = useState(0)
  const [size, setSize] = useState({ w: 1000, h: 600 })
  const [tip, setTip] = useState<Tip | null>(null)
  const [selecting, setSelecting] = useState<[number, number] | null>(null)
  const [, tick] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; mode: 'pan' | 'select'; moved: boolean } | null>(null)

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const anyLive = s.sessions.some((x) => isLive(x.status))
  useEffect(() => {
    if (!follow) return
    const id = setInterval(() => tick((n) => n + 1), anyLive ? 1000 : 15_000)
    return () => clearInterval(id)
  }, [follow, anyLive])

  const now = Date.now()
  const viewSpan = follow && preset === 'today' ? todaySpan() : span
  const viewEnd = follow ? now + viewSpan / 20 : end
  const start = viewEnd - viewSpan
  const plotW = Math.max(100, size.w - HEADER - 12)
  const x = (t: number) => HEADER + ((t - start) / viewSpan) * plotW
  const tOf = (px: number) => start + ((px - HEADER) / plotW) * viewSpan

  const lanes = useMemo(() => {
    const list: { sess: Session; segs: Segment[] }[] = []
    for (const sess of s.sessions) {
      const segs = s.segments.filter((g) => g.sessionId === sess.id && (g.end ?? now) >= start && g.start <= viewEnd)
      if (segs.length || isLive(sess.status)) list.push({ sess, segs })
    }
    return list.sort((a, b) => (a.segs[0]?.start ?? a.sess.startedAt) - (b.segs[0]?.start ?? b.sess.startedAt))
  }, [s.sessions, s.segments, start, viewEnd, now])

  const maxScroll = Math.max(0, lanes.length * LANE - (size.h - AXIS))
  const freeze = () => {
    setEnd(viewEnd)
    setSpan(viewSpan)
    setFollow(false)
    setPreset('custom')
  }
  const zoomAt = (factor: number, frac = 0.5) => {
    const anchor = start + viewSpan * frac
    const next = clampSpan(viewSpan / factor)
    setSpan(next)
    setEnd(anchor + next * (1 - frac))
    setFollow(false)
    setPreset('custom')
  }
  const choosePreset = (p: Preset) => {
    setPreset(p)
    setSpan(p === 'today' ? todaySpan() : PRESETS[p as keyof typeof PRESETS])
    setFollow(true)
  }

  // Native wheel listener: React's is passive, and Ctrl+wheel must not zoom the whole page.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      if (e.ctrlKey) zoomAt(Math.exp(-e.deltaY * 0.0015), Math.min(1, Math.max(0, (e.clientX - rect.left - HEADER) / plotW)))
      else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const d = e.shiftKey ? e.deltaY : e.deltaX
        setEnd(viewEnd + (d / plotW) * viewSpan)
        setSpan(viewSpan)
        setFollow(false)
        setPreset('custom')
      } else setScrollY((y) => Math.min(maxScroll, Math.max(0, y + e.deltaY)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const step = tickStep(viewSpan, plotW)
  const offset = -new Date().getTimezoneOffset() * MIN
  const ticks: number[] = []
  for (let t = Math.ceil((start + offset) / step) * step - offset; t < viewEnd; t += step) ticks.push(t)
  const nowX = x(now)

  const show = (e: React.PointerEvent, title: string, lines: string[]) => {
    const rect = box.current!.getBoundingClientRect()
    setTip({ x: e.clientX - rect.left, y: e.clientY - rect.top, title, lines })
  }

  return (
    <>
      <PageHeader
        title="Sessions"
        subtitle={`${dateTime(start)} – ${clock(viewEnd)}`}
        actions={
          <>
            {viewToggle}
            <span className="mx-1 h-5 w-px bg-base-content/10" />
            <Segmented<Preset> value={preset} onChange={choosePreset} options={[['15m', '15m'], ['1h', '1h'], ['4h', '4h'], ['12h', '12h'], ['today', 'Today'], ['7d', '7d']]} />
            <button className="btn btn-ghost btn-sm btn-square" title="Zoom out" onClick={() => zoomAt(1 / 1.5)}><ZoomOut size={15} /></button>
            <button className="btn btn-ghost btn-sm btn-square" title="Zoom in" onClick={() => zoomAt(1.5)}><ZoomIn size={15} /></button>
            <button className={`btn btn-sm ${follow ? 'btn-primary btn-soft' : ''}`} onClick={() => (follow ? freeze() : setFollow(true))}>
              <Radio size={14} /> Follow live
            </button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {([['Running', 'primary'], ['Needs input', 'warning'], ['Paused', 'ghost'], ['Completed', 'success'], ['Failed', 'error']] as const).map(([l, t]) => (
          <span key={l} className="muted flex items-center gap-1.5">
            <span className={`h-2.5 w-4 rounded-sm ${toneBg(t)}`} /> {l}
          </span>
        ))}
        <span className="muted flex items-center gap-1.5">
          <span className="size-2 rotate-45 bg-warning" /> Question / decision
        </span>
        <span className="faint ml-auto">Drag to pan · Ctrl+wheel to zoom · Shift+drag to select · double-click to reset</span>
      </div>
      <div
        ref={box}
        className={`surface relative min-h-60 flex-1 overflow-hidden select-none ${drag.current?.mode === 'select' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
        onPointerDown={(e) => {
          const rect = box.current!.getBoundingClientRect()
          const px = e.clientX - rect.left
          if (px < HEADER) return
          ;(e.target as Element).setPointerCapture?.(e.pointerId)
          drag.current = { x: e.clientX, mode: e.shiftKey ? 'select' : 'pan', moved: false }
          if (e.shiftKey) setSelecting([px, px])
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          const dx = e.clientX - d.x
          if (Math.abs(dx) > 2) d.moved = true
          if (d.mode === 'pan' && d.moved) {
            setEnd(viewEnd - (dx / plotW) * viewSpan)
            setSpan(viewSpan)
            setFollow(false)
            setPreset('custom')
            d.x = e.clientX
          } else if (d.mode === 'select') {
            const rect = box.current!.getBoundingClientRect()
            setSelecting((sel) => (sel ? [sel[0], Math.min(HEADER + plotW, Math.max(HEADER, e.clientX - rect.left))] : null))
          }
        }}
        onPointerUp={() => {
          if (drag.current?.mode === 'select' && selecting) {
            const [a, b] = [Math.min(...selecting), Math.max(...selecting)]
            const ta = tOf(a)
            const tb = tOf(b)
            if (tb - ta >= MIN) {
              setEnd(tb)
              setSpan(tb - ta)
              setFollow(false)
              setPreset('custom')
            }
          }
          setSelecting(null)
          setTimeout(() => (drag.current = null))
        }}
        onDoubleClick={() => {
          setSpan(2 * HOUR)
          setFollow(true)
          setPreset('custom')
        }}
        onPointerLeave={() => setTip(null)}
      >
        <svg width={size.w} height={size.h} className="absolute inset-0">
          {/* axis + grid */}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={AXIS - 4} y2={size.h} className="stroke-base-content/6" />
              {Math.abs(x(t) - nowX) > 34 && (
                <text x={x(t)} y={AXIS / 2 + 4} textAnchor="middle" className="fill-base-content/40 text-[11px]">
                  {step >= 24 * HOUR ? dayLabel(t) : clock(t)}
                </text>
              )}
            </g>
          ))}
          <line x1={0} x2={size.w} y1={AXIS} y2={AXIS} className="stroke-base-content/10" />
          <line x1={HEADER} x2={HEADER} y1={0} y2={size.h} className="stroke-base-content/10" />
          <svg x={0} y={AXIS} width={size.w} height={Math.max(0, size.h - AXIS)}>
            {lanes.map(({ sess, segs }, i) => {
              const top = i * LANE - scrollY
              if (top + LANE < 0 || top > size.h) return null
              const cy = top + LANE / 2
              const stalled = s.stalled.includes(sess.id)
              const first = segs[0]?.start ?? sess.startedAt
              const last = Math.max(...segs.map((g) => g.end ?? now), first)
              const repo = s.repos.find((r) => r.id === sess.repoId)?.name ?? '—'
              const task = s.tasks.find((t) => t.id === sess.taskId)
              const questions = s.questions.filter((q) => q.sessionId === sess.id && q.createdAt >= start && q.createdAt <= viewEnd)
              return (
                <g key={sess.id}>
                  {i % 2 === 1 && <rect x={0} y={top} width={size.w} height={LANE} className="fill-base-content/2" />}
                  <g
                    className="cursor-pointer"
                    onClick={() => openSession(sess.id)}
                    onPointerMove={(e) => show(e, sess.title, [`${SESSION_STATUS_LABEL[sess.status]} · ${money(sess.costUsd)}`, 'Click to open the session'])}
                  >
                    <rect x={0} y={top} width={HEADER} height={LANE} fill="transparent" />
                    <circle cx={16} cy={cy - 7} r={4} fill={FILL[stalled ? 'warning' : SESSION_TONE[sess.status] === 'ghost' ? 'ghost' : SESSION_TONE[sess.status]] ?? FILL.ghost} />
                    <text x={28} y={cy - 3} className="fill-base-content text-[12.5px] font-medium">
                      {sess.title.length > 30 ? `${sess.title.slice(0, 29)}…` : sess.title}
                    </text>
                    <text x={28} y={cy + 13} className="fill-base-content/40 text-[11px]">
                      {repo}
                      {task?.sourceNumber != null ? ` · #${task.sourceNumber}` : ''}
                    </text>
                  </g>
                  <rect
                    x={Math.max(HEADER, x(first))}
                    y={cy - 14}
                    width={Math.max(0, Math.min(HEADER + plotW, x(last)) - Math.max(HEADER, x(first)))}
                    height={28}
                    rx={6}
                    className="fill-base-content/4 stroke-base-content/8"
                  />
                  {segs.map((g) => {
                    const x0 = Math.max(HEADER, x(g.start))
                    const x1 = Math.max(x0 + 2, Math.min(HEADER + plotW, x(g.end ?? now)))
                    if (x1 <= HEADER || x0 >= HEADER + plotW) return null
                    const w = x1 - x0
                    const tone = SEGMENT_TONE[g.state]
                    const segEnd = g.end ?? now
                    return (
                      <g
                        key={g.id}
                        className="cursor-pointer"
                        onClick={() => !drag.current?.moved && (g.taskId != null ? openTask(g.taskId) : openSession(sess.id))}
                        onPointerMove={(e) =>
                          show(e, g.label, [
                            `${g.state} · ${duration(segEnd - g.start)}`,
                            `${clockSecs(g.start)} – ${g.end ? clockSecs(segEnd) : 'now'}`,
                            ...(task ? [`Task #${task.id} ${task.title.slice(0, 50)}`] : []),
                            'Click to open',
                          ])
                        }
                      >
                        <rect x={x0} y={cy - 10} width={w} height={20} rx={4} fill={FILL[tone]} opacity={g.end ? 0.75 : 1} />
                        {w > 50 && (
                          <text x={x0 + 6} y={cy + 4} className="pointer-events-none fill-base-100 text-[11px] font-medium">
                            {g.label.length > w / 7 ? `${g.label.slice(0, Math.max(1, Math.floor(w / 7) - 1))}…` : g.label}
                          </text>
                        )}
                      </g>
                    )
                  })}
                  {questions.map((q) => {
                    const qx = x(q.createdAt)
                    if (qx < HEADER) return null
                    const color = q.status === 'pending' ? FILL.warning : q.status === 'answered' ? 'var(--color-info)' : FILL.ghost
                    return (
                      <rect
                        key={q.id}
                        x={qx - 4.5}
                        y={cy - 22}
                        width={9}
                        height={9}
                        fill={color}
                        transform={`rotate(45 ${qx} ${cy - 17.5})`}
                        className="cursor-pointer"
                        onClick={() => (q.status === 'pending' ? go('inbox') : openSession(sess.id))}
                        onPointerMove={(e) => show(e, q.kind === 'plan' ? 'Plan approval' : q.kind === 'question' ? 'Question' : 'Permission', [questionSummary(q), clockSecs(q.createdAt), ...(q.answer ? [`Answer: ${q.answer.slice(0, 80)}`] : [])])}
                      />
                    )
                  })}
                </g>
              )
            })}
          </svg>
          {nowX >= HEADER && nowX <= HEADER + plotW && (
            <g className="pointer-events-none">
              <line x1={nowX} x2={nowX} y1={AXIS - 6} y2={size.h} stroke="var(--color-primary)" strokeWidth={1.5} />
              <text x={nowX} y={AXIS / 2 + 4} textAnchor="middle" className="fill-primary text-[11px] font-semibold">
                now
              </text>
            </g>
          )}
          {selecting && (
            <rect x={Math.min(...selecting)} y={AXIS} width={Math.abs(selecting[1] - selecting[0])} height={size.h - AXIS} className="pointer-events-none fill-primary/12 stroke-primary" />
          )}
        </svg>
        {!lanes.length && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center" style={{ paddingLeft: HEADER }}>
            <p className="muted text-sm">No session activity in this time range</p>
            <p className="faint mt-1 text-xs">Zoom out, pick a preset, or start a task</p>
          </div>
        )}
        {tip && !drag.current && <Tooltip tip={tip} width={size.w} />}
      </div>
    </>
  )
}

function Tooltip({ tip, width }: { tip: Tip; width: number }): ReactNode {
  const left = Math.min(tip.x + 14, width - 300)
  return (
    <div className="pointer-events-none absolute z-10 w-72 rounded-field border hairline bg-base-100 px-3 py-2 shadow-xl" style={{ left, top: tip.y + 14 }}>
      <div className="truncate text-sm font-medium">{tip.title}</div>
      {tip.lines.map((l, i) => (
        <div key={i} className="muted truncate text-xs">
          {l}
        </div>
      ))}
    </div>
  )
}
