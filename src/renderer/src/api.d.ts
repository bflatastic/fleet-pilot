import type { Api } from '../../shared/api'

declare global {
  interface Window {
    api: Api
    /** Set by the desktop shell (src-tauri) before the page loads: the key its requests carry. Absent in a browser. */
    __FLEET_DESKTOP__?: { key: string }
  }
}

export {}
