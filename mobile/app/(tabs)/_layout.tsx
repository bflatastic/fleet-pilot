// The Liquid Glass tab bar. It shrinks out of the way while a list scrolls down.

import { NativeTabs } from 'expo-router/native-tabs'
import { useMemo } from 'react'

import { decisions } from '@/lib/derive'
import { useFleet } from '@/lib/fleet'
import { useTheme } from '@/lib/theme'

export default function Tabs() {
  const t = useTheme()
  const questions = useFleet((s) => s.questions)
  const tasks = useFleet((s) => s.tasks)
  const waiting = useMemo(() => (questions && tasks ? decisions({ questions, tasks }).length : 0), [questions, tasks])
  return (
    <NativeTabs tintColor={t.primary} minimizeBehavior="onScrollDown">
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Icon sf={{ default: 'gauge.with.needle', selected: 'gauge.with.needle.fill' }} />
        <NativeTabs.Trigger.Label>Overview</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Icon sf={{ default: 'tray', selected: 'tray.fill' }} />
        <NativeTabs.Trigger.Label>Inbox</NativeTabs.Trigger.Label>
        {waiting > 0 && <NativeTabs.Trigger.Badge>{String(waiting)}</NativeTabs.Trigger.Badge>}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="sessions">
        <NativeTabs.Trigger.Icon sf={{ default: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' }} />
        <NativeTabs.Trigger.Label>Sessions</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="tasks">
        <NativeTabs.Trigger.Icon sf={{ default: 'checklist', selected: 'checklist.checked' }} />
        <NativeTabs.Trigger.Label>Tasks</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="github">
        <NativeTabs.Trigger.Icon sf={{ default: 'arrow.triangle.pull', selected: 'arrow.triangle.pull' }} />
        <NativeTabs.Trigger.Label>Issues & PRs</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}
