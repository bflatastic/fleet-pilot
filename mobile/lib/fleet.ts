// The link to Fleet Pilot on the computer: the same server the phone page uses (src/main/remote.ts),
// reached over Tailscale. The app proves itself with the device token it got when it paired; the
// token lives in the iOS Keychain. State streams in as server-sent events: the whole state first,
// then patches applied with the shared `applyPatch`, so what didn't change keeps its identity and
// screens that read only that part don't render again.

import * as SecureStore from 'expo-secure-store'
import { useSyncExternalStore } from 'react'
import { AppState as Lifecycle, Platform } from 'react-native'

import type { AppState, Command } from '@shared/api'
import type { NewAttachment } from '@shared/attachments'
import type { TranscriptEntry } from '@shared/model'
import { applyPatch, type StatePatch } from '@shared/state-patch'

/** `device`: this iPhone's id among the computer's paired devices (`AppState.devices`). */
export type Link = { url: string; token: string; device: string }
export type Status = 'connecting' | 'online' | 'offline'

const KEY = 'fleetpilot.link'
// The Keychain on iOS; the browser's storage when the app runs on the web (development only).
const vault =
  Platform.OS === 'web'
    ? { get: async () => localStorage.getItem(KEY), set: async (v: string) => localStorage.setItem(KEY, v), clear: async () => localStorage.removeItem(KEY) }
    : { get: () => SecureStore.getItemAsync(KEY), set: (v: string) => SecureStore.setItemAsync(KEY, v), clear: () => SecureStore.deleteItemAsync(KEY) }

/** Everything screens subscribe to. Each part changes identity only when it changes. */
let link: Link | null | undefined
let state: AppState | null = null
let status: Status = 'connecting'
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/**
 * A part of the state, kept current. `select` must return a part of the state as it is (or a
 * primitive), never a new array or object: derive those with `useMemo` from the part.
 */
export function useFleet<T>(select: (s: AppState) => T): T | undefined {
  return useSyncExternalStore(subscribe, () => (state ? select(state) : undefined))
}
export const useStatus = () => useSyncExternalStore(subscribe, () => status)
/** Undefined while the Keychain is read; null when not paired. */
export const useLink = () => useSyncExternalStore(subscribe, () => link)
/** The state now, for event handlers (not for rendering). */
export const current = () => state

// ----- requests ------------------------------------------------------------------------------

const headers = (l: Link, json = false): Record<string, string> => ({ authorization: `Bearer ${l.token}`, ...(json && { 'content-type': 'application/json' }) })

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const l = link
  if (!l) throw new Error('Not paired')
  const res = await fetch(`${l.url}${path}`, { ...init, headers: { ...headers(l, init.body != null), ...(init.headers as object) } })
  if (res.status === 401) void unpair()
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`)
  return res
}

export const get = async <T>(path: string) => (await (await request(path)).json()) as T
/** Sends a command; rejects when the computer can't be reached. */
export const send = (cmd: Command) => request('/api/command', { method: 'POST', body: JSON.stringify(cmd) }).then(() => {})
export const attach = async (a: NewAttachment) => (await (await request('/api/attach', { method: 'POST', body: JSON.stringify(a) })).json() as { name: string }).name
export const transcript = (id: string) => get<TranscriptEntry[]>(`/api/transcript?id=${encodeURIComponent(id)}`)
/** An attached image, for `expo-image`. */
export const attachmentSource = (name: string) => (link ? { uri: `${link.url}/attachments/${name}`, headers: headers(link) } : undefined)
export const setPushToken = (expoToken: string | null) => request('/api/push', { method: 'POST', body: JSON.stringify(expoToken ? { expoToken } : { on: false }) })

const transcriptListeners = new Set<(e: TranscriptEntry) => void>()
/** New conversation entries, as they happen. */
export function onTranscript(cb: (e: TranscriptEntry) => void) {
  transcriptListeners.add(cb)
  return () => void transcriptListeners.delete(cb)
}

// ----- pairing -------------------------------------------------------------------------------

/** `https://pc.tailnet.ts.net` from whatever was typed or scanned. */
export const normalizeUrl = (raw: string) => {
  const t = raw.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(t) ? t : `https://${t}`
}

/** Trades the code Settings shows on the computer for a device token, and connects. */
export async function pair(rawUrl: string, code: string, name: string) {
  const url = normalizeUrl(rawUrl)
  const res = await fetch(`${url}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.replace(/\D/g, ''), name }) })
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`)
  const { token, id } = (await res.json()) as { token: string; id: string }
  await use({ url, token, device: id })
}

export async function unpair() {
  await vault.clear()
  await use(null)
}

async function use(l: Link | null) {
  if (l) await vault.set(JSON.stringify(l))
  link = l
  state = null
  changed()
  connect()
}

// ----- the stream ----------------------------------------------------------------------------

let stream: AbortController | null = null
let retry: ReturnType<typeof setTimeout> | null = null
let failures = 0

const setStatus = (s: Status) => {
  if (status === s) return
  status = s
  changed()
}

function handle(block: string) {
  const name = /^event: (\w+)/m.exec(block)?.[1]
  const data = /^data: (.*)$/m.exec(block)?.[1]
  if (!name || data == null) return
  if (name === 'state') {
    state = applyPatch(state, JSON.parse(data) as StatePatch)
    changed()
  } else if (name === 'transcript') {
    const e = JSON.parse(data) as TranscriptEntry
    transcriptListeners.forEach((l) => l(e))
  }
}

/** (Re)opens the stream; the server sends the whole state again on each connection. */
export function connect() {
  stream?.abort()
  if (retry) clearTimeout(retry)
  stream = retry = null
  const l = link
  if (!l) return
  const ctl = (stream = new AbortController())
  setStatus('connecting')
  void (async () => {
    try {
      const res = await fetch(`${l.url}/events`, { headers: headers(l), signal: ctl.signal })
      if (res.status === 401) return void unpair()
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        // The first event is the whole state, megabytes long: look for its end only in what is new.
        const from = Math.max(0, buf.length - 1)
        buf += decoder.decode(value, { stream: true })
        for (let i = buf.indexOf('\n\n', from); i >= 0; i = buf.indexOf('\n\n')) {
          handle(buf.slice(0, i))
          buf = buf.slice(i + 2)
          if (state && status !== 'online') {
            failures = 0
            setStatus('online')
          }
        }
      }
    } catch {
      // Dropped or unreachable: tried again below.
    }
    if (ctl !== stream || ctl.signal.aborted) return
    setStatus('offline')
    retry = setTimeout(connect, Math.min(15_000, 1000 * 2 ** failures++))
  })()
}

// iOS ends the connection in the background anyway; coming back opens a fresh one.
Lifecycle.addEventListener('change', (s) => {
  if (s === 'active') connect()
  else if (s === 'background') {
    stream?.abort()
    stream = null
  }
})

void vault.get().then((saved) => {
  try {
    link = saved ? (JSON.parse(saved) as Link) : null
  } catch {
    link = null
  }
  changed()
  connect()
})
