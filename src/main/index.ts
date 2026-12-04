// Electron main process: window, IPC bridge to the engine, native dialogs and notifications.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, protocol, safeStorage, shell, type MenuItemConstructorOptions } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import type { AppState, ChangeScope, Command, TerminalPlace } from '../shared/api'
import type { NewAttachment } from '../shared/attachments'
import { patchJson } from '../shared/state-patch'
import { Engine, REMOTE_OFF } from './engine/engine'
import { dataDir } from './paths'
import { createRemote, followTailnet, tailnet } from './remote'

// Window chrome colours (base-300 in the daisyUI themes), shown before the renderer paints.
const DARK_BG = '#0c0d0f'
const LIGHT_BG = '#eaedf0'

// A second launch only hands focus to the first. Its app still gets ready before it quits, so it
// must not open the engine: that would mark the first one's running tasks as interrupted.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

let win: BrowserWindow | null = null
let engine: Engine | null = null
let remote: ReturnType<typeof createRemote> | null = null
let remoteOn = false
/** Counts phone access starts and stops, so a Tailscale lookup still under way can tell it is stale. */
let remoteRun = 0
const REMOTE_PORT = Number(process.env.FLEET_PILOT_PORT) || 4747

/**
 * Sends to the window while there is one. The engine still reports for a moment after the window
 * closed (a measurement or a git command that was under way), and sending to a closed window throws.
 */
function toWindow(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

/** Starts or stops phone access to follow the setting. */
async function syncRemote(on: boolean) {
  if (on === remoteOn || !engine || !remote) return
  remoteOn = on
  const run = ++remoteRun
  if (!on) {
    await remote.close()
    return engine.setRemote(REMOTE_OFF)
  }
  try {
    await remote.listen(REMOTE_PORT)
    const e = engine
    // A test instance on its own port must not take over the tailnet address from the real app.
    await followTailnet(() => tailnet(REMOTE_PORT, !process.env.FLEET_PILOT_PORT), (t) => e.setRemote({ port: REMOTE_PORT, ...t, error: null }), () => run === remoteRun)
  } catch (e) {
    const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
    engine.setRemote({ ...REMOTE_OFF, error: busy ? `Port ${REMOTE_PORT} is used by another program. Close it, then turn phone access off and on.` : (e as Error).message })
  }
}

function applyTheme(theme: AppState['settings']['theme']) {
  nativeTheme.themeSource = theme
  const dark = nativeTheme.shouldUseDarkColors
  win?.setBackgroundColor(dark ? DARK_BG : LIGHT_BG)
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 660,
    show: false,
    backgroundColor: DARK_BG,
    title: 'Fleet Pilot',
    // Frameless: the renderer draws the title bar and window controls (see TitleBar.tsx). A Mac keeps
    // its own window buttons, inset in that title bar.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } } : { frame: false }),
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
  const sendMaximized = () => win?.webContents.send('window:maximized', win.isMaximized())
  win.on('maximize', sendMaximized)
  win.on('unmaximize', sendMaximized)
  // Links open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // A right click on text offers what it does everywhere: cut, copy and paste in a box, copy for
  // selected text or a link. Rows bring their own menu (ContextMenu.tsx) and never get here.
  win.webContents.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = p.isEditable
      ? [{ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' }]
      : p.selectionText.trim()
        ? [{ role: 'copy' }]
        : []
    if (/^https?:/.test(p.linkURL)) items.push({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) })
    if (items.length) Menu.buildFromTemplate(items).popup()
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file://')) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  if (!primary) return
  try {
    engine = new Engine(dataDir(), {
      onChange: (state, patch) => {
        toWindow('state', patchJson(patch))
        remote?.push(patch)
        void syncRemote(state.settings.remoteAccess)
        if (nativeTheme.themeSource !== state.settings.theme) applyTheme(state.settings.theme)
      },
      onTranscript: (entry) => {
        toWindow('transcript', entry)
        remote?.transcript(entry)
      },
      onTerminal: (event) => {
        toWindow('terminal', event)
        remote?.terminal(event)
      },
      notify: (title, body) => {
        if (Notification.isSupported()) new Notification({ title, body }).show()
      },
      // Account tokens are encrypted with the system's protection (Windows' per-user key, the Mac
      // Keychain, the Linux keyring) before they are stored.
      seal: (plain) => safeStorage.encryptString(plain).toString('base64'),
      unseal: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
    })
  } catch (e) {
    dialog.showErrorBox('Fleet Pilot could not start', String((e as Error).stack ?? e))
    app.quit()
    return
  }

  remote = createRemote(engine, path.join(import.meta.dirname, '../renderer'))

  ipcMain.on('command', (_e, cmd: Command) => engine?.command(cmd))
  ipcMain.handle('state', () => engine?.stateJson())
  ipcMain.handle('transcript', (_e, id: string) => engine?.transcript(id) ?? [])
  ipcMain.handle('githubRepos', () => engine!.githubRepos())
  ipcMain.handle('search', (_e, query: string) => engine!.search(query))
  ipcMain.handle('prDiff', (_e, repoId: number, number: number) => engine!.prDiff(repoId, number))
  ipcMain.handle('changes', (_e, session: string, scope: ChangeScope) => engine!.changes(session, scope))
  ipcMain.handle('terminal:open', (_e, session: string, place: TerminalPlace, cols: number, rows: number) => engine!.openTerminal(session, place, cols, rows))
  ipcMain.on('terminal:write', (_e, id: string, data: string) => engine?.terminals.write(id, data))
  ipcMain.on('terminal:resize', (_e, id: string, cols: number, rows: number) => engine?.terminals.resize(id, cols, rows))
  ipcMain.on('terminal:close', (_e, id: string) => engine?.terminals.close(id))
  ipcMain.handle('attach', (_e, a: NewAttachment) => engine!.attach(a))
  // Shown in its folder, not opened: an attached program must never run from a click.
  ipcMain.on('openAttachment', (_e, name: string) => {
    const file = engine?.attachment(String(name))
    if (file) shell.showItemInFolder(file)
  })
  // The window loads an attached image as `attachment:<name>` (the phone gets it over HTTP).
  protocol.handle('attachment', (req) => {
    const file = engine?.attachment(new URL(req.url).pathname)
    return file ? net.fetch(pathToFileURL(file).href) : new Response(null, { status: 404 })
  })
  ipcMain.handle('pickFolder', async (_e, title = 'Choose a Git repository') => {
    const r = await dialog.showOpenDialog(win!, { title: String(title), properties: ['openDirectory', 'createDirectory'] })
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
  ipcMain.on('window:minimize', () => win?.minimize())
  ipcMain.on('window:toggleMaximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()))
  ipcMain.on('window:close', () => win?.close())
  ipcMain.handle('window:isMaximized', () => win?.isMaximized() ?? false)

  createWindow()
  applyTheme(engine.state.settings.theme)
  engine.start()

  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
})

app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => {
  void remote?.close()
  engine?.stop()
})
