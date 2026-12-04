// How the link to the computer is doing. A small glass note while it is down; with `full`, the
// whole screen until the first state arrives.

import { GlassView } from 'expo-glass-effect'
import { router } from 'expo-router'
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'

import { connect, useLink, useStatus } from '@/lib/fleet'
import { useTheme } from '@/lib/theme'

import { Button, Empty, PAD } from './ui'

export function Connection({ full = false }: { full?: boolean }) {
  const t = useTheme()
  const status = useStatus()
  const link = useLink()
  if (full)
    return status === 'offline' ? (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <Empty icon="wifi.exclamationmark" title="Can't reach your computer" body={`Fleet Pilot must be running there, and Tailscale on, on the computer and on this iPhone.\n\n${link?.url ?? ''}`} />
        <View style={st.actions}>
          <Button title="Try again" kind="primary" onPress={connect} />
          <Button title="Pair again" kind="plain" onPress={() => router.push('/pair')} />
        </View>
      </View>
    ) : (
      <View style={st.center}>
        <ActivityIndicator />
        <Text style={{ color: t.muted, marginTop: 12 }}>Connecting to your computer…</Text>
      </View>
    )
  if (status === 'online') return null
  return (
    <GlassView style={st.pill} glassEffectStyle="regular" tintColor={status === 'offline' ? `${t.warning}55` : undefined}>
      {status === 'connecting' ? <ActivityIndicator size="small" /> : null}
      <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{status === 'connecting' ? 'Connecting…' : 'Offline: showing the last update'}</Text>
    </GlassView>
  )
}

const st = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: 12 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999, marginHorizontal: PAD, marginBottom: 14 },
})
