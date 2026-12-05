// Serves the renderer and the engine API over HTTP, on this computer only: to the desktop window
// (which proves itself with the key the shell gave it, see `Desktop`) and, with phone access on, to
// the developer's phones. Tailscale Serve (set up by `tailnet` below when phone access starts) makes
// it reachable over HTTPS from their own devices. Nothing here listens on the network, so Tailscale
// is the only way in.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'

import type { AppState, Changes, ChangeScope, Command, SearchHit, TerminalEvent, TerminalInfo, TerminalPlace } from '../shared/api'
import { MAX_FILE_BYTES, fileLabel, imageMime, isImageAttachment, type NewAttachment } from '../shared/attachments'
import type { RemoteRepo } from '../shared/github'
import type { TranscriptEntry } from '../shared/model'
import { combine, patchJson, type Patch } from '../shared/state-patch'

/** The part of the engine a remote client can reach: the same calls the desktop window makes. */
export interface RemoteHost {
  readonly state: AppState
  /** The whole state as JSON, up to date: what a page gets when it connects. */
  stateJson(): string
  command(c: Command): void
  transcript(sessionId: string): TranscriptEntry[]
  githubRepos(): Promise<RemoteRepo[]>
  changes(session: string, scope: ChangeScope): Promise<Changes>
  search(query: string): SearchHit[]
  prDiff(repoId: number, number: number): Promise<Changes>
  /** Session terminals, when the `remoteTerminal` setting lets a phone use them. */
  openTerminal(session: string, place: TerminalPlace, cols: number, rows: number): TerminalInfo
  terminals: { write(id: string, data: unknown): void; resize(id: string, cols: unknown, rows: unknown): void; close(id: string): void }
  /** Stores an attached image and returns its name; `attachment` is where a stored one is kept. */
  attach(a: NewAttachment): string
  attachment(name: string): string | null
  /** Phone notifications: the key to subscribe with, and adding or forgetting a subscription. */
  pushKey(): string
  pushSubscribe(subscription: unknown, on?: boolean): void
  /** The iPhone app: a device token for the code Settings shows (or null), the device a token is, and its Expo push token. */
  pair(code: string, name: string): { token: string; id: string } | null
  device(token: string): string | null
  devicePush(device: string, expoToken: string | null): void
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
}
const MAX_BODY = 1_000_000
// An image travels as base64 in JSON: a third larger than its bytes.
const MAX_ATTACH_BODY = Math.ceil(MAX_FILE_BYTES * 1.4)

/**
 * Only our own page may talk to the server. The address must be this computer or its tailnet name
 * (so a hostile DNS name pointed at 127.0.0.1 is refused), and a browser request must come from
 * that same page (so another site open on this computer can't send commands). The iPhone app is
 * no browser and sends no `Origin`: its device token (`app`) is the proof instead. A page can't
 * send that header to another site without asking first, which this server never answers.
 */
export function allowed(method: string, h: http.IncomingHttpHeaders, app = false): boolean {
  // Tailscale Serve may forward under its own Host; it passes the address the phone used here.
  const host = String(h['x-forwarded-host'] ?? h.host ?? '')
  const name = host.replace(/:\d+$/, '')
  if (name !== 'localhost' && name !== '127.0.0.1' && !name.endsWith('.ts.net')) return false
  if (app) return true
  const site = h['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  return method === 'GET' || h.origin === `https://${host}` || h.origin === `http://${host}`
}

// Tailscale puts itself on PATH, but a program started from an older shell doesn't see that, and
// the Mac app never does, so its usual place is tried as well.
const INSTALLED: Partial<Record<NodeJS.Platform, string>> = {
  win32: path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
  darwin: '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
}
const TAILSCALE = ['tailscale', ...[INSTALLED[process.platform]].filter((p) => p != null)]

const run = (bin: string, args: string[], timeout: number) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}\n${stderr}` }))
  })

export interface Tailnet {
  /** `https://<this computer>.<tailnet>.ts.net`, when Tailscale is installed and signed in. */
  url: string | null
  /** Tailscale Serve now forwards that address to the local port. */
  served: boolean
  /** Where to switch HTTPS on for the tailnet, when that is what stopped Serve. */
  enableUrl: string | null
}

/**
 * Finds this computer's tailnet address and, with `serve`, has Tailscale forward it to `port`
 * (`tailscale serve --bg`: HTTPS, the developer's own devices only, kept across restarts). Doing it
 * again changes nothing, so it runs every time phone access starts.
 */
export async function tailnet(port: number, serve: boolean): Promise<Tailnet> {
  for (const bin of TAILSCALE) {
    const status = await run(bin, ['status', '--json'], 5000)
    if (!status.ok) continue
    let name = ''
    try {
      name = String(JSON.parse(status.out.slice(0, status.out.lastIndexOf('}') + 1)).Self?.DNSName ?? '').replace(/\.$/, '')
    } catch {
      // Not JSON: treated as signed out.
    }
    if (!name.endsWith('.ts.net')) break
    const url = `https://${name}`
    if (!serve) return { url, served: false, enableUrl: null }
    // On a tailnet without HTTPS, Serve prints where to enable it and waits; the timeout ends the wait.
    const served = await run(bin, ['serve', '--bg', String(port)], 15_000)
    return { url, served: served.ok, enableUrl: served.ok ? null : (/https:\/\/login\.tailscale\.com\/\S+/.exec(served.out)?.[0] ?? null) }
  }
  return { url: null, served: false, enableUrl: null }
}

/**
 * Hands `use` what `lookup` finds, and while that has no address, looks again every `everyMs`:
 * Fleet Pilot can start before Tailscale is up (at sign-in), and without the address phones get no
 * notifications, as push services refuse the `https://localhost` stand-in. `wanted` turns false
 * once phone access is off or started again. Resolves with the first answer.
 */
export async function followTailnet(lookup: () => Promise<Tailnet>, use: (t: Tailnet) => void, wanted: () => boolean, everyMs = 30_000): Promise<Tailnet> {
  const t = await lookup()
  if (!wanted()) return t
  use(t)
  if (!t.url) setTimeout(() => wanted() && void followTailnet(lookup, use, wanted, everyMs), everyMs).unref()
  return t
}

const event = (name: string, json: string) => `event: ${name}\ndata: ${json}\n\n`

/**
 * The desktop window, when this server is the desktop app's (src-tauri). Its requests carry `key`
 * (the `x-fleet-desktop` header, or `?key=` where a header can't go: the event stream, images).
 * They may do all the window needs, phone access on or off. `reveal` shows a file in its folder.
 */
export interface Desktop {
  key: string
  reveal(file: string): void
}

/** A page or app following the state, the paired device it is (null: a web page), and whether it is the desktop window. */
interface Client {
  write(text: string): void
  end(): void
  device: string | null
  desktop: boolean
}

/** `value` is `key`, compared in constant time. */
function same(value: unknown, key: Buffer) {
  if (typeof value !== 'string') return false
  const v = Buffer.from(value)
  return v.length === key.length && crypto.timingSafeEqual(v, key)
}

export function createRemote(host: RemoteHost, dir: string, desktop?: Desktop) {
  const root = path.resolve(dir)
  const desktopKey = desktop && Buffer.from(desktop.key)
  const clients = new Set<Client>()
  const phones = () => [...clients].filter((c) => !c.desktop)
  const windows = () => [...clients].filter((c) => c.desktop)
  /** What changed since the last update went out to phones. */
  let pending: Patch | null = null
  let timer: NodeJS.Timeout | null = null

  const emit = (text: string, to: Iterable<Client> = clients) => {
    for (const c of to) c.write(text)
  }

  /** Call with each change of the engine's state. The desktop window gets it at once; a phone gets only what changed, at most once a second. */
  function push(patch: Patch) {
    if (!clients.size) return
    const desktops = windows()
    if (desktops.length) emit(event('state', patchJson(patch)), desktops)
    if (desktops.length === clients.size) return
    pending = pending ? combine(pending, patch) : patch
    if (!timer) send()
  }
  function send() {
    if (!pending) return
    // A device removed in Settings gets nothing more.
    for (const c of phones()) {
      if (c.device == null || host.state.devices.some((d) => d.id === c.device)) continue
      clients.delete(c)
      c.end()
    }
    emit(event('state', patchJson(pending)), phones())
    pending = null
    timer = setTimeout(() => {
      timer = null
      send()
    }, 1000)
  }

  function reply(req: http.IncomingMessage, res: http.ServerResponse, status: number, type: string, body: string | Buffer, headers: http.OutgoingHttpHeaders = {}) {
    const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'])) && !/^(image|font)\//.test(type) && body.length > 1024
    res.writeHead(status, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...headers, ...(zip && { 'content-encoding': 'gzip' }) })
    res.end(zip ? zlib.gzipSync(body) : body)
  }
  const text = (req: http.IncomingMessage, res: http.ServerResponse, status: number, body: string) => reply(req, res, status, 'text/plain; charset=utf-8', body)
  const json = (req: http.IncomingMessage, res: http.ServerResponse, value: unknown) => reply(req, res, 200, TYPES['.json'], JSON.stringify(value))

  async function body(req: http.IncomingMessage, max = MAX_BODY) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of req as AsyncIterable<Buffer>) {
      if ((size += c.length) > max) throw new Error('Request too large')
      chunks.push(c)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  function events(req: http.IncomingMessage, res: http.ServerResponse, device: string | null, desktop: boolean) {
    // The desktop window reads it on this computer: compressing would only cost time.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...(!desktop && { 'content-encoding': 'gzip' }) })
    let client: Client
    if (desktop) client = { write: (t) => void res.write(t), end: () => void res.end(), device, desktop }
    else {
      const gz = zlib.createGzip()
      gz.pipe(res)
      client = {
        write: (t) => {
          gz.write(t)
          gz.flush()
        },
        end: () => void gz.end(),
        device,
        desktop,
      }
    }
    // The whole state is up to date: a change still waiting for the others is in it already, and
    // comes again with their next update, which does no harm.
    const all = host.stateJson()
    clients.add(client)
    emit(event('state', all), [client])
    req.on('close', () => {
      clients.delete(client)
      client.end()
    })
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const method = req.method ?? ''
    const url = new URL(req.url ?? '/', 'http://localhost')
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1]
    const device = token ? host.device(token) : null
    if (token && !device) return text(req, res, 401, 'This iPhone is no longer paired')
    const window = !!desktopKey && (same(req.headers['x-fleet-desktop'], desktopKey) || same(url.searchParams.get('key'), desktopKey))
    // How the iPhone app gets its token: with the code Settings shows. It has no Origin to check.
    const pairing = method === 'POST' && url.pathname === '/api/pair' && req.headers.origin == null
    if (!allowed(method, req.headers, device != null || pairing)) return text(req, res, 403, 'Forbidden')
    // The desktop app's server runs with phone access off too; then its data is the window's alone.
    // The page's own files are not data, and the window loads them before it can show a key.
    const engineData = url.pathname.startsWith('/api/') || url.pathname === '/events' || url.pathname.startsWith('/attachments/')
    if (desktop && !window && engineData && !host.state.settings.remoteAccess) return text(req, res, 403, 'Phone access is off. Turn it on in Settings on the computer.')
    if (pairing) {
      const { code, name } = JSON.parse(await body(req)) as { code?: unknown; name?: unknown }
      const paired = host.pair(String(code), String(name ?? ''))
      return paired ? json(req, res, paired) : text(req, res, 403, 'That code is wrong or has expired. Show a new one in Settings on the computer.')
    }
    if (method === 'POST' && url.pathname === '/api/command') {
      const cmd = JSON.parse(await body(req)) as Command
      if (typeof cmd?.type !== 'string') return text(req, res, 400, 'Not a command')
      if (!window) {
        // Whether a phone may use the terminal is decided at the computer, not by the phone.
        if (cmd.type === 'updateSettings') delete cmd.settings?.remoteTerminal
        if (cmd.type === 'startPairing') return text(req, res, 403, 'Pairing starts at the computer')
        // A script is any command: as much as a terminal.
        if (cmd.type === 'addScript' && !host.state.settings.remoteTerminal) return text(req, res, 403, 'Scripts can be added from a phone only when its terminal is allowed')
      }
      host.command(cmd)
      return void res.writeHead(204).end()
    }
    if (method === 'POST' && url.pathname === '/api/terminal') {
      if (!window && !host.state.settings.remoteTerminal) return text(req, res, 403, 'The terminal is turned off for phone access')
      const t = JSON.parse(await body(req)) as { op?: string; session?: string; place?: TerminalPlace; id?: string; data?: string; cols?: number; rows?: number }
      if (t.op === 'open') return json(req, res, host.openTerminal(String(t.session), t.place === 'project' ? 'project' : 'task', Number(t.cols), Number(t.rows)))
      const id = String(t.id)
      if (t.op === 'write') host.terminals.write(id, t.data)
      else if (t.op === 'resize') host.terminals.resize(id, t.cols, t.rows)
      else if (t.op === 'close') host.terminals.close(id)
      else return text(req, res, 400, 'Not a terminal request')
      return void res.writeHead(204).end()
    }
    // Shown in its folder, not opened: an attached program must never run from a click.
    if (method === 'POST' && url.pathname === '/api/reveal' && window) {
      const file = host.attachment(String((JSON.parse(await body(req)) as { name?: unknown }).name))
      if (file) desktop!.reveal(file)
      return void res.writeHead(204).end()
    }
    if (method === 'POST' && url.pathname === '/api/attach') return json(req, res, { name: host.attach(JSON.parse(await body(req, MAX_ATTACH_BODY)) as NewAttachment) })
    if (method === 'POST' && url.pathname === '/api/push') {
      const { subscription, expoToken, on } = JSON.parse(await body(req)) as { subscription?: unknown; expoToken?: unknown; on?: boolean }
      if (device) host.devicePush(device, on === false ? null : (expoToken as string))
      else host.pushSubscribe(subscription, on !== false)
      return void res.writeHead(204).end()
    }
    if (method !== 'GET') return text(req, res, 405, 'Method not allowed')
    if (url.pathname === '/api/push') return json(req, res, { key: host.pushKey() })
    if (url.pathname === '/events') return events(req, res, device, window)
    if (url.pathname === '/api/transcript') return json(req, res, host.transcript(url.searchParams.get('id') ?? ''))
    if (url.pathname === '/api/githubRepos') return json(req, res, await host.githubRepos())
    if (url.pathname === '/api/search') return json(req, res, host.search(url.searchParams.get('q') ?? ''))
    if (url.pathname === '/api/prDiff') return json(req, res, await host.prDiff(Number(url.searchParams.get('repo')), Number(url.searchParams.get('number'))))
    if (url.pathname === '/api/changes') return json(req, res, await host.changes(url.searchParams.get('session') ?? '', url.searchParams.get('scope') === 'uncommitted' ? 'uncommitted' : 'all'))
    if (url.pathname.startsWith('/attachments/')) {
      const name = url.pathname.slice('/attachments/'.length)
      const stored = host.attachment(name)
      const data = stored ? await fs.readFile(stored).catch(() => null) : null
      if (!data) return text(req, res, 404, 'Not found')
      // A stored attachment never changes, so the phone keeps it. Only images show in the page: any
      // other file is a download, so an attached HTML page can't run as this site.
      const cache = { 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }
      return isImageAttachment(name)
        ? reply(req, res, 200, imageMime(name), data, cache)
        : reply(req, res, 200, 'application/octet-stream', data, { ...cache, 'content-disposition': `attachment; filename="${fileLabel(name)}"` })
    }

    const file = path.resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`)
    const type = TYPES[path.extname(file)]
    // Only known file types from inside the renderer folder.
    const data = type && file.startsWith(root + path.sep) ? await fs.readFile(file).catch(() => null) : null
    if (!data) return text(req, res, 404, 'Not found')
    // Built assets have hashed names, so they can be cached for good.
    reply(req, res, 200, type, data, url.pathname.startsWith('/assets/') ? { 'cache-control': 'public, max-age=31536000, immutable' } : {})
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: Error) => (res.headersSent ? res.end() : text(req, res, 400, e.message)))
  })
  // Keeps idle connections open through proxies and mobile networks.
  const ping = setInterval(() => emit(': ping\n\n'), 25_000)
  ping.unref()

  return {
    push,
    transcript: (e: TranscriptEntry) => emit(event('transcript', JSON.stringify(e))),
    terminal: (e: TerminalEvent) => emit(event('terminal', JSON.stringify(e)), host.state.settings.remoteTerminal ? clients : windows()),
    /** Ends the phones' streams (phone access was turned off); the desktop window keeps its own. */
    dropPhones() {
      for (const c of phones()) {
        clients.delete(c)
        c.end()
      }
    },
    /** Loopback only: other computers reach it through Tailscale Serve, never directly. Resolves with the port in use. */
    listen: (port: number) =>
      new Promise<number>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject)
          resolve((server.address() as AddressInfo).port)
        })
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of clients) c.end()
        clients.clear()
        pending = null
        if (!server.listening) return resolve()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
