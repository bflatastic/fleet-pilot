import { describe, expect, it } from 'vitest'

import type { AppState } from '../src/shared/api'
import type { Segment } from '../src/shared/model'
import { applyPatch, combine, patchJson, stateDiff, type StatePatch } from '../src/shared/state-patch'

const seg = (id: number, end: number | null = null, label = 'Working'): Segment => ({ id, sessionId: 's', taskId: null, label, state: 'running', start: id, end })
const session = (id: string, cost = 0) => ({ id, costUsd: cost })
const state = (segments: Segment[], sessions = [session('a'), session('b')]) => ({ stalled: [], segments, sessions }) as unknown as AppState
const read = (json: string) => JSON.parse(json) as StatePatch
/** What a page holds after its first patch. */
const page = (diff: ReturnType<typeof stateDiff>, s: AppState) => {
  diff.next(s)
  return applyPatch(null, read(diff.all()))
}

describe('state patches', () => {
  it('send only what changed: parts whole, list rows one by one', () => {
    const diff = stateDiff()
    const s = state([seg(1, 5), seg(2)])
    expect(diff.next(s)).not.toBeNull()
    expect(diff.next(s)).toBeNull()
    // One session's cost changes: only that row goes, and no order since none came or went.
    s.sessions[1]!.costUsd = 2
    expect(read(patchJson(diff.next(s)!))).toEqual({ rows: { sessions: { changed: [session('b', 2)] } } })
    // The open timeline row closes and a new one opens at the end: the closed one is not sent
    // again, and rows added at the end need no order.
    s.segments[1]!.end = 9
    s.segments.push(seg(3))
    expect(read(patchJson(diff.next(s)!))).toEqual({ rows: { segments: { changed: [seg(2, 9), seg(3)] } } })
    // A new session at the top, one deleted, and a whole part.
    s.sessions = [session('c'), s.sessions[1]!] as AppState['sessions']
    s.stalled = ['c']
    expect(read(patchJson(diff.next(s)!))).toEqual({ stalled: ['c'], rows: { sessions: { changed: [session('c')], order: ['c', 'b'] } } })
    expect(JSON.parse(diff.all())).toEqual(JSON.parse(JSON.stringify(s)))
  })

  it('rebuild the same state on the page, keeping rows and parts that did not change', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    let p = page(diff, s)
    const [, b] = p.sessions
    const stalled = p.stalled
    s.sessions[0]!.costUsd = 1
    s.segments[0]!.end = 4
    s.segments.push(seg(2))
    p = applyPatch(p, read(patchJson(diff.next(s)!)))
    expect(p).toEqual(s)
    expect(p.sessions[1]).toBe(b)
    expect(p.stalled).toBe(stalled)
  })

  it('combine into one patch: the later row and order win', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    const p = page(diff, s)
    s.sessions.push(session('c') as AppState['sessions'][number])
    s.stalled = ['a']
    const a = diff.next(s)!
    s.sessions = s.sessions.filter((x) => x.id !== 'a')
    s.sessions[0]!.costUsd = 3
    s.stalled = ['b']
    const b = diff.next(s)!
    expect(applyPatch(p, read(patchJson(combine(a, b))))).toEqual(s)
  })

  it('combine a new order with rows added at the end after it', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    const p = page(diff, s)
    s.sessions = [session('c'), ...s.sessions] as AppState['sessions']
    const a = diff.next(s)!
    s.sessions.push(session('d') as AppState['sessions'][number])
    const b = diff.next(s)!
    expect(b.rows.get('sessions')?.order).toBeNull()
    expect(applyPatch(p, read(patchJson(combine(a, b))))).toEqual(s)
  })

  it('keep the lists apart: a task with the id of a closed timeline row still goes', () => {
    const diff = stateDiff()
    const s = { ...state([seg(7, 3)]), tasks: [{ id: 7, title: 'a' }] } as unknown as AppState
    const p = page(diff, s)
    s.tasks[0]!.title = 'b'
    expect(applyPatch(p, read(patchJson(diff.next(s)!)))).toEqual(s)
  })

  it('send GitHub again when a list of it is replaced or its status changes', () => {
    const diff = stateDiff()
    const s = { ...state([]), github: { 1: { issues: [{ number: 1 }], prs: [], loading: false, error: null, fetchedAt: 1 } } } as unknown as AppState
    diff.next(s)
    const g = s.github[1]!
    g.loading = true
    expect(read(patchJson(diff.next(s)!)).github).toEqual(s.github)
    g.issues = [...g.issues, { number: 2 }] as typeof g.issues
    expect(read(patchJson(diff.next(s)!)).github?.[1]?.issues).toHaveLength(2)
    expect(diff.next(s)).toBeNull()
  })

  it('send a list whole while its ids repeat', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    let p = page(diff, s)
    s.sessions = [session('a'), session('a', 1)] as AppState['sessions']
    expect(read(patchJson(diff.next(s)!))).toEqual({ sessions: s.sessions })
    p = applyPatch(p, read(patchJson({ parts: new Map([['sessions', JSON.stringify(s.sessions)]]), rows: new Map() })))
    s.sessions = [session('d')] as AppState['sessions']
    p = applyPatch(p, read(patchJson(diff.next(s)!)))
    expect(p).toEqual(s)
  })
})
