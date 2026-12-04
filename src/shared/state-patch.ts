// The engine's state reaches the window and the phones as patches: only what changed since the
// last one. Most parts go whole. The long lists (sessions, tasks, the timeline…) go as rows: those
// that changed, and the order of the ids when rows came, went or moved, except rows added at the
// end, which the page adds at the end. The first patch a page gets is the whole state.

import type { AppState } from './api'

/** The lists that go as rows. Each row has an `id`, unique in its list. */
const ROWS = ['sessions', 'tasks', 'segments', 'questions', 'activity', 'gitAudit'] as const
type RowKey = (typeof ROWS)[number]
type Row = { id: string | number }
type RowId = Row['id']

/** A patch as the page reads it. */
export type StatePatch = Partial<AppState> & { rows?: Partial<Record<RowKey, { changed: Row[]; order?: RowId[] }>> }

/** A list's changed rows. `added`: the ids of rows added at the end, which leave out the order. */
interface RowPatch {
  changed: string[]
  order: RowId[] | null
  added: RowId[]
}

/** A patch as the engine makes it: everything already JSON, so patches combine without parsing. */
export interface Patch {
  parts: Map<string, string>
  rows: Map<RowKey, RowPatch>
}

/** `later` added to `p`, as one patch. */
export function combine(p: Patch, later: Patch): Patch {
  const rows = new Map(p.rows)
  for (const [k, r] of later.rows) {
    const before = rows.get(k)
    rows.set(
      k,
      before
        ? { changed: [...before.changed, ...r.changed], order: r.order ?? (before.order && [...before.order, ...r.added]), added: [...before.added, ...r.added] }
        : r,
    )
  }
  return { parts: new Map([...p.parts, ...later.parts]), rows }
}

export function patchJson(p: Patch): string {
  const parts = [...p.parts].map(([k, v]) => `${JSON.stringify(k)}:${v}`)
  if (p.rows.size) {
    const rows = [...p.rows].map(([k, r]) => `${JSON.stringify(k)}:{"changed":[${r.changed.join(',')}]${r.order == null ? '' : `,"order":${JSON.stringify(r.order)}`}}`)
    parts.push(`"rows":{${rows.join(',')}}`)
  }
  return `{${parts.join(',')}}`
}

/** The state after `patch`. What it leaves alone stays the same objects, so what uses only those need not redo its work. */
export function applyPatch(s: AppState | null, patch: StatePatch): AppState {
  const { rows, ...parts } = patch
  const next = { ...s, ...parts } as AppState
  for (const [k, r] of Object.entries(rows ?? {}) as [RowKey, { changed: Row[]; order?: RowId[] }][]) {
    const old = (next[k] ?? []) as Row[]
    // A later row of the same id wins.
    const byId = new Map(old.map((x) => [x.id, x]))
    const added: Row[] = []
    for (const x of r.changed) {
      if (!byId.has(x.id)) added.push(x)
      byId.set(x.id, x)
    }
    const list = r.order ? r.order.flatMap((id) => byId.get(id) ?? []) : [...old.map((x) => byId.get(x.id)!), ...added.map((x) => byId.get(x.id)!)]
    ;(next as unknown as Record<RowKey, Row[]>)[k] = list
  }
  return next
}

/** Tells what changed in the state since the last call (engine side). */
export function stateDiff() {
  /** The JSON last sent for each part, and for each row of the lists with their order. */
  const sent = new Map<string, string>()
  const rows = new Map<RowKey, { json: Map<RowId, string>; ids: RowId[] }>()
  /** Timeline rows that were closed when sent: a timeline row only changes while open (closeSegment). */
  const closed = new Set<RowId>()
  /** GitHub's lists are most of the state. The engine replaces a list when it changes and never edits one in place, so the same lists make the same JSON. */
  let github: { refs: unknown[]; json: string } | null = null

  function githubJson(g: AppState['github']): string {
    const refs = Object.entries(g).flatMap(([id, r]) => [id, ...Object.entries(r).flat()])
    if (github && refs.length === github.refs.length && refs.every((x, i) => x === github!.refs[i])) return github.json
    const fields = (o: object) => Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [`${JSON.stringify(k)}:${JSON.stringify(v)}`]))
    github = { refs, json: `{${Object.entries(g).map(([id, r]) => `${JSON.stringify(id)}:{${fields(r).join(',')}}`).join(',')}}` }
    return github.json
  }

  /** The changed rows of a list, or null when its ids repeat (an activity line the database could not store has id 0). */
  function listRows(k: RowKey, list: Row[]): RowPatch | null {
    const had = rows.get(k)
    const known = had ?? { json: new Map<RowId, string>(), ids: [] }
    const ids = list.map((x) => x.id)
    // The ids up to `n` are as they were: no row before it came, went or moved.
    const kept = (n: number) => {
      for (let i = 0; i < n; i++) if (known.ids[i] !== ids[i]) return false
      return true
    }
    // A list sent whole until now gets its order as well.
    const sameOrder = had != null && ids.length === known.ids.length && kept(ids.length)
    const appended = had != null && !sameOrder && ids.length > known.ids.length && kept(known.ids.length)
    const fresh = appended ? ids.slice(known.ids.length) : ids
    if (!sameOrder && (new Set(fresh).size !== fresh.length || (appended && fresh.some((id) => known.json.has(id))))) return null
    const segments = k === 'segments'
    const changed: string[] = []
    for (const x of list) {
      const before = known.json.get(x.id)
      if (segments && before != null && closed.has(x.id)) continue
      const now = JSON.stringify(x)
      if (now === before) continue
      known.json.set(x.id, now)
      changed.push(now)
      if (segments && (x as { end?: number | null }).end != null) closed.add(x.id)
    }
    if (!sameOrder && !appended) {
      const keep = new Set(ids)
      for (const id of known.json.keys()) {
        if (keep.has(id)) continue
        known.json.delete(id)
        if (segments) closed.delete(id)
      }
    }
    rows.set(k, { json: known.json, ids })
    if (sameOrder && !changed.length) return { changed, order: null, added: [] }
    return { changed, order: sameOrder || appended ? null : ids, added: appended ? fresh : [] }
  }

  return {
    /** What changed since the last call, or null when nothing did. */
    next(state: AppState): Patch | null {
      const patch: Patch = { parts: new Map(), rows: new Map() }
      for (const [k, v] of Object.entries(state)) {
        const r = (ROWS as readonly string[]).includes(k) ? listRows(k as RowKey, v as Row[]) : null
        if (r) {
          sent.delete(k)
          if (r.changed.length || r.order) patch.rows.set(k as RowKey, r)
          continue
        }
        rows.delete(k as RowKey)
        const json = k === 'github' ? githubJson(v as AppState['github']) : JSON.stringify(v)
        if (sent.get(k) === json) continue
        sent.set(k, json)
        patch.parts.set(k, json)
      }
      return patch.parts.size || patch.rows.size ? patch : null
    },
    /** The whole state as of the last call, as JSON: the first patch for a page that connects. */
    all(): string {
      const parts = [...sent].map(([k, v]) => `${JSON.stringify(k)}:${v}`)
      for (const [k, r] of rows) parts.push(`${JSON.stringify(k)}:[${r.ids.map((id) => r.json.get(id)).join(',')}]`)
      return `{${parts.join(',')}}`
    },
  }
}
