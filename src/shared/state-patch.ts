// The engine's state reaches the window and the phones as patches: only the top-level parts that
// changed since the last one, whole. The timeline (`segments`) gains thousands of rows a day and one
// with every tool call, so it goes as rows instead: new ones, those still open last time, and the
// ids of those deleted. The first patch a page gets is the whole state.

import type { AppState } from './api'
import type { Id, Segment } from './model'

/** A patch as the page reads it. */
export type StatePatch = Partial<AppState> & { segmentChanges?: { rows: Segment[]; gone: Id[] } }

/** A patch as the engine makes it: each part already JSON, so patches combine without parsing. */
export interface Patch {
  parts: Map<string, string>
  rows: string[]
  gone: Id[]
}

/** `later` added to `p`, as one patch. */
export function combine(p: Patch, later: Patch): Patch {
  return { parts: new Map([...p.parts, ...later.parts]), rows: [...p.rows, ...later.rows], gone: [...p.gone, ...later.gone] }
}

export function patchJson(p: Patch): string {
  const parts = [...p.parts].map(([k, v]) => `${JSON.stringify(k)}:${v}`)
  if (p.rows.length || p.gone.length) parts.push(`"segmentChanges":{"rows":[${p.rows.join(',')}],"gone":${JSON.stringify(p.gone)}}`)
  return `{${parts.join(',')}}`
}

/** The state after `patch`. Parts it leaves out stay the same objects, so what uses only those need not redo its work. */
export function applyPatch(s: AppState | null, patch: StatePatch): AppState {
  const { segmentChanges, ...parts } = patch
  const next = { ...s, ...parts } as AppState
  if (segmentChanges) {
    // A later row of the same id wins; a row deleted since is left out.
    const rows = new Map(segmentChanges.rows.map((g) => [g.id, g]))
    const gone = new Set(segmentChanges.gone)
    for (const id of gone) rows.delete(id)
    const merged: Segment[] = []
    for (const g of next.segments ?? []) {
      if (gone.has(g.id)) continue
      merged.push(rows.get(g.id) ?? g)
      rows.delete(g.id)
    }
    next.segments = [...merged, ...rows.values()]
  }
  return next
}

/** Tells what changed in the state since the last call (engine side). */
export function stateDiff() {
  /** The JSON last sent for each top-level part but the timeline, and for each timeline row. */
  const sent = new Map<string, string>()
  const rows = new Map<Id, string>()
  /** Timeline rows still open when last sent: a row only changes while open (closeSegment). */
  let open = new Set<Id>()

  return {
    /** What changed since the last call, or null when nothing did. */
    next(state: AppState): Patch | null {
      const parts = new Map<string, string>()
      for (const [k, v] of Object.entries(state)) {
        if (k === 'segments') continue
        const json = JSON.stringify(v)
        if (sent.get(k) === json) continue
        sent.set(k, json)
        parts.set(k, json)
      }
      const changed: string[] = []
      const ids = new Set<Id>()
      const nowOpen = new Set<Id>()
      for (const g of state.segments) {
        ids.add(g.id)
        if (g.end == null) nowOpen.add(g.id)
        if (rows.has(g.id) && !open.has(g.id)) continue
        const json = JSON.stringify(g)
        if (rows.get(g.id) === json) continue
        rows.set(g.id, json)
        changed.push(json)
      }
      open = nowOpen
      const gone = [...rows.keys()].filter((id) => !ids.has(id))
      for (const id of gone) rows.delete(id)
      return parts.size || changed.length || gone.length ? { parts, rows: changed, gone } : null
    },
    /** The whole state as of the last call, as JSON: the first patch for a page that connects. */
    all(): string {
      const parts = [...sent].map(([k, v]) => `${JSON.stringify(k)}:${v}`)
      return `{${[...parts, `"segments":[${[...rows.values()].join(',')}]`].join(',')}}`
    },
  }
}
