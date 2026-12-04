// Pairing: the computer's Settings → Phone access → Pair an iPhone shows a QR code and a code.
// Scanning the QR with the iPhone camera opens this screen filled in (fleetpilot://pair?url=…&code=…)
// and pairs at once; otherwise type the address and the code.

import * as Device from 'expo-device'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'

import { Button, Icon, PAD, Section, Separator } from '@/components/ui'
import { failed } from '@/lib/act'
import { pair, useLink } from '@/lib/fleet'
import { enablePush } from '@/lib/push'
import { MONO, useTheme } from '@/lib/theme'

export default function Pair() {
  const t = useTheme()
  const params = useLocalSearchParams<{ url?: string; code?: string }>()
  const link = useLink()
  const [url, setUrl] = useState(params.url ?? link?.url ?? '')
  const [code, setCode] = useState(params.code ?? '')
  const [busy, setBusy] = useState(false)
  const ready = url.trim() !== '' && code.replace(/\D/g, '').length === 6

  const go = async (u = url, c = code) => {
    setBusy(true)
    try {
      await pair(u, c, Device.deviceName ?? 'iPhone')
      // The moment it is paired is when notifications make sense to ask for.
      await enablePush().catch(() => false)
      if (router.canGoBack()) router.back()
      else router.replace('/')
    } catch (e) {
      failed(e)
      setBusy(false)
    }
  }
  // Opened from the QR code: everything is there, so pair straight away.
  useEffect(() => {
    if (params.url && params.code) void go(params.url, params.code)
  }, [params.url, params.code])

  const field = { color: t.text, fontSize: 16, padding: PAD }
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={st.intro}>
        <Icon name="qrcode.viewfinder" size={44} color={t.primary} />
        <Text style={[st.text, { color: t.muted }]}>
          On the computer, open Fleet Pilot → Settings → Phone access and choose Pair an iPhone. Scan the QR code with the iPhone camera, or enter the address and code here. Tailscale has to be on, on both.
        </Text>
      </View>
      <Section>
        <TextInput placeholder="your-pc.tailnet.ts.net" placeholderTextColor={t.faint} value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={field} />
        <Separator />
        <TextInput
          placeholder="000000"
          placeholderTextColor={t.faint}
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          maxLength={7}
          textContentType="oneTimeCode"
          style={[field, { fontFamily: MONO, fontSize: 28, letterSpacing: 8, textAlign: 'center' }]}
        />
      </Section>
      <View style={{ paddingHorizontal: PAD }}>
        <Button title={busy ? 'Pairing…' : 'Pair'} kind="primary" icon="link" disabled={!ready || busy} onPress={() => go()} />
      </View>
    </ScrollView>
  )
}

const st = StyleSheet.create({
  intro: { alignItems: 'center', gap: 14, paddingHorizontal: PAD * 1.5, paddingVertical: 20 },
  text: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
})
