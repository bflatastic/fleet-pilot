// The only bridge between the renderer and Node: a small, typed API on `window.api`.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

import type { Api, TerminalEvent } from '../shared/api'
import type { TranscriptEntry } from '../shared/model'

function subscribe<T>(channel: string, cb: (v: T) => void) {
  const handler = (_e: IpcRendererEvent, v: T) => cb(v)
  ipcRenderer.on(channel, handler)
  return () => void ipcRenderer.removeListener(channel, handler)
}

const api: Api = {
  send: (cmd) => ipcRenderer.send('command', cmd),
  onState: (cb) => {
    // A patch sent before the whole state was read is in it already.
    let ready = false
    void ipcRenderer.invoke('state').then((all: string | undefined) => {
      if (!all) return
      ready = true
      cb(all)
    })
    return subscribe<string>('state', (patch) => ready && cb(patch))
  },
  transcript: (id) => ipcRenderer.invoke('transcript', id),
  onTranscript: (cb) => subscribe<TranscriptEntry>('transcript', cb),
  attach: (image) => ipcRenderer.invoke('attach', image),
  attachmentUrl: (name) => `attachment:${name}`,
  openAttachment: (name) => ipcRenderer.send('openAttachment', name),
  search: (query) => ipcRenderer.invoke('search', query),
  prDiff: (repoId, number) => ipcRenderer.invoke('prDiff', repoId, number),
  changes: (session, scope) => ipcRenderer.invoke('changes', session, scope),
  terminal: {
    open: (session, place, cols, rows) => ipcRenderer.invoke('terminal:open', session, place, cols, rows),
    write: (id, data) => ipcRenderer.send('terminal:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', id, cols, rows),
    close: (id) => ipcRenderer.send('terminal:close', id),
    onEvent: (cb) => subscribe<TerminalEvent>('terminal', cb),
  },
  githubRepos: () => ipcRenderer.invoke('githubRepos'),
  pickFolder: (title) => ipcRenderer.invoke('pickFolder', title),
  pickFile: (filters) => ipcRenderer.invoke('pickFile', filters),
  openPath: (p) => ipcRenderer.send('openPath', p),
  openExternal: (url) => ipcRenderer.send('openExternal', url),
  copy: (text) => ipcRenderer.send('copy', text),
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggleMaximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximized: (cb) => subscribe<boolean>('window:maximized', cb),
  },
}

contextBridge.exposeInMainWorld('api', api)
