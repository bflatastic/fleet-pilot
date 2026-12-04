// One session in a list: its status, title and where it stands. Long-press for its actions.

import { router } from 'expo-router'
import { memo } from 'react'
import { Text } from 'react-native'

import type { Session } from '@shared/model'
import { AGENT_LABEL } from '@shared/model'

import { sessionActions } from '@/lib/actions'
import { sessionLook } from '@/lib/derive'
import { current, useFleet } from '@/lib/fleet'
import { ago, money } from '@/lib/format'
import { useTheme } from '@/lib/theme'

import { Dot, Menu, Row } from './ui'

export const SessionRow = memo(function SessionRow({ x }: { x: Session }) {
  const t = useTheme()
  // Only this session's flags: the row draws again when they change, not on every update.
  const stopping = useFleet((s) => s.stopping.includes(x.id)) ?? false
  const stalled = useFleet((s) => s.stalled.includes(x.id)) ?? false
  const repo = useFleet((s) => (x.repoId == null ? null : (s.repos.find((r) => r.id === x.repoId)?.name ?? null)))
  const look = sessionLook(x, stopping, stalled)
  const cost = x.agent === 'claude' && x.costUsd > 0 ? ` · ${money(x.costUsd)}` : ''
  return (
    <Menu actions={sessionActions(current()!, x)} title={x.title}>
      <Row
        left={<Dot tone={look.tone} />}
        title={x.pinned ? `📌 ${x.title}` : x.title}
        subtitle={[repo, look.label, ago(x.lastActivity)].filter(Boolean).join(' · ') + cost}
        right={x.agent !== 'claude' ? <Text style={{ color: t.faint, fontSize: 12 }}>{AGENT_LABEL[x.agent]}</Text> : undefined}
        onPress={() => router.push(`/session/${x.id}`)}
      />
    </Menu>
  )
})
