// The desktop window's native side, through the Tauri shell (src-tauri/src/main.rs): file dialogs,
// opening folders and links, the window's own buttons, moving it by the title bar, and the
// right-click menu on text. Loaded only in that window (see web-api.ts).

import { Menu, MenuItem, PredefinedMenuItem } from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { openPath, openUrl } from '@tauri-apps/plugin-opener'

import type { Api } from '../../../shared/api'

const win = getCurrentWindow()

export const native: Pick<Api, 'pickFolder' | 'pickFile' | 'openPath' | 'openExternal' | 'window'> = {
  pickFolder: async (title = 'Choose a Git repository') => (await open({ title: String(title), directory: true, canCreateDirectories: true })) ?? null,
  pickFile: async (filters) => (await open({ filters })) ?? null,
  openPath: (p) => void openPath(p),
  openExternal: (url) => {
    if (/^https?:\/\//.test(url)) void openUrl(url)
  },
  window: {
    minimize: () => void win.minimize(),
    toggleMaximize: () => void win.toggleMaximize(),
    // The shell stops the engine first (see main.rs), so running work resumes on the next start.
    close: () => void win.close(),
    isMaximized: () => win.isMaximized(),
    onMaximized: (cb) => {
      const off = win.onResized(async () => cb(await win.isMaximized()))
      return () => void off.then((f) => f())
    },
  },
}

// The title bar (`.drag`, but not its `.no-drag` buttons) moves the window, and a double click
// maximizes it. Electron read `-webkit-app-region` for this; a webview doesn't.
document.addEventListener('mousedown', (e) => {
  const t = e.target as Element
  if (e.button !== 0 || !t.closest('.drag') || t.closest('.no-drag')) return
  if (e.detail === 2) void win.toggleMaximize()
  else void win.startDragging()
})

const TEXT_FIELD = 'textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=email], input[type=password], input[type=number], input[type=tel], [contenteditable=""], [contenteditable=true]'

// A right click on text offers what it does everywhere: cut, copy and paste in a box, copy for
// selected text, and "Copy link address" on a link. Rows bring their own menu (ContextMenu.tsx),
// which stops it from getting here; anywhere else the webview's own menu is never shown.
window.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return
  e.preventDefault()
  void textMenu(e.target as Element)
})

async function textMenu(target: Element) {
  const field = target.closest<HTMLInputElement | HTMLTextAreaElement | HTMLElement>(TEXT_FIELD)
  const editable = !!field && !('readOnly' in field && (field.readOnly || field.disabled))
  const selected = field && 'selectionStart' in field ? field.selectionStart !== field.selectionEnd : !!getSelection()?.toString().trim()
  // The system carries out cut, copy and paste; one that can't be used now shows greyed out.
  const edit = (item: 'Cut' | 'Copy' | 'Paste', text: string, accelerator: string, on: boolean) => (on ? PredefinedMenuItem.new({ item }) : MenuItem.new({ text, accelerator, enabled: false }))
  const items: (MenuItem | PredefinedMenuItem)[] = await Promise.all(
    editable
      ? [edit('Cut', 'Cu&t', 'CmdOrCtrl+X', selected), edit('Copy', '&Copy', 'CmdOrCtrl+C', selected), edit('Paste', '&Paste', 'CmdOrCtrl+V', true), PredefinedMenuItem.new({ item: 'Separator' }), PredefinedMenuItem.new({ item: 'SelectAll' })]
      : selected
        ? [edit('Copy', '&Copy', 'CmdOrCtrl+C', true)]
        : [],
  )
  const link = target.closest('a')?.href
  if (link && /^https?:/.test(link)) items.push(await MenuItem.new({ text: 'Copy link address', action: () => window.api.copy(link) }))
  if (items.length) await (await Menu.new({ items })).popup()
}
