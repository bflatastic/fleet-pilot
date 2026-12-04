// Notifications: the computer sends them through Expo's push service (src/main/engine/push.ts) to
// the token this iPhone registered with its device token. They carry a title, the session's name
// and its id; tapping one opens that conversation, where a waiting question can be answered.

import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { Platform } from 'react-native'

import { setPushToken } from './fleet'

export const pushSupported = Platform.OS === 'ios'
const projectId: string | undefined = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId

if (pushSupported)
  Notifications.setNotificationHandler({
    // In the app the screens update live; a banner still says what just happened.
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  })

/** Whether this build can get notifications at all: an iOS build with an EAS project (see mobile/README.md). */
export const canPush = pushSupported && !!projectId

/**
 * Asks iOS for permission and tells the computer where to send. Resolves false when notifications
 * are turned off for Fleet Pilot in the iPhone's Settings. Whether they are on is the computer's
 * to say (`Device.push`).
 */
export async function enablePush(): Promise<boolean> {
  if (!canPush) return false
  const { status } = await Notifications.requestPermissionsAsync()
  if (status !== 'granted') return false
  const { data } = await Notifications.getExpoPushTokenAsync({ projectId })
  await setPushToken(data)
  return true
}

export const disablePush = () => setPushToken(null)

function open(r: Notifications.NotificationResponse | null) {
  if (r?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return
  const session = r.notification.request.content.data?.session
  router.push(typeof session === 'string' ? `/session/${session}` : '/activity')
}

/** Opens what a tapped notification is about, also when the tap started the app. */
export function useNotificationTaps() {
  useEffect(() => {
    if (!pushSupported) return
    open(Notifications.getLastNotificationResponse())
    const sub = Notifications.addNotificationResponseReceivedListener(open)
    return () => sub.remove()
  }, [])
}
