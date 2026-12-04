// Settings: this iPhone (notifications, the computer it is paired with) and the fleet's main
// switches. The rest is set at the computer.

import Constants from 'expo-constants'
import { router } from 'expo-router'
import { useState } from 'react'
import { Linking, ScrollView, Switch, Text } from 'react-native'

import { MERGE_POLICY_LABEL, type MergePolicy } from '@shared/model'

import { Menu, Row, Section, Separator } from '@/components/ui'
import { act, confirm, failed } from '@/lib/act'
import { unpair, useFleet, useLink, useStatus } from '@/lib/fleet'
import { canPush, disablePush, enablePush } from '@/lib/push'
import { useTheme } from '@/lib/theme'

const STATUS = { online: 'Connected', connecting: 'Connecting…', offline: 'Not reachable' } as const

function Notifications() {
  const t = useTheme()
  const link = useLink()
  const on = useFleet((s) => s.devices.find((d) => d.id === link?.device)?.push) ?? false
  const [busy, setBusy] = useState(false)
  const set = async (want: boolean) => {
    setBusy(true)
    try {
      if (want && !(await enablePush()))
        confirm('Notifications are off for Fleet Pilot', 'Turn them on in the iPhone’s Settings, then come back.', 'Open Settings', () => Linking.openSettings(), false)
      if (!want) await disablePush()
    } catch (e) {
      failed(e)
    }
    setBusy(false)
  }
  return (
    <Section
      title="This iPhone"
      footer={canPush ? 'A notification when an agent needs you, an action is blocked, a pull request is merged or a task fails. It carries a title and the session’s name only.' : 'This build has no EAS project, so it can’t get notifications. See mobile/README.md.'}
    >
      <Row title="Notifications" right={<Switch value={on} disabled={!canPush || busy} onValueChange={set} trackColor={{ true: t.primary }} />} chevron={false} />
    </Section>
  )
}

export default function Settings() {
  const t = useTheme()
  const link = useLink()
  const status = useStatus()
  const settings = useFleet((s) => s.settings)
  if (!settings) return null
  const merge: { id: MergePolicy; title: string; run: () => unknown; icon?: 'checkmark' }[] = (Object.keys(MERGE_POLICY_LABEL) as MergePolicy[]).map((id) => ({
    id,
    title: MERGE_POLICY_LABEL[id],
    icon: id === settings.mergePolicy ? 'checkmark' : undefined,
    run: () => act({ type: 'updateSettings', settings: { mergePolicy: id } }),
  }))
  const agents = [1, 2, 3, 4, 5, 6, 8, 10].map((n) => ({
    id: String(n),
    title: String(n),
    icon: n === settings.maxConcurrent ? ('checkmark' as const) : undefined,
    run: () => act({ type: 'updateSettings', settings: { maxConcurrent: n } }),
  }))
  const detail = (text: string) => <Text style={{ color: t.muted, fontSize: 15 }} numberOfLines={1}>{text}</Text>

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingBottom: 40 }}>
      <Notifications />
      <Section title="Fleet" footer="Changes apply on the computer at once.">
        <Row title="Queue" right={<Switch value={!settings.schedulerPaused} onValueChange={(on) => void act({ type: 'setSchedulerPaused', paused: !on })} trackColor={{ true: t.primary }} />} subtitle={settings.schedulerPaused ? 'Paused: no new tasks start' : 'Tasks start as agents free up'} chevron={false} />
        <Separator />
        <Menu actions={agents} title="Agents at a time">
          <Row title="Agents at a time" right={detail(String(settings.maxConcurrent))} chevron={false} />
        </Menu>
        <Separator />
        <Row title="Approve new tasks" right={<Switch value={settings.requireApproval} onValueChange={(requireApproval) => void act({ type: 'updateSettings', settings: { requireApproval } })} trackColor={{ true: t.primary }} />} chevron={false} />
        <Separator />
        <Menu actions={merge} title="Pull request merges">
          <Row title="PR merges" right={detail(MERGE_POLICY_LABEL[settings.mergePolicy])} chevron={false} />
        </Menu>
      </Section>
      <Section title="Computer" footer="Reached through Tailscale. Remove this iPhone in the computer’s Settings → Phone access to lock it out.">
        <Row title={link?.url.replace(/^https?:\/\//, '') ?? ''} subtitle={STATUS[status]} chevron={false} />
        <Separator />
        <Row title="Pair again" titleStyle={{ color: t.primary }} onPress={() => router.push('/pair')} chevron={false} />
        <Separator />
        <Row
          title="Unpair this iPhone"
          titleStyle={{ color: t.error }}
          chevron={false}
          onPress={() => confirm('Unpair this iPhone?', 'It forgets the computer. To use it again, pair with a new code from the computer’s Settings.', 'Unpair', unpair)}
        />
      </Section>
      <Text style={{ color: t.faint, textAlign: 'center', fontSize: 13 }}>Fleet Pilot {Constants.expoConfig?.version}</Text>
    </ScrollView>
  )
}
