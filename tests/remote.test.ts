import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { allowed, createRemote, type RemoteHost } from '../src/main/remote'
import type { AppState, Command } from '../src/shared/api'
import type { TranscriptEntry } from '../src/shared/model'

describe('phone access: who may connect', () => {
  const local = { host: 'localhost:4747' }
  it('serves this computer and its tailnet name, and nothing else', () => {
    expect(allowed('GET', local)).toBe(true)
    expect(allowed('GET', { host: '127.0.0.1:4747' })).toBe(true)
    expect(allowed('GET', { host: '127.0.0.1:4747', 'x-forwarded-host': 'pc.tail1234.ts.net' })).toBe(true)
    // A hostile DNS name that resolves to 127.0.0.1.
    expect(allowed('GET', { host: 'evil.example:4747' })).toBe(false)
    expect(allowed('GET', { host: 'ts.net.evil.example' })).toBe(false)
  })
  it('takes commands only from its own page', () => {
    expect(allowed('POST', { ...local, origin: 'http://localhost:4747' })).toBe(true)
    expect(allowed('POST', { host: '127.0.0.1:4747', 'x-forwarded-host': 'pc.tail1234.ts.net', origin: 'https://pc.tail1234.ts.net' })).toBe(true)
    expect(allowed('POST', local)).toBe(false)
    expect(allowed('POST', { ...local, origin: 'https://evil.example' })).toBe(false)
    expect(allowed('POST', { ...local, origin: 'http://localhost:4747', 'sec-fetch-site': 'cross-site' })).toBe(false)
    expect(allowed('GET', { ...local, 'sec-fetch-site': 'cross-site' })).toBe(false)
  })
})

describe('phone access: server', () => {
  let remote: ReturnType<typeof createRemote> | null = null
  afterEach(() => remote?.close())

  async function start() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-remote-'))
    fs.writeFileSync(path.join(dir, 'index.html'), '<title>Craft Pilot</title>')
    fs.writeFileSync(path.join(dir, '..', 'cp-remote-secret.json'), '{}')
    const commands: Command[] = []
    const entry = { id: 1, sessionId: 's1', text: 'hello' } as unknown as TranscriptEntry
    const host = {
      state: { tasks: [], stalled: ['a'] } as unknown as AppState,
      command: (c: Command) => void commands.push(c),
      transcript: (id: string) => (id === 's1' ? [entry] : []),
      githubRepos: async () => [],
      pushKey: () => 'the-key',
      pushSubscribe: (sub: unknown) => {
        if (!(sub as { endpoint?: string } | null)?.endpoint) throw new Error('Not a push subscription')
      },
    } satisfies RemoteHost
    remote = createRemote(host, dir)
    const origin = `http://localhost:${await remote.listen(0)}`
    return { origin, host, commands, entry, remote }
  }

  /** Reads server-sent events as [name, parsed data] pairs. */
  async function* events(url: string, signal: AbortSignal) {
    const res = await fetch(url, { signal })
    let buf = ''
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
      buf += chunk
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const m = /^event: (\w+)\ndata: (.*)$/s.exec(buf.slice(0, i))
        buf = buf.slice(i + 2)
        if (m) yield [m[1], JSON.parse(m[2])] as [string, unknown]
      }
    }
  }

  it('serves the UI, but no file outside its folder', async () => {
    const { origin } = await start()
    expect(await (await fetch(origin)).text()).toContain('Craft Pilot')
    expect((await fetch(`${origin}/..%2fcp-remote-secret.json`)).status).toBe(404)
    expect((await fetch(`${origin}/%2e%2e%5ccp-remote-secret.json`)).status).toBe(404)
    expect((await fetch(`${origin}/missing.js`)).status).toBe(404)
  })

  it('runs commands from its own page and refuses other sites', async () => {
    const { origin, commands, entry } = await start()
    const post = (from: string, body: unknown) => fetch(`${origin}/api/command`, { method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await post(origin, { type: 'setSchedulerPaused', paused: true })).status).toBe(204)
    expect((await post('https://evil.example', { type: 'setSchedulerPaused', paused: false })).status).toBe(403)
    expect((await post(origin, { nope: 1 })).status).toBe(400)
    expect(commands).toEqual([{ type: 'setSchedulerPaused', paused: true }])
    expect(await (await fetch(`${origin}/api/transcript?id=s1`)).json()).toEqual([entry])
    // Phone notifications: the key to subscribe with, and a refused subscription is an error, not a crash.
    expect(await (await fetch(`${origin}/api/push`)).json()).toEqual({ key: 'the-key' })
    const subscribe = (subscription: unknown) => fetch(`${origin}/api/push`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ subscription }) })
    expect((await subscribe({ endpoint: 'https://web.push.apple.com/x' })).status).toBe(204)
    expect((await subscribe({})).status).toBe(400)
  })

  it('streams the whole state first, then only the parts that changed', async () => {
    const { origin, host, entry, remote } = await start()
    const abort = new AbortController()
    const stream = events(`${origin}/events`, abort.signal)
    expect((await stream.next()).value).toEqual(['state', { tasks: [], stalled: ['a'] }])
    host.state.stalled = ['a', 'b']
    remote.push()
    expect((await stream.next()).value).toEqual(['state', { stalled: ['a', 'b'] }])
    remote.transcript(entry)
    expect((await stream.next()).value).toEqual(['transcript', entry])
    abort.abort()
  })
})
