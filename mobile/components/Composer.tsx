// The message box under a conversation, on glass: text, photos, and the messages waiting for a
// busy agent. Sending to a session that stopped continues it.

import { GlassView } from 'expo-glass-effect'
import { Image } from 'expo-image'
import { useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { QueuedMessage } from '@shared/api'
import { withImages, withoutImages } from '@shared/attachments'
import type { Session } from '@shared/model'
import { AGENT_LABEL, isLive } from '@shared/model'

import { act, failed, tap } from '@/lib/act'
import { pickImages, type Picked } from '@/lib/attach'
import { useFleet } from '@/lib/fleet'
import { useTheme } from '@/lib/theme'

import { Icon, PAD } from './ui'

const MAX_IMAGES = 6
const NONE: QueuedMessage[] = []

function Queued({ x }: { x: Session }) {
  const t = useTheme()
  const queued = useFleet((s) => s.queued[x.id]) ?? NONE
  if (!queued.length) return null
  return (
    <View style={{ gap: 6, marginBottom: 8 }}>
      {queued.map((m) => (
        <View key={m.id} style={[st.queued, { backgroundColor: t.fill }]}>
          <Icon name="clock" size={13} color={t.faint} />
          <Text style={{ flex: 1, color: t.muted, fontSize: 14 }} numberOfLines={2}>
            {withoutImages(m.text)}
          </Text>
          <Pressable hitSlop={8} onPress={() => act({ type: 'sendQueuedNow', session: x.id, id: m.id })}>
            <Text style={{ color: t.primary, fontSize: 14, fontWeight: '600' }}>Send now</Text>
          </Pressable>
          <Pressable hitSlop={8} accessibilityLabel="Remove from queue" onPress={() => act({ type: 'removeQueued', session: x.id, id: m.id })}>
            <Icon name="xmark.circle.fill" size={18} color={t.faint} />
          </Pressable>
        </View>
      ))}
    </View>
  )
}

export function Composer({ x }: { x: Session }) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [images, setImages] = useState<Picked[]>([])
  const [busy, setBusy] = useState<'picking' | 'sending' | null>(null)
  const who = AGENT_LABEL[x.agent]
  const ready = (text.trim() || images.length) && !busy

  const pick = async () => {
    tap()
    setBusy('picking')
    try {
      const picked = await pickImages(MAX_IMAGES - images.length)
      setImages((cur) => [...cur, ...picked])
    } catch (e) {
      failed(e)
    }
    setBusy(null)
  }
  const sendIt = async () => {
    setBusy('sending')
    if (await act({ type: 'sendMessage', session: x.id, text: withImages(text, images.map((i) => i.name)) })) {
      setText('')
      setImages([])
    }
    setBusy(null)
  }

  return (
    <GlassView style={[st.bar, { paddingBottom: Math.max(insets.bottom, 10) }]} glassEffectStyle="regular">
      <Queued x={x} />
      {images.length > 0 && (
        <View style={st.thumbs}>
          {images.map((img) => (
            <Pressable key={img.name} accessibilityLabel="Remove photo" onPress={() => setImages((cur) => cur.filter((i) => i !== img))}>
              <Image source={{ uri: img.uri }} style={st.thumb} />
              <View style={st.remove}>
                <Icon name="xmark.circle.fill" size={18} color="#fff" />
              </View>
            </Pressable>
          ))}
        </View>
      )}
      <View style={st.row}>
        <Pressable accessibilityLabel="Attach photos" onPress={pick} disabled={!!busy || images.length >= MAX_IMAGES} style={st.round} hitSlop={6}>
          {busy === 'picking' ? <ActivityIndicator size="small" /> : <Icon name="photo.on.rectangle" size={21} color={t.muted} />}
        </Pressable>
        <TextInput
          value={text}
          onChangeText={setText}
          multiline
          placeholder={isLive(x.status) ? `Message ${who}; it gets it after this step` : `Message ${who} to continue`}
          placeholderTextColor={t.faint}
          style={[st.input, { color: t.text, backgroundColor: t.fill }]}
        />
        <Pressable accessibilityLabel="Send" onPress={sendIt} disabled={!ready} hitSlop={6}>
          {busy === 'sending' ? <ActivityIndicator /> : <Icon name="arrow.up.circle.fill" size={34} color={ready ? t.primary : t.faint} />}
        </Pressable>
      </View>
    </GlassView>
  )
}

const st = StyleSheet.create({
  bar: { paddingHorizontal: PAD - 4, paddingTop: 10 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  round: { width: 36, height: 38, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, fontSize: 16, minHeight: 38, maxHeight: 140, paddingHorizontal: 14, paddingTop: 9, paddingBottom: 9, borderRadius: 19 },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8, paddingHorizontal: 4 },
  thumb: { width: 64, height: 64, borderRadius: 12 },
  remove: { position: 'absolute', top: 3, right: 3 },
  queued: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14 },
})
