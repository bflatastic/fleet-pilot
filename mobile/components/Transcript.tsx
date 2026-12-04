// One line of a conversation: the developer's messages as bubbles on the right, the agent's as
// text across the width, runs of tool calls as one summary that opens to the calls.

import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { splitImages } from '@shared/attachments'
import type { TranscriptEntry } from '@shared/model'

import { tap } from '@/lib/act'
import { summarizeTools } from '@/lib/derive'
import { clock } from '@/lib/format'
import { MONO, useTheme } from '@/lib/theme'

import { Attached, Markdown } from './Markdown'
import { Icon, PAD } from './ui'

export const Entry = memo(function Entry({ e, who, repo }: { e: TranscriptEntry; who: string | null; repo?: string | null }) {
  const t = useTheme()
  switch (e.kind) {
    case 'user': {
      const { text, images } = splitImages(e.text, () => '')
      return (
        <View style={st.mine}>
          <View style={[st.bubble, { backgroundColor: t.dark ? `${t.primary}2e` : `${t.primary}1c` }]}>
            {text ? <Markdown repo={repo}>{text.slice(0, 4000)}</Markdown> : null}
            {images.length > 0 && <View style={st.images}>{images.map((n) => <Attached key={n} name={n} />)}</View>}
          </View>
          <Text style={[st.time, { color: t.faint }]}>{clock(e.at)}</Text>
        </View>
      )
    }
    case 'assistant':
      return (
        <View style={st.line}>
          {who && (
            <Text style={[st.who, { color: t.text }]}>
              {who} <Text style={{ color: t.faint, fontWeight: '400' }}>{clock(e.at)}</Text>
            </Text>
          )}
          <Markdown repo={repo}>{e.text}</Markdown>
        </View>
      )
    case 'result':
      return e.isError ? (
        <View style={[st.line, st.row]}>
          <Icon name="xmark.octagon.fill" size={14} color={t.error} />
          <Text style={{ color: t.error, fontSize: 13.5, fontWeight: '600' }}>Turn ended with an error</Text>
        </View>
      ) : (
        <View style={[st.line, st.row]}>
          <Icon name="checkmark.circle.fill" size={13} color={t.success} />
          <Text style={{ color: t.faint, fontSize: 13 }}>Turn finished</Text>
          <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: t.separator }} />
        </View>
      )
    case 'error':
      return (
        <View style={[st.line, { backgroundColor: `${t.error}1c`, borderRadius: 14, padding: 12, marginHorizontal: PAD }]}>
          <Text style={{ color: t.text, fontSize: 14 }}>{e.text.slice(0, 800)}</Text>
        </View>
      )
    default:
      return <Text style={[st.line, { color: t.faint, fontSize: 13 }]}>{e.text.slice(0, 400)}</Text>
  }
})

/** A run of tool calls: what was done, opening to each call and the start of its result. */
export const Tools = memo(
  function Tools({ entries, open, active, onToggle }: { entries: TranscriptEntry[]; open: boolean; active: boolean; onToggle: () => void }) {
    const t = useTheme()
    const calls = entries.filter((e) => e.kind === 'tool_use')
    const failed = entries.filter((e) => e.kind === 'tool_result' && e.isError).length
    return (
      <View style={st.line}>
        <Pressable
          onPress={() => {
            tap()
            onToggle()
          }}
          style={st.row}
          hitSlop={6}
        >
          <Icon name="wrench.and.screwdriver" size={13} color={active ? t.primary : t.faint} />
          <Text style={{ color: t.muted, fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
            {active && calls.at(-1) ? calls.at(-1)!.text : summarizeTools(calls)}
          </Text>
          {failed > 0 && <Text style={{ color: t.error, fontSize: 13 }}>· {failed} failed</Text>}
          <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={t.faint} />
        </Pressable>
        {open && (
          <View style={[st.calls, { borderLeftColor: t.separator }]}>
            {entries.map((e) => (
              <Text key={e.id} selectable numberOfLines={e.kind === 'tool_use' ? 3 : 6} style={{ fontFamily: MONO, fontSize: 12, lineHeight: 17, color: e.kind === 'tool_use' ? t.text : e.isError ? t.error : t.faint }}>
                {e.kind === 'tool_use' ? e.text : `↳ ${e.text || '(empty)'}`}
              </Text>
            ))}
          </View>
        )}
      </View>
    )
  },
  // The run grows while the agent works: draw it again only when it got longer, opened or closed.
  (a, b) => a.entries.length === b.entries.length && a.entries.at(-1) === b.entries.at(-1) && a.open === b.open && a.active === b.active,
)

const st = StyleSheet.create({
  line: { paddingHorizontal: PAD, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  mine: { alignItems: 'flex-end', paddingHorizontal: PAD, paddingVertical: 6 },
  bubble: { maxWidth: '86%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20, borderCurve: 'continuous' },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  time: { fontSize: 11.5, marginTop: 4, fontVariant: ['tabular-nums'] },
  who: { fontSize: 13.5, fontWeight: '700', marginBottom: 4 },
  calls: { marginTop: 6, marginLeft: 6, paddingLeft: 12, borderLeftWidth: 2, gap: 6 },
})
