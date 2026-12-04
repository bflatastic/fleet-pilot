// The app's building blocks, laid out like iOS grouped screens. Screens compose these instead of
// styling ad hoc, so both appearances and every list look the same.

import { MenuView } from '@expo/ui/community/menu'
import { SymbolView } from 'expo-symbols'
import { memo, useCallback, useState, type ReactNode } from 'react'
import { Pressable, RefreshControl, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'

import { runAction, tap, type Action } from '@/lib/act'
import { toneColor, useTheme, type Tone } from '@/lib/theme'

export const RADIUS = 22
export const PAD = 16

export function Icon({ name, size = 17, color, style }: { name: SFSymbol; size?: number; color?: string; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  return <SymbolView name={name} size={size} tintColor={color ?? t.muted} style={[{ width: size, height: size }, style]} />
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  return <View style={[{ backgroundColor: t.card, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden' }, style]}>{children}</View>
}

/** A titled group of rows: the label above, the rows on one card, a note below. */
export function Section({ title, footer, children, style }: { title?: string; footer?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  return (
    <View style={[{ marginHorizontal: PAD, marginBottom: 24 }, style]}>
      {title && <Text style={[s.label, { color: t.muted }]}>{title}</Text>}
      <Card>{children}</Card>
      {footer && <Text style={[s.footer, { color: t.faint }]}>{footer}</Text>}
    </View>
  )
}

export const Label = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => {
  const t = useTheme()
  return <Text style={[s.label, { color: t.muted }, style]}>{children}</Text>
}

export function Separator({ inset = PAD }: { inset?: number }) {
  const t = useTheme()
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.separator, marginLeft: inset }} />
}

/** A tappable row: what is on the left, a title and a line under it, and what is on the right. */
export const Row = memo(function Row({
  title,
  subtitle,
  left,
  right,
  onPress,
  chevron = !!onPress,
  lines = 1,
  titleStyle,
}: {
  title: ReactNode
  subtitle?: ReactNode
  left?: ReactNode
  right?: ReactNode
  onPress?: () => void
  chevron?: boolean
  lines?: number
  titleStyle?: StyleProp<TextStyle>
}) {
  const t = useTheme()
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.fill }]}>
      {left}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={lines} style={[s.title, { color: t.text }, titleStyle]}>
          {title}
        </Text>
        {subtitle != null && subtitle !== '' && (
          <Text numberOfLines={2} style={[s.subtitle, { color: t.muted }]}>
            {subtitle}
          </Text>
        )}
      </View>
      {right}
      {chevron && <Icon name="chevron.right" size={13} color={t.faint} />}
    </Pressable>
  )
})

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const t = useTheme()
  const color = toneColor(t, tone)
  return (
    <View style={[s.badge, { backgroundColor: tone === 'neutral' || tone === 'ghost' ? t.fill : `${color}22` }]}>
      <Text style={[s.badgeText, { color }]} numberOfLines={1}>
        {children}
      </Text>
    </View>
  )
}

export function Dot({ tone }: { tone: Tone }) {
  const t = useTheme()
  return <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: toneColor(t, tone) }} />
}

type ButtonKind = 'primary' | 'secondary' | 'plain' | 'destructive'

/** A capsule button. `primary` is the one answer most likely wanted. */
export function Button({ title, icon, kind = 'secondary', onPress, disabled, style }: { title: string; icon?: SFSymbol; kind?: ButtonKind; onPress: () => void; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  const fg = kind === 'primary' ? t.onPrimary : kind === 'destructive' ? t.error : kind === 'plain' ? t.primary : t.text
  const bg = kind === 'primary' ? t.primary : kind === 'plain' ? 'transparent' : kind === 'destructive' ? `${t.error}1f` : t.fill
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => {
        tap()
        onPress()
      }}
      style={({ pressed }) => [s.button, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }, style]}
    >
      {icon && <Icon name={icon} size={15} color={fg} />}
      <Text style={[s.buttonText, { color: fg }]} numberOfLines={1}>
        {title}
      </Text>
    </Pressable>
  )
}

/** Long-press for the actions, as iOS context menus do. */
export function Menu({ actions, title, children }: { actions: Action[]; title?: string; children: ReactNode }) {
  const t = useTheme()
  return (
    <MenuView
      title={title}
      shouldOpenOnLongPress
      colorScheme={t.dark ? 'dark' : 'light'}
      actions={actions.map((a) => ({ id: a.id, title: a.title, image: a.icon, attributes: { destructive: a.destructive, disabled: a.disabled } }))}
      onPressAction={({ nativeEvent }) => runAction(actions, nativeEvent.event)}
    >
      {children}
    </MenuView>
  )
}

export function Banner({ tone, children, action }: { tone: Tone; children: ReactNode; action?: ReactNode }) {
  const t = useTheme()
  const color = toneColor(t, tone)
  return (
    <View style={[s.banner, { backgroundColor: `${color}1c` }]}>
      {/* A CLI's error can be a whole stack trace: the start says enough on a phone. */}
      <Text style={{ flex: 1, color: t.text, fontSize: 14, lineHeight: 19 }} numberOfLines={4}>
        {children}
      </Text>
      {action}
    </View>
  )
}

export function Empty({ icon, title, body }: { icon: SFSymbol; title: string; body?: string }) {
  const t = useTheme()
  return (
    <View style={s.empty}>
      <Icon name={icon} size={40} color={t.faint} />
      <Text style={[s.emptyTitle, { color: t.text }]}>{title}</Text>
      {body && <Text style={[s.emptyBody, { color: t.muted }]}>{body}</Text>}
    </View>
  )
}

/**
 * Pull to refresh: the spinner shows for as long as the work takes, and at least a moment. Lists
 * take `refreshing` and `onRefresh`; a ScrollView takes `refreshControl`.
 */
export function useRefresh(work: () => unknown) {
  const [refreshing, setRefreshing] = useState(false)
  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await Promise.all([Promise.resolve(work()).catch(() => {}), new Promise((r) => setTimeout(r, 700))])
    setRefreshing(false)
  }, [work])
  return { refreshing, onRefresh, refreshControl: <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> }
}

export const s = StyleSheet.create({
  label: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.3, marginLeft: PAD, marginBottom: 7 },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: PAD, marginTop: 7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: PAD, paddingVertical: 12, minHeight: 50 },
  title: { fontSize: 16, fontWeight: '500' },
  subtitle: { fontSize: 13.5, marginTop: 2, lineHeight: 18 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: '600' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 16, minHeight: 44, borderRadius: 999 },
  buttonText: { fontSize: 15.5, fontWeight: '600' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 18, borderCurve: 'continuous', marginHorizontal: PAD, marginBottom: 12 },
  empty: { alignItems: 'center', paddingHorizontal: 40, paddingVertical: 64, gap: 8 },
  emptyTitle: { fontSize: 19, fontWeight: '600', marginTop: 6 },
  emptyBody: { fontSize: 14.5, textAlign: 'center', lineHeight: 20 },
})
