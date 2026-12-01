// CPU / memory sampling. System totals come from `os`; per-session numbers sum each Claude Code
// process tree (shells, cargo, rustc, tests), read with one CIM query on Windows and `ps` elsewhere.

import os from 'node:os'

import type { ProcStat } from '../../shared/api'
import { exec } from './git'

export interface Sample {
  cpu: number
  memUsed: number
  memTotal: number
  cores: number
  perRoot: Map<number, ProcStat>
}

export type ProcInfo = [pid: number, parent: number | null, cpu: number, memory: number]

/** Sums `[pid, parent, cpu, mem]` over `root` and all descendants; survives pid cycles. */
export function treeStat(procs: ProcInfo[], root: number): ProcStat {
  const children = new Map<number, ProcInfo[]>()
  for (const p of procs) if (p[1] != null) children.set(p[1], [...(children.get(p[1]) ?? []), p])
  const stat: ProcStat = { cpu: 0, memory: 0, processes: 0 }
  const seen = new Set<number>()
  const stack = procs.filter((p) => p[0] === root)
  while (stack.length) {
    const [pid, , cpu, mem] = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    stat.cpu += cpu
    stat.memory += mem
    stat.processes++
    stack.push(...(children.get(pid) ?? []))
  }
  return stat
}

/**
 * `ps -A -o pid=,ppid=,pcpu=,rss=` output as processes, memory in bytes (`rss` is in KiB).
 * shortcut: Linux's `pcpu` averages over a process's whole life, not the last few seconds; read
 * /proc/<pid>/stat between samples if the per-session CPU on Linux needs to be exact.
 */
export const parsePs = (out: string): ProcInfo[] =>
  out
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((p) => p.length === 4 && p.every(Number.isFinite))
    .map(([pid, parent, cpu, kb]) => [pid!, parent || null, cpu!, kb! * 1024])

/** All processes with CPU% (of one core) and memory in use. */
async function processTable(): Promise<ProcInfo[]> {
  if (process.platform !== 'win32') return parsePs((await exec('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,rss='], process.cwd())).stdout)
  const script =
    'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -gt 0 } | ' +
    'ForEach-Object { "$($_.IDProcess),$($_.CreatingProcessID),$($_.PercentProcessorTime),$($_.WorkingSetPrivate)" }'
  const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], process.cwd())
  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.split(',').map(Number))
    .filter((p) => p.length === 4 && p.every(Number.isFinite))
    .map(([pid, parent, cpu, mem]) => [pid, parent || null, cpu, mem])
}

export class Monitor {
  private last = this.cpuTimes()

  private cpuTimes() {
    return os.cpus().map((c) => ({ idle: c.times.idle, total: Object.values(c.times).reduce((a, b) => a + b, 0) }))
  }

  /** Call every few seconds; CPU is measured between consecutive calls. */
  async sample(roots: number[]): Promise<Sample> {
    const cur = this.cpuTimes()
    let idle = 0
    let total = 0
    cur.forEach((c, i) => {
      idle += c.idle - (this.last[i]?.idle ?? 0)
      total += c.total - (this.last[i]?.total ?? 0)
    })
    this.last = cur
    const perRoot = new Map<number, ProcStat>()
    if (roots.length) {
      const table = await processTable().catch(() => [])
      for (const r of roots) perRoot.set(r, treeStat(table, r))
    }
    return {
      cpu: total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0,
      memUsed: os.totalmem() - os.freemem(),
      memTotal: os.totalmem(),
      cores: Math.max(1, os.cpus().length),
      perRoot,
    }
  }
}
