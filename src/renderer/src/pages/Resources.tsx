// Machine load, per-session usage, and the limits that keep the desktop responsive.

import { Pause, Play, Square } from 'lucide-react'
import { useState } from 'react'

import type { AppState } from '../../../shared/api'
import type { Settings } from '../../../shared/model'
import { isLive } from '../../../shared/model'
import { Badge, Card, Meter, PageHeader, SessionBadge, SettingRow, Sparkline, Spinner, Toggle } from '../components/ui'
import { bytes, duration } from '../lib/format'
import { openSession, send } from '../lib/store'

type Limits = Pick<Settings, 'maxConcurrent' | 'buildJobs' | 'lowPriorityAgents' | 'stallMinutes' | 'maxSessionMinutes' | 'maxBudgetUsd'>

export function ResourcesPage({ s }: { s: AppState }) {
  const r = s.resources
  const live = s.sessions.filter((x) => isLive(x.status))
  // Range inputs fire on every step; commit on release so the DB isn't written per pixel.
  const [draft, setDraft] = useState<Partial<Limits>>({})
  const v = { ...s.settings, ...draft }
  const set = <K extends keyof Limits>(k: K, value: Limits[K]) => setDraft((d) => ({ ...d, [k]: value }))
  const commit = <K extends keyof Limits>(k: K, value: Limits[K]) => {
    send({ type: 'updateSettings', settings: { ...s.settings, [k]: value } })
    setDraft((d) => {
      const { [k]: _, ...rest } = d
      return rest
    })
  }
  const range = (k: 'maxConcurrent' | 'buildJobs' | 'stallMinutes' | 'maxSessionMinutes', min: number, max: number, step: number, label: (n: number) => string) => (
    <div className="flex w-72 items-center gap-3">
      <input
        type="range"
        className="range range-primary range-xs flex-1"
        min={min}
        max={max}
        step={step}
        value={v[k]}
        onChange={(e) => set(k, Number(e.target.value))}
        onPointerUp={(e) => commit(k, Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => commit(k, Number((e.target as HTMLInputElement).value))}
      />
      <span className="w-20 text-right text-sm tabular-nums">{label(v[k])}</span>
    </div>
  )

  return (
    <div className="scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
      <PageHeader
        title="Resources"
        subtitle="Keep the machine responsive while agents build and test."
        actions={
          s.settings.schedulerPaused ? (
            <button className="btn btn-sm btn-primary" onClick={() => send({ type: 'setSchedulerPaused', paused: false })}>
              <Play size={15} /> Resume queue
            </button>
          ) : (
            <button className="btn btn-sm" onClick={() => send({ type: 'setSchedulerPaused', paused: true })}>
              <Pause size={15} /> Pause queue
            </button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {[
          ['CPU', `${Math.round(r.cpu)}%`, `${r.cores} cores · agents ${Math.round(r.history.at(-1)?.agentsCpu ?? 0)}%`, r.history.map((h) => h.cpu), 'text-primary'],
          ['Memory', `${Math.round((r.memTotal ? r.memUsed / r.memTotal : 0) * 100)}%`, `${bytes(r.memUsed)} of ${bytes(r.memTotal)}`, r.history.map((h) => h.mem * 100), 'text-info'],
        ].map(([title, value, sub, series, cls]) => (
          <Card key={title as string}>
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">{title as string}</h2>
              <span className="text-2xl font-semibold tabular-nums">{value as string}</span>
            </div>
            <p className="faint text-xs">{sub as string}</p>
            <div className="mt-4">{r.available ? <Sparkline values={series as number[]} className={cls as string} height={110} /> : <Spinner label="Sampling…" />}</div>
            <p className="faint mt-1 text-xs">Last 6 minutes</p>
          </Card>
        ))}
      </div>

      <Card title="Running sessions" className="mt-5">
        {!live.length ? (
          <p className="muted text-sm">No agents are running.</p>
        ) : (
          <table className="table table-sm">
            <thead>
              <tr className="faint">
                <th>Session</th>
                <th>State</th>
                <th>CPU</th>
                <th>Memory</th>
                <th>Processes</th>
                <th>Running for</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {live.map((x) => {
                const st = r.perSession[x.id] ?? { cpu: 0, memory: 0, processes: 0 }
                const cpu = st.cpu / r.cores
                return (
                  <tr key={x.id} className="hover:bg-base-content/3">
                    <td>
                      <button className="link link-hover max-w-72 truncate text-left" onClick={() => openSession(x.id)}>{x.title}</button>
                    </td>
                    <td>{s.stalled.includes(x.id) ? <Badge tone="warning">Possibly stalled</Badge> : <SessionBadge status={x.status} />}</td>
                    <td>
                      <div className="flex items-center gap-2">
                        <Meter value={cpu / 100} /> <span className="tabular-nums">{Math.round(cpu)}%</span>
                      </div>
                    </td>
                    <td className="tabular-nums">{bytes(st.memory)}</td>
                    <td className="tabular-nums">{st.processes}</td>
                    <td className="font-mono text-xs">{duration(Date.now() - x.startedAt)}</td>
                    <td>
                      <button className="btn btn-ghost btn-xs" onClick={() => send({ type: 'stopSession', id: x.id })}>
                        <Square size={12} /> Stop
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="Limits" className="mt-5">
        <div className="divide-y divide-base-content/6">
          <SettingRow title="Concurrent agents" description="Tasks that may run at once. Extra tasks wait in the queue.">
            {range('maxConcurrent', 1, 8, 1, (n) => String(n))}
          </SettingRow>
          <SettingRow title="Build jobs per agent" description="Passed to agents as CARGO_BUILD_JOBS. 0 lets cargo use every core.">
            {range('buildJobs', 0, r.cores, 1, (n) => (n ? String(n) : 'Auto'))}
          </SettingRow>
          <SettingRow title="Run agents at low priority" description="Agents and the builds they start run below normal priority, so the desktop stays responsive.">
            <Toggle checked={v.lowPriorityAgents} onChange={(b) => commit('lowPriorityAgents', b)} />
          </SettingRow>
          <SettingRow title="Stall warning after" description="Warn when a working session produces no output for this long. 0 disables.">
            {range('stallMinutes', 0, 60, 1, (n) => (n ? `${n} min` : 'Off'))}
          </SettingRow>
          <SettingRow title="Session time limit" description="Stop sessions that run longer than this. 0 means no limit.">
            {range('maxSessionMinutes', 0, 480, 5, (n) => (n ? `${n} min` : 'None'))}
          </SettingRow>
          <SettingRow title="Budget per session" description="Passed to Claude Code as --max-budget-usd. 0 means no limit.">
            <label className="input input-sm w-32">
              $
              <input
                type="number"
                min={0}
                step={0.5}
                value={v.maxBudgetUsd}
                onChange={(e) => set('maxBudgetUsd', Number(e.target.value))}
                onBlur={(e) => commit('maxBudgetUsd', Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
          </SettingRow>
        </div>
      </Card>
    </div>
  )
}
