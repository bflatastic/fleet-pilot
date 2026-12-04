// What screens work out from the state. Pure, so they run in `useMemo` over the parts they read.

import type { AppState } from '@shared/api'
import type { Question, Session, Task, TranscriptEntry } from '@shared/model'
import { isLive, SESSION_STATUS_LABEL } from '@shared/model'

import { SESSION_TONE, type Tone } from './theme'

/** Everything that waits on the developer: tasks to approve first, then questions, newest first. */
export type Decision = { kind: 'task'; task: Task } | { kind: 'question'; q: Question }
export const decisions = (s: Pick<AppState, 'questions' | 'tasks'>): Decision[] => [
  ...s.tasks.filter((t) => t.status === 'draft').map((task) => ({ kind: 'task' as const, task })),
  ...s.questions.filter((q) => q.status === 'pending').map((q) => ({ kind: 'question' as const, q })),
]

/** A session's status as the desktop shows it: stopping and stalled win over what the agent last said. */
export function sessionLook(x: Session, stopping: boolean, stalled: boolean): { tone: Tone; label: string } {
  if (stopping) return { tone: 'ghost', label: 'Stopping…' }
  if (stalled) return { tone: 'warning', label: 'Stalled?' }
  return { tone: SESSION_TONE[x.status], label: SESSION_STATUS_LABEL[x.status] }
}

/** Pinned first, then the ones at work, then the most recently active. */
export const sessionOrder = (a: Session, b: Session) => Number(b.pinned) - Number(a.pinned) || Number(isLive(b.status)) - Number(isLive(a.status)) || b.lastActivity - a.lastActivity

// ----- conversations (as src/renderer/src/pages/Sessions.tsx lays them out) ------------------

const isTool = (e: TranscriptEntry) => e.kind === 'tool_use' || e.kind === 'tool_result'

/** A conversation line: one entry, or a run of tool calls shown as one summary. */
export type Line = { id: string; entry: TranscriptEntry; tools?: undefined } | { id: string; entry?: undefined; tools: TranscriptEntry[] }

/** Runs of tool calls and results become one line; other entries stay as they are. */
export function lines(list: TranscriptEntry[]): Line[] {
  const out: Line[] = []
  for (const e of list) {
    const last = out.at(-1)
    if (isTool(e) && last?.tools) last.tools.push(e)
    else out.push(isTool(e) ? { id: `t${e.id}`, tools: [e] } : { id: `e${e.id}`, entry: e })
  }
  return out
}

const TOOL_VERBS: [RegExp, string, string][] = [
  [/^(Bash|PowerShell)$/, 'ran', 'command'],
  [/^Read$/, 'read', 'file'],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, 'edited', 'file'],
  [/^(Grep|Glob)$/, 'searched', 'time'],
  [/^(WebFetch|WebSearch)$/, 'looked up', 'page'],
  [/^(Task|Agent)$/, 'started', 'subagent'],
]

/** "Ran 3 commands, read 2 files", in the order each kind first appears. */
export function summarizeTools(calls: TranscriptEntry[]): string {
  const counts = new Map<string, [number, string]>()
  for (const e of calls) {
    const name = e.tool ?? e.text.split(':')[0]!
    const [, verb, noun] = TOOL_VERBS.find(([re]) => re.test(name)) ?? [null, 'used', 'tool']
    const k = `${verb} ${noun}`
    counts.set(k, [(counts.get(k)?.[0] ?? 0) + 1, verb])
  }
  const text = [...counts].map(([k, [n, verb]]) => `${verb} ${n} ${k.slice(verb.length + 1)}${n === 1 ? '' : 's'}`).join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
