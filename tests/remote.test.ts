import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { allowed, createRemote, followTailnet, type Desktop, type RemoteHost, type Tailnet } from '../src/main/remote'
import { Terminals } from '../src/main/engine/terminal'
import type { AppState, Command, TerminalEvent, TerminalInfo } from '../src/shared/api'
import { pairingLink, parsePairingLink } from '../src/shared/api'
import type { Settings, TranscriptEntry } from '../src/shared/model'
import { stateDiff } from '../src/shared/state-patch'

describe('phone access: the tailnet address', () => {
  afterEach(() => vi.useRealTimers())
  const none: Tailnet = { url: null, served: false, enableUrl: null }
  const found: Tailnet = { url: 'https://pc.tail1234.ts.net', served: true, enableUrl: null }

  it('looks again until Tailscale is up, then stops', async () => {
    vi.useFakeTimers()
    const answers = [none, none, found]
    const lookup = vi.fn(async () => answers.shift()!)
    const used: Tailnet[] = []
    expect(await followTailnet(lookup, (t) => used.push(t), () => true, 1000)).toBe(none)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(lookup).toHaveBeenCalledTimes(3)
    expect(used.map((t) => t.url)).toEqual([null, null, found.url])
  })

  it('stops looking once phone access is off or started again', async () => {
    vi.useFakeTimers()
    let wanted = true
    const lookup = vi.fn(async () => none)
    const used: Tailnet[] = []
    await followTailnet(lookup, (t) => used.push(t), () => wanted, 1000)
    wanted = false
    await vi.advanceTimersByTimeAsync(5000)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(used).toHaveLength(1)
  })
})

describe('phone access: the pairing QR code', () => {
  it('reads back the address and code the computer put in it, and nothing else', () => {
    const url = 'https://my-pc.tail1234.ts.net'
    expect(parsePairingLink(pairingLink(url, '012345'))).toEqual({ url, code: '012345' })
    for (const other of ['https://example.com/?url=x&code=123456', 'fleetpilot://pair?url=x&code=12345', 'fleetpilot://other?url=x&code=123456', 'fleetpilot://pair?code=123456', 'not a url'])
      expect(parsePairingLink(other)).toBeNull()
  })
})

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

const STORED = `${'5c'.repeat(16)}.png`
const STORED_FILE = `${'6d'.repeat(16)}-page.html`

describe('phone access: server', () => {
  let remote: ReturnType<typeof createRemote> | null = null
  const shells: Terminals[] = []
  afterEach(() => {
    shells.splice(0).forEach((t) => t.closeAll())
    return remote?.close()
  })

  async function start(desktop?: Desktop) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-remote-'))
    fs.writeFileSync(path.join(dir, 'index.html'), '<title>Fleet Pilot</title>')
    fs.writeFileSync(path.join(dir, '..', 'cp-remote-secret.json'), '{}')
    const commands: Command[] = []
    const entry = { id: 1, sessionId: 's1', text: 'hello' } as unknown as TranscriptEntry
    const terminals = Object.assign(new Terminals((e) => terminals.onEvent(e)), { onEvent: (_e: TerminalEvent) => {} })
    const diff = stateDiff()
    const pushed: [string, string | null][] = []
    const host = {
      state: { tasks: [], stalled: ['a'], segments: [], devices: [{ id: 'd1' }] } as unknown as AppState,
      stateJson: () => {
        diff.next(host.state)
        return diff.all()
      },
      command: (c: Command) => void commands.push(c),
      transcript: (id: string) => (id === 's1' ? [entry] : []),
      githubRepos: async () => [],
      attach: (a: { mime: string; data: string; name?: string }) => {
        const stored = a.name ? STORED_FILE : STORED
        if (!a.name && a.mime !== 'image/png') throw new Error('Not an image')
        fs.writeFileSync(path.join(dir, '..', stored), Buffer.from(a.data, 'base64'))
        return stored
      },
      attachment: (name: string) => (name === STORED || name === STORED_FILE ? path.join(dir, '..', name) : null),
      pushKey: () => 'the-key',
      pushSubscribe: (sub: unknown) => {
        if (!(sub as { endpoint?: string } | null)?.endpoint) throw new Error('Not a push subscription')
      },
      changes: async (session: string, scope: string) => ({ against: `${session}/${scope}`, diff: '', truncated: false }),
      prDiff: async (repoId: number, number: number) => ({ against: `pr ${repoId}/${number}`, diff: '', truncated: false }),
      search: (query: string) => [{ session: 's1', entry: 1, at: 0, mine: true, snippet: query }],
      // Real shells, started in the served folder.
      openTerminal: (session: string, place: string, cols: number, rows: number) => terminals.open(`${session}:${place}`, dir, cols, rows),
      terminals,
      pair: (code: string) => (code === '123456' ? { token: 'app-token', id: 'd1' } : null),
      device: (token: string): string | null => (token === 'app-token' && host.state.devices.length ? 'd1' : null),
      devicePush: (device: string, token: string | null) => void pushed.push([device, token]),
    } satisfies RemoteHost
    const made = createRemote(host, dir, desktop)
    shells.push(terminals)
    terminals.onEvent = (e) => void made.terminal(e)
    remote = made
    const origin = `http://localhost:${await remote.listen(0)}`
    return { origin, host, commands, entry, remote, diff, pushed }
  }

  /** Reads server-sent events as [name, parsed data] pairs. */
  async function* events(url: string, signal: AbortSignal, headers: Record<string, string> = {}) {
    const res = await fetch(url, { signal, headers })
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
    expect(await (await fetch(origin)).text()).toContain('Fleet Pilot')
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
    expect(await (await fetch(`${origin}/api/search?q=${encodeURIComponent('50% done')}`)).json()).toEqual([{ session: 's1', entry: 1, at: 0, mine: true, snippet: '50% done' }])
    expect(await (await fetch(`${origin}/api/prDiff?repo=2&number=17`)).json()).toMatchObject({ against: 'pr 2/17' })
    // A session's changes; any scope but "uncommitted" means all of them.
    expect(await (await fetch(`${origin}/api/changes?session=s1&scope=uncommitted`)).json()).toMatchObject({ against: 's1/uncommitted' })
    expect(await (await fetch(`${origin}/api/changes?session=s1&scope=x`)).json()).toMatchObject({ against: 's1/all' })
    // Phone notifications: the key to subscribe with, and a refused subscription is an error, not a crash.
    expect(await (await fetch(`${origin}/api/push`)).json()).toEqual({ key: 'the-key' })
    const subscribe = (subscription: unknown) => fetch(`${origin}/api/push`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ subscription }) })
    expect((await subscribe({ endpoint: 'https://web.push.apple.com/x' })).status).toBe(204)
    expect((await subscribe({})).status).toBe(400)
  })

  it('pairs the iPhone app with the code from Settings, then takes its commands by its token', async () => {
    const { origin, host, commands, remote, diff, pushed } = await start()
    // The app is no browser: it sends no Origin.
    const app = (path: string, body: unknown, token?: string) =>
      fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
    const pause = { type: 'setSchedulerPaused', paused: true }
    expect((await app('/api/command', pause)).status).toBe(403)
    expect((await app('/api/pair', { code: '000000', name: 'iPhone' })).status).toBe(403)
    // Another site can't pair: a browser says where it comes from.
    expect((await fetch(`${origin}/api/pair`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ code: '123456' }) })).status).toBe(403)
    const paired = (await (await app('/api/pair', { code: '123456', name: 'iPhone' })).json()) as { token: string; id: string }
    expect(paired).toEqual({ token: 'app-token', id: 'd1' })
    const { token } = paired
    expect((await app('/api/command', pause, token)).status).toBe(204)
    expect((await app('/api/command', pause, 'guessed')).status).toBe(401)
    // Only the computer shows a pairing code.
    expect((await app('/api/command', { type: 'startPairing' }, token)).status).toBe(403)
    expect(commands).toEqual([pause])
    expect((await app('/api/push', { expoToken: 'ExponentPushToken[abc]' }, token)).status).toBe(204)
    expect((await app('/api/push', { on: false }, token)).status).toBe(204)
    expect(pushed).toEqual([['d1', 'ExponentPushToken[abc]'], ['d1', null]])

    // Removed in Settings: its stream ends with the next update, and its token stops working.
    const abort = new AbortController()
    const stream = events(`${origin}/events`, abort.signal, { authorization: `Bearer ${token}` })
    expect((await stream.next()).value).toMatchObject(['state', { stalled: ['a'] }])
    host.state.devices = []
    remote.push(diff.next(host.state)!)
    expect((await stream.next()).done).toBe(true)
    expect((await app('/api/command', pause, token)).status).toBe(401)
  })

  it('stores an attached image and serves it back, and nothing under another name', async () => {
    const { origin } = await start()
    const attach = (image: unknown) => fetch(`${origin}/api/attach`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(image) })
    // Larger than a command may be.
    const data = Buffer.alloc(1_500_000, 7).toString('base64')
    const stored = await attach({ mime: 'image/png', data })
    expect(await stored.json()).toEqual({ name: STORED })
    const image = await fetch(`${origin}/attachments/${STORED}`)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await image.arrayBuffer()).toString('base64')).toBe(data)
    expect((await attach({ mime: 'text/html', data })).status).toBe(400)
    expect((await fetch(`${origin}/attachments/..%2fcp-remote-secret.json`)).status).toBe(404)
    expect((await fetch(`${origin}/attachments/missing.png`)).status).toBe(404)
  })

  it('serves an attached file as a download, never as a page of this site', async () => {
    const { origin } = await start()
    const page = Buffer.from('<script>fetch("/api/command")</script>').toString('base64')
    const stored = await fetch(`${origin}/api/attach`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ mime: 'text/html', data: page, name: 'page.html' }) })
    expect(await stored.json()).toEqual({ name: STORED_FILE })
    const file = await fetch(`${origin}/attachments/${STORED_FILE}`)
    expect(file.headers.get('content-type')).toBe('application/octet-stream')
    expect(file.headers.get('content-disposition')).toBe('attachment; filename="page.html"')
    expect(file.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await file.arrayBuffer()).toString('base64')).toBe(page)
  })

  it('gives the phone a terminal only when the computer allowed it', async () => {
    const { origin, host, commands } = await start()
    const post = (path: string, body: unknown) => fetch(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const terminal = (body: unknown) => post('/api/terminal', body)
    host.state.settings = { remoteTerminal: false } as Settings
    expect((await terminal({ op: 'open', session: 's1', place: 'task', cols: 80, rows: 24 })).status).toBe(403)
    // The phone cannot allow it for itself: the rest of a settings change still goes through.
    await post('/api/command', { type: 'updateSettings', settings: { remoteTerminal: true, theme: 'light' } })
    expect(commands).toEqual([{ type: 'updateSettings', settings: { theme: 'light' } }])

    host.state.settings.remoteTerminal = true
    const abort = new AbortController()
    const stream = events(`${origin}/events`, abort.signal)
    await stream.next()
    const opened = (await (await terminal({ op: 'open', session: 's1', place: 'task', cols: 80, rows: 24 })).json()) as TerminalInfo
    expect(opened).toMatchObject({ id: 's1:task', end: 0 })
    // What is typed reaches a real shell, and its answer comes back: 40+2 is only in the output.
    const sum = process.platform === 'win32' ? 'echo ("cp-term-" + (40+2))' : 'echo cp-term-$((40+2))'
    expect((await terminal({ op: 'write', id: opened.id, data: `${sum}\r` })).status).toBe(204)
    let printed = ''
    while (!printed.includes('cp-term-42')) {
      const [name, e] = (await stream.next()).value as [string, TerminalEvent]
      if (name === 'terminal' && e.id === opened.id) printed += e.data ?? ''
    }
    // A page that opens it later gets what was printed, and where the news starts.
    const again = (await (await terminal({ op: 'open', session: 's1', place: 'task', cols: 100, rows: 30 })).json()) as TerminalInfo
    expect(again.output).toContain('cp-term-42')
    expect(again.end).toBeGreaterThanOrEqual(printed.length)
    expect((await terminal({ op: 'close', id: opened.id })).status).toBe(204)
    for (let ended = false; !ended; ) {
      const [name, e] = (await stream.next()).value as [string, TerminalEvent]
      ended = name === 'terminal' && e.exit === true
    }
    expect((await terminal({ op: 'dance', id: opened.id })).status).toBe(400)
    abort.abort()
  }, 30_000)

  it('streams the whole state first, then only the parts that changed', async () => {
    const { origin, host, entry, remote, diff } = await start()
    const abort = new AbortController()
    const stream = events(`${origin}/events`, abort.signal)
    expect((await stream.next()).value).toEqual(['state', { tasks: [], stalled: ['a'], segments: [], devices: [{ id: 'd1' }] }])
    host.state.stalled = ['a', 'b']
    remote.push(diff.next(host.state)!)
    expect((await stream.next()).value).toEqual(['state', { stalled: ['a', 'b'] }])
    // Changes within the second after an update go together in the next one.
    host.state.stalled = []
    remote.push(diff.next(host.state)!)
    host.state.tasks = [{ id: 1 }] as AppState['tasks']
    remote.push(diff.next(host.state)!)
    expect((await stream.next()).value).toEqual(['state', { stalled: [], rows: { tasks: { changed: [{ id: 1 }] } } }])
    remote.transcript(entry)
    expect((await stream.next()).value).toEqual(['transcript', entry])
    abort.abort()
  })

  describe('the desktop window', () => {
    const KEY = 'k'.repeat(64)
    async function desktop() {
      const revealed: string[] = []
      const started = await start({ key: KEY, reveal: (f) => void revealed.push(f) })
      started.host.state.settings = { remoteAccess: false, remoteTerminal: false } as Settings
      const { origin } = started
      const window = { origin, 'content-type': 'application/json', 'x-fleet-desktop': KEY }
      const post = (path: string, body: unknown, headers: Record<string, string> = window) => fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
      return { ...started, revealed, post, window }
    }

    it('is the only one served while phone access is off, but anyone gets the page itself', async () => {
      const { origin, host, window } = await desktop()
      // The window loads the page before it can show its key.
      expect((await fetch(origin)).status).toBe(200)
      expect((await fetch(`${origin}/api/transcript?id=s1`)).status).toBe(403)
      expect((await fetch(`${origin}/api/transcript?id=s1`, { headers: { 'x-fleet-desktop': 'k'.repeat(63) + 'x' } })).status).toBe(403)
      expect((await fetch(`${origin}/api/transcript?id=s1`, { headers: window })).status).toBe(200)
      expect((await fetch(`${origin}/events`)).status).toBe(403)
      expect((await fetch(`${origin}/attachments/${STORED}`)).status).toBe(403)
      // Phone access on: phones are served again.
      host.state.settings.remoteAccess = true
      expect((await fetch(`${origin}/api/transcript?id=s1`)).status).toBe(200)
    })

    it('may do what a phone may not: pairing, the terminal setting, scripts, the terminal', async () => {
      const { commands, post } = await desktop()
      const pairing = { type: 'startPairing' }
      const allowTerminal = { type: 'updateSettings', settings: { remoteTerminal: true } }
      const script = { type: 'addScript', script: {} }
      for (const c of [pairing, allowTerminal, script]) expect((await post('/api/command', c)).status).toBe(204)
      expect(commands).toEqual([pairing, allowTerminal, script])
      const opened = await post('/api/terminal', { op: 'open', session: 's1', place: 'task', cols: 80, rows: 24 })
      expect(opened.status).toBe(200)
      expect((await post('/api/terminal', { op: 'close', id: ((await opened.json()) as TerminalInfo).id })).status).toBe(204)
    })

    it('shows an attachment in its folder, only for the window and only a stored one', async () => {
      const { origin, host, revealed, post } = await desktop()
      expect((await post('/api/reveal', { name: STORED })).status).toBe(204)
      expect((await post('/api/reveal', { name: '../cp-remote-secret.json' })).status).toBe(204)
      host.state.settings.remoteAccess = true
      expect((await post('/api/reveal', { name: STORED }, { origin, 'content-type': 'application/json' })).status).toBe(405)
      expect(revealed).toEqual([host.attachment(STORED)])
      // An image loads with the key in its address, as an <img> sends no header.
      host.state.settings.remoteAccess = false
      fs.writeFileSync(host.attachment(STORED)!, 'png')
      expect((await fetch(`${origin}/attachments/${STORED}?key=${KEY}`)).status).toBe(200)
    })

    it('gets every change at once, while phones get them once a second, and keeps its stream when phone access goes off', async () => {
      const { origin, host, remote, diff } = await desktop()
      host.state.settings.remoteAccess = true
      const abort = new AbortController()
      const window = events(`${origin}/events?key=${KEY}`, abort.signal)
      const phone = events(`${origin}/events`, abort.signal)
      await window.next()
      await phone.next()
      host.state.stalled = ['a', 'b']
      remote.push(diff.next(host.state)!)
      host.state.stalled = []
      remote.push(diff.next(host.state)!)
      expect((await window.next()).value).toEqual(['state', { stalled: ['a', 'b'] }])
      expect((await window.next()).value).toEqual(['state', { stalled: [] }])
      expect((await phone.next()).value).toEqual(['state', { stalled: ['a', 'b'] }])
      // Phone access off: the phone's stream ends, the window's goes on.
      remote.dropPhones()
      expect((await phone.next()).done).toBe(true)
      host.state.stalled = ['c']
      remote.push(diff.next(host.state)!)
      expect((await window.next()).value).toEqual(['state', { stalled: ['c'] }])
      abort.abort()
    })
  })
})
