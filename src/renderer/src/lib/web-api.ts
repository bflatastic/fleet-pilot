// In a browser (phone access) there is no Electron preload, so `window.api` is provided here over
// HTTP: commands are POSTed and state arrives as server-sent events (see src/main/remote.ts).
// Import this before anything that uses `window.api`.

import { useSyncExternalStore } from 'react'

import type { Api, AppState } from '../../../shared/api'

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
  let state = {} as AppState
  return {
    send: (cmd) => void fetch('/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cmd) }).catch(() => setOnline(false)),
    // Each event carries only the top-level parts of the state that changed.
    onState: (cb) => listen<Partial<AppState>>('state', (part) => cb((state = { ...state, ...part }))),
    transcript: (id) => get(`/api/transcript?id=${encodeURIComponent(id)}`),
    onTranscript: (cb) => listen('transcript', cb),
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
