// Each tab keeps a native stack of its own, for its large title and search bar.

import { Stack } from 'expo-router'

import { useTheme } from '@/lib/theme'

export function TabStack() {
  const t = useTheme()
  return <Stack screenOptions={{ headerLargeTitleEnabled: true, headerTintColor: t.primary, contentStyle: { backgroundColor: t.bg } }} />
}
