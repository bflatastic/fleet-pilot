// One line of activity. Tapping it opens the session it is about, when there is one.

import { router } from 'expo-router'
import { memo } from 'react'

import type { Activity } from '@shared/model'

import { ago } from '@/lib/format'
import { LEVEL_TONE, toneColor, useTheme } from '@/lib/theme'

import { Icon, Row } from './ui'

const ICON = { info: 'info.circle', success: 'checkmark.circle', warning: 'exclamationmark.triangle', error: 'xmark.octagon' } as const

export const ActivityRow = memo(function ActivityRow({ a }: { a: Activity }) {
  const t = useTheme()
  const session = a.sessionId
  return (
    <Row
      left={<Icon name={ICON[a.level]} size={16} color={toneColor(t, LEVEL_TONE[a.level])} />}
      title={a.message}
      titleStyle={{ fontSize: 15, fontWeight: '400' }}
      lines={3}
      subtitle={`${a.kind} · ${ago(a.at)}`}
      onPress={session ? () => router.push(`/session/${session}`) : undefined}
    />
  )
})
