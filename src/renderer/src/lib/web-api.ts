// In a browser (phone access) there is no Electron preload, so `window.api` is provided here over
// HTTP: commands are POSTed and state arrives as server-sent events (see src/main/remote.ts).
// Import this before anything that uses `window.api`.

import { useSyncExternalStore } from 'react'

import type { Api, TerminalInfo } from '../../../shared/api'

/** True in a browser, false in the desktop window. */
export const REMOTE = !('api' in window)

let online = true
const onlineListeners = new Set<() => void>()
const setOnline = (v: boolean) => {
  if (online === v) return
  online = v
  onlineListeners.forEach((l) => l())
}
const subscribeOnline = (l: () => void) => {
  onlineListeners.add(l)
  return () => void onlineListeners.delete(l)
}
/** False while the connection to the computer is down. Always true in the desktop window. */
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => online)

/** Whether a media query matches, kept current (`useMedia('(min-width: 1024px)')`). */
export function useMedia(query: string): boolean {
  const mq = matchMedia(query)
  return useSyncExternalStore(
    (changed) => {
      mq.addEventListener('change', changed)
      return () => mq.removeEventListener('change', changed)
    },
    () => mq.matches,
  )
}

function webApi(): Api {
  // EventSource reconnects by itself; the server sends the whole state again when it does.
  const source = new EventSource('/events')
  source.onopen = () => setOnline(true)
  source.onerror = () => setOnline(false)
  const listen = <T>(name: string, cb: (v: T) => void) => {
    const handler = (e: MessageEvent<string>) => cb(JSON.parse(e.data) as T)
    source.addEventListener(name, handler)
    return () => source.removeEventListener(name, handler)
  }
  const get = async <T>(path: string) => {
    const r = await fetch(path)
    if (!r.ok) throw new Error(await r.text())
    return (await r.json()) as T
  }
  const nothing = () => {}
  const terminal = async (request: object) => {
    const r = await fetch('/api/terminal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
    if (!r.ok) throw new Error(await r.text())
    return r
  }
  // Keystrokes go one request at a time, or two could arrive the wrong way round; what is typed
  // while one is on its way goes together in the next.
  const typed: [id: string, data: string][] = []
  let typing = false
  const type = async () => {
    if (typing) return
    typing = true
    while (typed.length) {
      const id = typed[0]![0]
      let data = ''
      while (typed[0]?.[0] === id) data += typed.shift()![1]
      await terminal({ op: 'write', id, data }).catch(() => setOnline(false))
    }
    typing = false
  }
  return {
    send: (cmd) => void fetch('/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cmd) }).catch(() => setOnline(false)),
    // Each event carries only the parts of the state that changed; the first, the whole state.
    onState: (cb) => {
      const handler = (e: MessageEvent<string>) => cb(e.data)
      source.addEventListener('state', handler)
      return () => source.removeEventListener('state', handler)
    },
    transcript: (id) => get(`/api/transcript?id=${encodeURIComponent(id)}`),
    onTranscript: (cb) => listen('transcript', cb),
    attach: async (image) => {
      const r = await fetch('/api/attach', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(image) })
      if (!r.ok) throw new Error(await r.text())
      return ((await r.json()) as { name: string }).name
    },
    attachmentUrl: (name) => `/attachments/${name}`,
    openAttachment: (name) => void window.open(`/attachments/${name}`, '_blank'),
    search: (query) => get(`/api/search?q=${encodeURIComponent(query)}`),
    prDiff: (repoId, number) => get(`/api/prDiff?repo=${repoId}&number=${number}`),
    changes: (session, scope) => get(`/api/changes?session=${encodeURIComponent(session)}&scope=${scope}`),
    terminal: {
      open: async (session, place, cols, rows) => (await (await terminal({ op: 'open', session, place, cols, rows })).json()) as TerminalInfo,
      write: (id, data) => {
        typed.push([id, data])
        void type()
      },
      resize: (id, cols, rows) => void terminal({ op: 'resize', id, cols, rows }).catch(nothing),
      close: (id) => void terminal({ op: 'close', id }).catch(nothing),
      onEvent: (cb) => listen('terminal', cb),
    },
    githubRepos: () => get('/api/githubRepos'),
    // Folders and files live on the computer; the UI hides what needs them when REMOTE.
    pickFolder: async () => null,
    pickFile: async () => null,
    openPath: nothing,
    openExternal: (url) => void window.open(url, '_blank', 'noopener'),
    copy: (text) => void navigator.clipboard?.writeText(text),
    window: { minimize: nothing, toggleMaximize: nothing, close: nothing, isMaximized: async () => false, onMaximized: () => nothing },
  }
}

if (REMOTE) {
  window.api = webApi()
  // Hides controls that only make sense on the computer itself (`.desktop-only`).
  document.documentElement.dataset.remote = ''
}

// ----- notifications on this device (browser only) ------------------------------------------

/** `unsupported`: this browser can't (on an iPhone, only the Home Screen app can). `denied`: blocked in the device's settings. */
export type PushState = 'unsupported' | 'off' | 'on' | 'denied'

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const worker = () => navigator.serviceWorker.register('./sw.js')
const tell = (subscription: PushSubscription, on: boolean) =>
  fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: subscription.toJSON(), on }) })

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return (await (await worker()).pushManager.getSubscription()) ? 'on' : 'off'
}

/** Call straight from a tap: browsers only ask for permission in response to one. */
export async function setPush(on: boolean): Promise<PushState> {
  if (!pushSupported()) return 'unsupported'
  if (on) {
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off'
  }
  const push = (await worker()).pushManager
  const existing = await push.getSubscription()
  if (!on) {
    if (existing) await Promise.all([tell(existing, false), existing.unsubscribe()])
    return 'off'
  }
  const { key } = (await (await fetch('/api/push')).json()) as { key: string }
  const r = await tell(existing ?? (await push.subscribe({ userVisibleOnly: true, applicationServerKey: key })), true)
  if (!r.ok) throw new Error(await r.text())
  return 'on'
}
