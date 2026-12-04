// Fleet Pilot's colours (the daisyUI themes in src/renderer/src/styles.css), laid out as iOS grouped
// screens: the content panel colour behind, raised cards on it, the teal accent as the tint.

import { useColorScheme } from 'react-native'

import type { Level, SessionStatus, TaskStatus } from '@shared/model'

const DARK = {
  dark: true,
  bg: '#121315',
  card: '#18191c',
  raised: '#232428',
  text: '#edeef0',
  muted: 'rgba(237,238,240,0.62)',
  faint: 'rgba(237,238,240,0.4)',
  separator: 'rgba(237,238,240,0.09)',
  fill: 'rgba(237,238,240,0.07)',
  primary: '#2bbfb0',
  onPrimary: '#03201d',
  info: '#6ea8fe',
  success: '#4cc38a',
  warning: '#f0b43c',
  error: '#f2645f',
}
export type Theme = typeof DARK

const LIGHT: Theme = {
  dark: false,
  bg: '#f2f4f6',
  card: '#ffffff',
  raised: '#eaedf0',
  text: '#1b1f24',
  muted: 'rgba(27,31,36,0.62)',
  faint: 'rgba(27,31,36,0.42)',
  separator: 'rgba(27,31,36,0.1)',
  fill: 'rgba(27,31,36,0.05)',
  primary: '#0d9488',
  onPrimary: '#ffffff',
  info: '#2563eb',
  success: '#16a34a',
  warning: '#c27c0e',
  error: '#dc2626',
}

/** Follows the phone's appearance. The two themes are constants, so this never makes a new object. */
export const useTheme = () => (useColorScheme() === 'light' ? LIGHT : DARK)

export type Tone = 'primary' | 'info' | 'success' | 'warning' | 'error' | 'neutral' | 'ghost'
export const toneColor = (t: Theme, tone: Tone) => (tone === 'neutral' ? t.muted : tone === 'ghost' ? t.faint : t[tone])

// As the desktop's badges (src/renderer/src/components/ui.tsx).
export const TASK_TONE: Record<TaskStatus, Tone> = { draft: 'info', queued: 'neutral', running: 'primary', blocked: 'warning', paused: 'ghost', completed: 'success', failed: 'error', cancelled: 'ghost' }
export const SESSION_TONE: Record<SessionStatus, Tone> = { starting: 'primary', working: 'primary', waiting: 'warning', ended: 'success', stopped: 'ghost', failed: 'error' }
export const LEVEL_TONE: Record<Level, Tone> = { info: 'neutral', success: 'success', warning: 'warning', error: 'error' }

export const MONO = 'Menlo'
