// Swipe a list row for its everyday action, as in Mail: one on each side, taken from the same
// actions as the row's long-press menu.

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import Swipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'

import { tap, type Action } from '@/lib/act'
import { useTheme } from '@/lib/theme'

import { Icon } from './ui'

/** `id` is the row's item: a recycled row must not show up already open. `bg` is what the row sits on. */
export function Swipe({ id, left, right, bg, children }: { id: string | number; left?: Action; right?: Action; bg?: string; children: ReactNode }) {
  const t = useTheme()
  const ref = useRef<SwipeableMethods>(null)
  useLayoutEffect(() => ref.current?.reset(), [id])
  const button = (a: Action, color: string) => (_p: unknown, _t: unknown, m: SwipeableMethods) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a.title}
      onPress={() => {
        m.close()
        void a.run()
      }}
      style={[st.button, { backgroundColor: color }]}
    >
      {a.icon && <Icon name={a.icon} size={20} color="#fff" />}
      <Text style={st.label} numberOfLines={1}>
        {a.title.split(' ')[0]}
      </Text>
    </Pressable>
  )
  return (
    <Swipeable
      ref={ref}
      friction={2}
      leftThreshold={48}
      rightThreshold={48}
      onSwipeableWillOpen={tap}
      renderLeftActions={left && button(left, t.primary)}
      renderRightActions={right && button(right, right.destructive ? t.error : t.info)}
      childrenContainerStyle={{ backgroundColor: bg ?? t.bg }}
    >
      {children}
    </Swipeable>
  )
}

const st = StyleSheet.create({
  button: { width: 84, alignItems: 'center', justifyContent: 'center', gap: 4 },
  label: { color: '#fff', fontSize: 13, fontWeight: '600' },
})
