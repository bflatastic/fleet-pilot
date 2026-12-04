// What agents write, read with the shared Markdown reader (src/shared/markdown.ts) and drawn as
// native text. Nothing from a transcript is ever run or injected.

import { Image } from 'expo-image'
import { memo, type ReactNode } from 'react'
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native'

import { parseMarkdown, type Block, type Inline } from '@shared/markdown'

import { attachmentSource } from '@/lib/fleet'
import { MONO, useTheme, type Theme } from '@/lib/theme'

function inline(list: Inline[], t: Theme, key = ''): ReactNode[] {
  return list.map((x, i): ReactNode => {
    const k = `${key}${i}`
    if (typeof x === 'string') return x
    switch (x.t) {
      case 'code':
        return (
          <Text key={k} style={{ fontFamily: MONO, fontSize: 13.5, backgroundColor: t.fill, color: t.text }}>
            {x.text}
          </Text>
        )
      case 'bold':
        return <Text key={k} style={{ fontWeight: '700' }}>{inline(x.children, t, k)}</Text>
      case 'italic':
        return <Text key={k} style={{ fontStyle: 'italic' }}>{inline(x.children, t, k)}</Text>
      case 'link':
        return (
          <Text key={k} style={{ color: t.primary }} onPress={() => Linking.openURL(x.href)}>
            {inline(x.children, t, k)}
          </Text>
        )
      case 'image':
        return '' // Drawn below the paragraph (see Images).
      case 'file':
        return <Text key={k} style={{ color: t.muted }}>📎 {x.label}</Text>
    }
  })
}

const images = (list: Inline[]) => list.flatMap((x) => (typeof x !== 'string' && x.t === 'image' ? [x.name] : []))

export function Attached({ name }: { name: string }) {
  return <Image source={attachmentSource(name)} style={st.image} contentFit="cover" transition={150} />
}

function BlockView({ b, t }: { b: Block; t: Theme }) {
  const text = { color: t.text, fontSize: 15.5, lineHeight: 22 }
  switch (b.t) {
    case 'p': {
      const pics = images(b.inline)
      return (
        <View>
          <Text style={text} selectable>{inline(b.inline, t)}</Text>
          {pics.length > 0 && <View style={st.images}>{pics.map((n) => <Attached key={n} name={n} />)}</View>}
        </View>
      )
    }
    case 'h':
      return <Text style={[text, { fontWeight: '700', fontSize: b.level <= 2 ? 18 : 16 }]}>{inline(b.inline, t)}</Text>
    case 'code':
      return (
        <ScrollView horizontal style={[st.code, { backgroundColor: t.fill }]} contentContainerStyle={{ padding: 12 }}>
          <Text selectable style={{ fontFamily: MONO, fontSize: 12.5, lineHeight: 18, color: t.text }}>{b.text}</Text>
        </ScrollView>
      )
    case 'list':
      return (
        <View style={{ gap: 4 }}>
          {b.items.map((it, i) => (
            <View key={i} style={{ flexDirection: 'row', paddingLeft: it.depth * 16 }}>
              <Text style={[text, { width: 22, color: t.muted }]}>{/^\d/.test(it.marker) ? it.marker : '•'}</Text>
              <Text style={[text, { flex: 1, minWidth: 0 }]} selectable>{inline(it.inline, t)}</Text>
            </View>
          ))}
        </View>
      )
    case 'table':
      // A phone is too narrow for columns: each row reads as one line.
      return (
        <View style={{ gap: 4 }}>
          {b.rows.map((r, i) => (
            <Text key={i} style={[text, { fontSize: 14 }]}>
              {r.map((cell, j) => (
                <Text key={j}>
                  {j > 0 && <Text style={{ color: t.faint }}>{'  ·  '}</Text>}
                  {inline(cell, t, `${j}`)}
                </Text>
              ))}
            </Text>
          ))}
        </View>
      )
    case 'quote':
      return (
        <View style={{ borderLeftWidth: 3, borderLeftColor: t.separator, paddingLeft: 10 }}>
          <Text style={[text, { color: t.muted }]}>{inline(b.inline, t)}</Text>
        </View>
      )
    case 'hr':
      return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.separator }} />
  }
}

/** `repo` (`owner/name`) turns `#123` into a link to it. */
export const Markdown = memo(function Markdown({ children, repo }: { children: string; repo?: string | null }) {
  const t = useTheme()
  const blocks = parseMarkdown(children, repo ? `https://github.com/${repo}/issues/` : undefined)
  return <View style={{ gap: 10 }}>{blocks.map((b, i) => <BlockView key={i} b={b} t={t} />)}</View>
})

const st = StyleSheet.create({
  code: { borderRadius: 12, borderCurve: 'continuous' },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  image: { width: 150, height: 150, borderRadius: 14 },
})
