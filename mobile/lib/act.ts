// What a tap does: send a command with the right haptic, ask before anything that can't be undone,
// and say so when the computer can't be reached. Context menus and toolbar menus take `Action`s.

import * as Haptics from 'expo-haptics'
import { Alert, Platform } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'

import type { Command } from '@shared/api'

import { send } from './fleet'

export interface Action {
  id: string
  title: string
  icon?: SFSymbol
  destructive?: boolean
  disabled?: boolean
  run: () => unknown
}

const web = Platform.OS === 'web'

export const tap = () => void (web || Haptics.selectionAsync())
const success = () => void (web || Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
const failure = () => void (web || Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error))

/** Sends commands in order; a success haptic once they are in, an alert when they could not be sent. Resolves with whether they were. */
export async function act(...cmds: Command[]): Promise<boolean> {
  try {
    for (const c of cmds) await send(c)
    success()
    return true
  } catch (e) {
    failed(e)
    return false
  }
}

/** Says that something could not reach the computer. */
export function failed(e: unknown) {
  failure()
  Alert.alert('Not sent', `${(e as Error).message}\n\nCheck that Tailscale is on, on this iPhone and the computer.`)
}

/** Asks first. `destructive` colours the button red. */
export function confirm(title: string, message: string, button: string, run: () => unknown, destructive = true) {
  if (web) return void (window.confirm(`${title}\n\n${message}`) && run())
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: button, style: destructive ? 'destructive' : 'default', onPress: () => void run() },
  ])
}

/** Asks for a line of text (iOS's own prompt). `optional` lets an empty answer through. */
export function ask(title: string, message: string, button: string, run: (text: string) => unknown, optional = false) {
  const done = (text: string | null | undefined) => text != null && (optional || text.trim()) && void run(text.trim())
  if (web) return done(window.prompt(`${title}\n\n${message}`))
  Alert.prompt(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: button, onPress: done }], 'plain-text')
}

/** Picks one of a few answers, as an iOS alert with a button each. */
export function choose(title: string, message: string, options: [string, () => unknown][]) {
  if (web) return void options[0]?.[1]()
  Alert.alert(title, message, [...options.map(([text, onPress]) => ({ text, onPress: () => void onPress() })), { text: 'Cancel', style: 'cancel' as const }])
}

export const runAction = (actions: Action[], id: string) => {
  tap()
  void actions.find((a) => a.id === id)?.run()
}
