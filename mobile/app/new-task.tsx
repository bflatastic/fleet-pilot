// A new task, as a sheet: what to do and where. It waits for approval unless told to start.

import { router } from 'expo-router'
import { useState } from 'react'
import { ScrollView, Switch, Text, TextInput, View } from 'react-native'

import type { Id } from '@shared/model'

import { Button, Menu, PAD, Row, Section, Separator } from '@/components/ui'
import { act } from '@/lib/act'
import { useFleet } from '@/lib/fleet'
import { useTheme } from '@/lib/theme'

export default function NewTask() {
  const t = useTheme()
  const repos = useFleet((s) => s.repos) ?? []
  const requireApproval = useFleet((s) => s.settings.requireApproval) ?? true
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [repoId, setRepoId] = useState<Id | null>(repos[0]?.id ?? null)
  const [startNow, setStartNow] = useState(!requireApproval)
  const field = { color: t.text, fontSize: 16, padding: PAD }

  const create = async () => {
    const ok = await act({
      type: 'createTask',
      task: { title: title.trim(), description: description.trim(), repoId, workflow: null, priority: 1, source: 'manual', sourceNumber: null, sourceUrl: null, approved: startNow, dependsOn: [] },
    })
    if (ok) router.back()
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" contentContainerStyle={{ paddingTop: 12, paddingBottom: 40 }}>
      <Section>
        <TextInput placeholder="Title" placeholderTextColor={t.faint} value={title} onChangeText={setTitle} style={field} autoFocus returnKeyType="next" />
        <Separator />
        <TextInput placeholder="What should the agent do?" placeholderTextColor={t.faint} value={description} onChangeText={setDescription} multiline style={[field, { minHeight: 140, textAlignVertical: 'top' }]} />
      </Section>
      <Section footer={startNow ? 'It goes in the queue and starts when an agent is free.' : 'It waits in the Inbox until you approve it.'}>
        <Menu actions={[{ id: 'none', title: 'No repository', run: () => setRepoId(null) }, ...repos.map((r) => ({ id: String(r.id), title: r.name, icon: r.id === repoId ? ('checkmark' as const) : undefined, run: () => setRepoId(r.id) }))]} title="Repository">
          <Row title="Repository" right={<Text style={{ color: t.muted }}>{repos.find((r) => r.id === repoId)?.name ?? 'None'}</Text>} chevron={false} />
        </Menu>
        <Separator />
        <Row title="Start without approval" right={<Switch value={startNow} onValueChange={setStartNow} trackColor={{ true: t.primary }} />} chevron={false} />
      </Section>
      <View style={{ paddingHorizontal: PAD }}>
        <Button title="Create task" kind="primary" icon="plus" disabled={!title.trim()} onPress={create} />
      </View>
    </ScrollView>
  )
}
