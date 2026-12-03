// Phone access: serves the renderer and the engine API over HTTP, on this computer only.
// Tailscale Serve (set up by `tailnet` below when phone access starts) makes it reachable over
// HTTPS from the developer's own devices. Nothing here listens on the network, so Tailscale is the
// only way in.

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'

import type { AppState, Changes, ChangeScope, Command, SearchHit, TerminalEvent, TerminalInfo, TerminalPlace } from '../shared/api'
import { MAX_FILE_BYTES, fileLabel, imageMime, isImageAttachment, type NewAttachment } from '../shared/attachments'
import type { RemoteRepo } from '../shared/github'
import type { TranscriptEntry } from '../shared/model'

/** The part of the engine a remote client can reach: the same calls the desktop window makes. */
export interface RemoteHost {
  readonly state: AppState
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
 * that same page (so another site open on this computer can't send commands).
 */
export function allowed(method: string, h: http.IncomingHttpHeaders): boolean {
  // Tailscale Serve may forward under its own Host; it passes the address the phone used here.
  const host = String(h['x-forwarded-host'] ?? h.host ?? '')
  const name = host.replace(/:\d+$/, '')
  if (name !== 'localhost' && name !== '127.0.0.1' && !name.endsWith('.ts.net')) return false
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

export function createRemote(host: RemoteHost, dir: string) {
  const root = path.resolve(dir)
  const clients = new Set<zlib.Gzip>()
  /** The JSON last sent for each top-level part of the state. */
  const sent = new Map<string, string>()
  let timer: NodeJS.Timeout | null = null
  let dirty = false

  const emit = (text: string, to: Iterable<zlib.Gzip> = clients) => {
    for (const c of to) {
      c.write(text)
      c.flush()
    }
  }

  // The state is large and changes every second or so; a phone only gets the parts that changed.
  function flush() {
    dirty = false
    const changed: string[] = []
    for (const [k, v] of Object.entries(host.state)) {
      const json = JSON.stringify(v)
      if (sent.get(k) === json) continue
      sent.set(k, json)
      changed.push(`${JSON.stringify(k)}:${json}`)
    }
    if (changed.length) emit(event('state', `{${changed.join(',')}}`))
  }

  /** Call when the engine's state changed. At most one update a second goes out. */
  function push() {
    if (!clients.size) return
    if (timer) return void (dirty = true)
    flush()
    timer = setTimeout(() => {
      timer = null
      if (dirty) push()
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

  function events(req: http.IncomingMessage, res: http.ServerResponse) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'content-encoding': 'gzip' })
    const gz = zlib.createGzip()
    gz.pipe(res)
    // Bring everyone up to date first, so `sent` is exactly what the new client receives.
    flush()
    clients.add(gz)
    emit(event('state', `{${[...sent].map(([k, v]) => `${JSON.stringify(k)}:${v}`).join(',')}}`), [gz])
    req.on('close', () => {
      clients.delete(gz)
      gz.end()
    })
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const method = req.method ?? ''
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!allowed(method, req.headers)) return text(req, res, 403, 'Forbidden')
    if (method === 'POST' && url.pathname === '/api/command') {
      const cmd = JSON.parse(await body(req)) as Command
      if (typeof cmd?.type !== 'string') return text(req, res, 400, 'Not a command')
      // Whether a phone may use the terminal is decided at the computer, not by the phone.
      if (cmd.type === 'updateSettings') delete cmd.settings?.remoteTerminal
      // A script is any command: as much as a terminal.
      if (cmd.type === 'addScript' && !host.state.settings.remoteTerminal) return text(req, res, 403, 'Scripts can be added from a phone only when its terminal is allowed')
      host.command(cmd)
      return void res.writeHead(204).end()
    }
    if (method === 'POST' && url.pathname === '/api/terminal') {
      if (!host.state.settings.remoteTerminal) return text(req, res, 403, 'The terminal is turned off for phone access')
      const t = JSON.parse(await body(req)) as { op?: string; session?: string; place?: TerminalPlace; id?: string; data?: string; cols?: number; rows?: number }
      if (t.op === 'open') return json(req, res, host.openTerminal(String(t.session), t.place === 'project' ? 'project' : 'task', Number(t.cols), Number(t.rows)))
      const id = String(t.id)
      if (t.op === 'write') host.terminals.write(id, t.data)
      else if (t.op === 'resize') host.terminals.resize(id, t.cols, t.rows)
      else if (t.op === 'close') host.terminals.close(id)
      else return text(req, res, 400, 'Not a terminal request')
      return void res.writeHead(204).end()
    }
    if (method === 'POST' && url.pathname === '/api/attach') return json(req, res, { name: host.attach(JSON.parse(await body(req, MAX_ATTACH_BODY)) as NewAttachment) })
    if (method === 'POST' && url.pathname === '/api/push') {
      const { subscription, on } = JSON.parse(await body(req)) as { subscription?: unknown; on?: boolean }
      host.pushSubscribe(subscription, on !== false)
      return void res.writeHead(204).end()
    }
    if (method !== 'GET') return text(req, res, 405, 'Method not allowed')
    if (url.pathname === '/api/push') return json(req, res, { key: host.pushKey() })
    if (url.pathname === '/events') return events(req, res)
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
    terminal: (e: TerminalEvent) => host.state.settings.remoteTerminal && emit(event('terminal', JSON.stringify(e))),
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
        sent.clear()
        if (!server.listening) return resolve()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
