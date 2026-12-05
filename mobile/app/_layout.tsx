// The app: tabs for the everyday pages, with conversations, tasks and pull requests pushed on top
// (full width, the tab bar out of the way), and pairing until this iPhone has a device token.

import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useMemo } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { useLink } from '@/lib/fleet'
import { useNotificationTaps } from '@/lib/push'
import { useTheme } from '@/lib/theme'

export default function Root() {
  const t = useTheme()
  const link = useLink()
  useNotificationTaps()
  const nav = useMemo(() => {
    const base = t.dark ? DarkTheme : DefaultTheme
    return { ...base, colors: { ...base.colors, primary: t.primary, background: t.bg, card: t.card, text: t.text, border: t.separator, notification: t.error } }
  }, [t])
  // Reading the Keychain takes a moment; the splash screen stays until then.
  if (link === undefined) return null
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ThemeProvider value={nav}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ contentStyle: { backgroundColor: t.bg }, headerTintColor: t.primary, headerBackButtonDisplayMode: 'minimal' }}>
        <Stack.Protected guard={!!link}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="session/[id]" options={{ title: '' }} />
          <Stack.Screen name="task/[id]" options={{ title: '' }} />
          <Stack.Screen name="item/[repo]/[number]" options={{ title: '' }} />
          <Stack.Screen name="activity" options={{ title: 'Activity', headerLargeTitleEnabled: true }} />
          <Stack.Screen name="settings" options={{ title: 'Settings', headerLargeTitleEnabled: true }} />
          <Stack.Screen name="new-task" options={{ title: 'New task', presentation: 'formSheet', sheetAllowedDetents: [0.75, 1], sheetGrabberVisible: true }} />
        </Stack.Protected>
        <Stack.Screen name="pair" options={{ title: 'Pair with your computer', presentation: link ? 'formSheet' : 'card', sheetGrabberVisible: true, headerLargeTitleEnabled: !link }} />
      </Stack>
    </ThemeProvider>
    </GestureHandlerRootView>
  )
}
