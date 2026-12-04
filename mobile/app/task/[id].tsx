// A task: where it stands, what it was asked to do, what came of it, and its history.

import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo } from 'react'
import { ScrollView, Text, View } from 'react-native'

import { AGENT_LABEL, TASK_STATUS_LABEL } from '@shared/model'

import { Connection } from '@/components/Connection'
import { Markdown } from '@/components/Markdown'
import { Badge, Banner, Button, Menu, PAD, Row, Section, Separator } from '@/components/ui'
import { act, runAction, type Action } from '@/lib/act'
import { taskActions } from '@/lib/actions'
import { current, send, useFleet } from '@/lib/fleet'
import { ago, money } from '@/lib/format'
import { TASK_TONE, useTheme } from '@/lib/theme'

const PRIORITY = ['Low', 'Normal', 'High', 'Urgent']

export default function TaskScreen() {
  const t = useTheme()
  const id = Number(useLocalSearchParams<{ id: string }>().id)
  const task = useFleet((s) => s.tasks.find((x) => x.id === id))
  const repo = useFleet((s) => s.repos.find((r) => r.id === task?.repoId))
  const flow = useFleet((s) => s.workflows.find((w) => w.key === task?.workflow)?.name)
  const events = useFleet((s) => s.taskEvents[id])
  const sessions = useFleet((s) => s.sessions)
  const cost = useMemo(() => (sessions ?? []).reduce((n, x) => n + (x.taskId === id ? x.costUsd : 0), 0), [sessions, id])
  // The history is loaded on demand, then kept current by the engine.
  useEffect(() => void send({ type: 'loadTaskEvents', id }).catch(() => {}), [id])

  if (!task) return <Connection full />
  const actions = taskActions(current()!, task)
  const buttons = actions.filter((a) => !a.destructive && a.id !== 'session')
  const priority: Action[] = PRIORITY.map((label, p) => ({ id: String(p), title: label, icon: p === task.priority ? 'checkmark' : undefined, run: () => act({ type: 'setPriority', id, priority: p }) }))
  const fromGithub = task.sourceNumber != null && task.source !== 'manual' && task.repoId != null

  return (
    <>
      <Stack.Screen options={{ title: `#${task.id}` }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon="ellipsis" title={task.title}>
          {actions.map((a) => (
            <Stack.Toolbar.MenuAction key={a.id} icon={a.icon} destructive={a.destructive} onPress={() => runAction(actions, a.id)}>
              {a.title}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={{ paddingHorizontal: PAD, gap: 10, marginBottom: 18 }}>
          <Text style={{ color: t.text, fontSize: 24, fontWeight: '700' }}>{task.title}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Badge tone={TASK_TONE[task.status]}>{TASK_STATUS_LABEL[task.status]}</Badge>
            <Text style={{ color: t.faint, fontSize: 13.5 }}>
              created {ago(task.createdAt)}
              {task.attempts > 1 ? ` · attempt ${task.attempts}` : ''}
            </Text>
          </View>
          {buttons.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
              {buttons.map((a, i) => (
                <Button key={a.id} title={a.title} icon={a.icon} kind={i === 0 ? 'primary' : 'secondary'} onPress={() => runAction(actions, a.id)} />
              ))}
            </View>
          )}
        </View>
        {task.status === 'blocked' && (
          <Banner tone="warning" action={<Button title="Inbox" kind="plain" onPress={() => router.push('/inbox')} />}>
            {AGENT_LABEL[task.agent]} is waiting for your answer.
          </Banner>
        )}
        {task.error && <Banner tone="error">{task.error}</Banner>}
        <Section title="Details">
          <Row title="Repository" right={<Text style={{ color: t.muted }}>{repo?.name ?? 'None'}</Text>} chevron={false} />
          <Separator />
          <Row title="Workflow" right={<Text style={{ color: t.muted }}>{flow ?? task.workflow ?? 'None'}</Text>} chevron={false} />
          <Separator />
          <Menu actions={priority} title="Priority">
            <Row title="Priority" right={<Text style={{ color: t.muted }}>{PRIORITY[task.priority] ?? 'Normal'}</Text>} chevron={false} />
          </Menu>
          <Separator />
          <Row title="Cost so far" right={<Text style={{ color: t.muted }}>{money(cost)}</Text>} chevron={false} />
          {task.branch && (
            <>
              <Separator />
              <Row title="Branch" right={<Text style={{ color: t.muted, maxWidth: 200 }} numberOfLines={1}>{task.branch}</Text>} chevron={false} />
            </>
          )}
          {fromGithub && (
            <>
              <Separator />
              <Row title={`${task.source === 'pr' ? 'Pull request' : 'Issue'} #${task.sourceNumber}`} onPress={() => router.push(`/item/${task.repoId}/${task.sourceNumber}?pr=${task.source === 'pr' ? 1 : 0}`)} />
            </>
          )}
          {task.sessionId && (
            <>
              <Separator />
              <Row title="Conversation" onPress={() => router.push(`/session/${task.sessionId}`)} />
            </>
          )}
        </Section>
        {task.description.trim() !== '' && (
          <Section title="Instructions">
            <View style={{ padding: PAD }}>
              <Markdown repo={repo?.github}>{task.description}</Markdown>
            </View>
          </Section>
        )}
        {task.result && (
          <Section title="Result">
            <View style={{ padding: PAD }}>
              <Markdown repo={repo?.github}>{task.result}</Markdown>
            </View>
          </Section>
        )}
        {events && events.length > 0 && (
          <Section title="History">
            {[...events].reverse().map((e, i) => (
              <View key={e.id}>
                {i > 0 && <Separator />}
                <Row title={TASK_STATUS_LABEL[e.status]} subtitle={e.note} right={<Text style={{ color: t.faint, fontSize: 13 }}>{ago(e.at)}</Text>} chevron={false} />
              </View>
            ))}
          </Section>
        )}
      </ScrollView>
    </>
  )
}
