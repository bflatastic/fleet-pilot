// Pairing: the computer's Settings → Phone access → Pair an iPhone shows a QR code and a code.
// This screen opens the camera: scanning the QR pairs at once. The iPhone's own Camera app works too
// (fleetpilot://pair?url=…&code=… opens this screen filled in). Typing the address and code is the
// fallback, and the only way when the camera is off.

import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import * as Device from 'expo-device'
import * as Haptics from 'expo-haptics'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'

import { parsePairingLink } from '@shared/api'

import { Button, PAD, RADIUS, Section, Separator } from '@/components/ui'
import { failed } from '@/lib/act'
import { pair, useLink } from '@/lib/fleet'
import { enablePush } from '@/lib/push'
import { MONO, useTheme } from '@/lib/theme'

const host = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/.*$/, '')

export default function Pair() {
  const t = useTheme()
  const params = useLocalSearchParams<{ url?: string; code?: string }>()
  const link = useLink()
  const [camera, requestCamera] = useCameraPermissions({ request: true })
  const [url, setUrl] = useState(params.url ?? link?.url ?? '')
  const [code, setCode] = useState(params.code ?? '')
  const [typing, setTyping] = useState(false)
  // The computer being paired with, while it is.
  const [pairing, setPairing] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  // The camera reports the same code many times a second: one pairing at a time.
  const busy = useRef(false)
  const ready = url.trim() !== '' && code.replace(/\D/g, '').length === 6

  const go = async (u = url, c = code) => {
    if (busy.current) return
    busy.current = true
    setPairing(host(u))
    try {
      await pair(u, c, Device.deviceName ?? 'iPhone')
      // The moment it is paired is when notifications make sense to ask for.
      await enablePush().catch(() => false)
      if (router.canGoBack()) router.back()
      else router.replace('/')
    } catch (e) {
      failed(e)
      setPairing(null)
      busy.current = false
    }
  }
  const scanned = ({ data }: BarcodeScanningResult) => {
    if (busy.current) return
    const found = parsePairingLink(data)
    if (!found) return setHint('That isn’t a Fleet Pilot pairing code.')
    if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    setUrl(found.url)
    setCode(found.code)
    void go(found.url, found.code)
  }
  // Opened from the QR code by the iPhone's Camera app: everything is there, so pair straight away.
  useEffect(() => {
    if (params.url && params.code) void go(params.url, params.code)
  }, [params.url, params.code])

  const field = { color: t.text, fontSize: 16, padding: PAD }
  const blocked = camera && !camera.granted
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={[st.viewfinder, { backgroundColor: '#000' }]}>
        {camera?.granted && <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={pairing ? undefined : scanned} />}
        {pairing ? (
          <View style={st.center}>
            <ActivityIndicator color="#fff" size="large" />
            <Text style={st.onCamera}>Connecting to {pairing}…</Text>
          </View>
        ) : blocked ? (
          <View style={[st.center, { gap: 12, padding: PAD * 1.5 }]}>
            <Text style={st.onCamera}>{camera.canAskAgain ? 'Allow the camera to scan the code on your computer.' : 'Camera access is off for Fleet Pilot.'}</Text>
            <Button title={camera.canAskAgain ? 'Allow camera' : 'Open Settings'} kind="primary" icon="camera" onPress={() => (camera.canAskAgain ? requestCamera() : Linking.openSettings())} />
          </View>
        ) : (
          <View style={[st.frame, { borderColor: hint ? t.warning : '#fff' }]} pointerEvents="none" />
        )}
      </View>
      <Text style={[st.text, { color: hint ? t.warning : t.muted }]}>
        {hint ?? 'On the computer, open Fleet Pilot → Settings → Phone access and choose Pair an iPhone, then point the camera at the QR code. Tailscale has to be on, on both.'}
      </Text>
      {typing || blocked ? (
        <>
          <Section title="Address and code">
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
            <Button title={pairing ? 'Pairing…' : 'Pair'} kind="primary" icon="link" disabled={!ready || !!pairing} onPress={() => go()} />
          </View>
        </>
      ) : (
        <Button title="Enter the code instead" kind="plain" onPress={() => setTyping(true)} />
      )}
    </ScrollView>
  )
}

const st = StyleSheet.create({
  viewfinder: { marginHorizontal: PAD, marginTop: 8, aspectRatio: 1, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  frame: { width: '62%', aspectRatio: 1, borderWidth: 3, borderRadius: 28, borderCurve: 'continuous', opacity: 0.9 },
  center: { position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: 14 },
  onCamera: { color: '#fff', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  text: { fontSize: 15, lineHeight: 21, textAlign: 'center', paddingHorizontal: PAD * 1.5, paddingVertical: 16 },
})
