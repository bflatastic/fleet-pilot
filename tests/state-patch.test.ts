import { describe, expect, it } from 'vitest'

import type { AppState } from '../src/shared/api'
import type { Segment } from '../src/shared/model'
import { applyPatch, combine, patchJson, stateDiff, type StatePatch } from '../src/shared/state-patch'

const seg = (id: number, end: number | null = null, label = 'Working'): Segment => ({ id, sessionId: 's', taskId: null, label, state: 'running', start: id, end })
const state = (segments: Segment[], tasks: unknown[] = []) => ({ tasks, stalled: [], segments }) as unknown as AppState
const read = (json: string) => JSON.parse(json) as StatePatch

describe('state patches', () => {
  it('send only what changed, and timeline rows one by one', () => {
    const diff = stateDiff()
    const s = state([seg(1, 5), seg(2)])
    const first = diff.next(s)!
    expect(read(patchJson(first))).toEqual({ tasks: [], stalled: [], segmentChanges: { rows: [seg(1, 5), seg(2)], gone: [] } })
    expect(diff.next(s)).toBeNull()
    // The open row closes, a new one opens: the closed one is not sent again.
    s.segments[1]!.end = 9
    s.segments.push(seg(3))
    expect(read(patchJson(diff.next(s)!))).toEqual({ segmentChanges: { rows: [seg(2, 9), seg(3)], gone: [] } })
    s.tasks = [{ id: 7 }] as AppState['tasks']
    s.segments = s.segments.filter((g) => g.id !== 1)
    expect(read(patchJson(diff.next(s)!))).toEqual({ tasks: [{ id: 7 }], segmentChanges: { rows: [], gone: [1] } })
    expect(JSON.parse(diff.all())).toEqual({ tasks: [{ id: 7 }], stalled: [], segments: [seg(2, 9), seg(3)] })
  })

  it('rebuild the same state on the page, keeping parts that did not change', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    let page = applyPatch(null, JSON.parse((diff.next(s), diff.all())) as StatePatch)
    const tasks = page.tasks
    s.segments[0]!.end = 4
    s.segments.push(seg(2))
    s.stalled = ['x']
    page = applyPatch(page, read(patchJson(diff.next(s)!)))
    expect(page).toEqual(s)
    expect(page.tasks).toBe(tasks)
  })

  it('combine into one patch, the later part winning and a deleted row left out', () => {
    const diff = stateDiff()
    const s = state([seg(1)])
    const page = applyPatch(null, JSON.parse((diff.next(s), diff.all())) as StatePatch)
    s.segments.push(seg(2))
    s.stalled = ['a']
    const a = diff.next(s)!
    s.segments = s.segments.filter((g) => g.id !== 2)
    s.segments[0]!.label = 'Reading'
    s.stalled = ['b']
    const b = diff.next(s)!
    expect(applyPatch(page, read(patchJson(combine(a, b))))).toEqual(s)
  })
})
