// Electron main process: window, IPC bridge to the engine, native dialogs and notifications.

import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, Notification, shell } from 'electron'
import path from 'node:path'

import type { AppState, Command } from '../shared/api'
import { Engine } from './engine/engine'

const DARK_BG = '#1d1c1a'
const LIGHT_BG = '#f6f3ee'

if (!app.requestSingleInstanceLock()) app.quit()

let win: BrowserWindow | null = null
let engine: Engine | null = null

/** Same folder as the 0.1 (Rust) app on Windows, so existing tasks and rules carry over. */
function dataDir() {
  if (process.env.CRAFT_PILOT_DATA) return process.env.CRAFT_PILOT_DATA
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'CraftPilot', 'Craft Pilot', 'data')
  return path.join(app.getPath('userData'), 'data')
}

function applyTheme(theme: AppState['settings']['theme']) {
  nativeTheme.themeSource = theme
  const dark = nativeTheme.shouldUseDarkColors
  win?.setBackgroundColor(dark ? DARK_BG : LIGHT_BG)
  if (process.platform === 'win32') {
    win?.setTitleBarOverlay({ color: dark ? DARK_BG : LIGHT_BG, symbolColor: dark ? '#e9e4dc' : '#2a2622', height: 40 })
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 660,
    show: false,
    backgroundColor: DARK_BG,
    title: 'Craft Pilot',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: DARK_BG, symbolColor: '#e9e4dc', height: 40 },
    autoHideMenuBar: true,
    icon: path.join(import.meta.dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.once('ready-to-show', () => win?.show())
  // Links open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file://')) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  try {
    engine = new Engine(dataDir(), {
      onChange: (state) => {
        win?.webContents.send('state', state)
        if (nativeTheme.themeSource !== state.settings.theme) applyTheme(state.settings.theme)
      },
      onTranscript: (entry) => win?.webContents.send('transcript', entry),
      notify: (title, body) => {
        if (Notification.isSupported()) new Notification({ title, body }).show()
      },
    })
  } catch (e) {
    dialog.showErrorBox('Craft Pilot could not start', String((e as Error).stack ?? e))
    app.quit()
    return
  }

  ipcMain.on('command', (_e, cmd: Command) => engine?.command(cmd))
  ipcMain.handle('state', () => engine?.state)
  ipcMain.handle('transcript', (_e, id: string) => engine?.transcript(id) ?? [])
  ipcMain.handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a Git repository', properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('pickFile', async (_e, filters: Electron.FileFilter[]) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.on('openPath', (_e, p: string) => void shell.openPath(p))
  ipcMain.on('openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })
  ipcMain.on('copy', (_e, text: string) => clipboard.writeText(text))

  createWindow()
  applyTheme(engine.state.settings.theme)
  engine.start()

  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
})

app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => engine?.stop())
