// Tasks: what runs, waits and finished, in the queue's order. Long-press for the task's actions.

import SegmentedControl from '@expo/ui/community/segmented-control'
import { FlashList } from '@shopify/flash-list'
import { router, Stack } from 'expo-router'
import { memo, useMemo, useState } from 'react'
import { StyleSheet } from 'react-native'

import type { Task, TaskStatus } from '@shared/model'
import { isActive, isTerminal, TASK_STATUS_LABEL } from '@shared/model'

import { Connection } from '@/components/Connection'
import { Swipe } from '@/components/Swipe'
import { Badge, Empty, Menu, PAD, Row, Separator, useRefresh } from '@/components/ui'
import { pick, taskActions } from '@/lib/actions'
import { connect, current, useFleet } from '@/lib/fleet'
import { ago } from '@/lib/format'
import { TASK_TONE } from '@/lib/theme'

const FILTERS: [string, (s: TaskStatus) => boolean][] = [
  ['Active', (s) => isActive(s) || s === 'paused'],
  ['Waiting', (s) => s === 'draft' || s === 'queued'],
  ['Done', isTerminal],
  ['All', () => true],
]
// Running first, then by priority and the queue's order; finished ones newest first.
const order = (a: Task, b: Task) =>
  Number(isTerminal(a.status)) - Number(isTerminal(b.status)) ||
  (isTerminal(a.status) ? (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt) : Number(isActive(b.status)) - Number(isActive(a.status)) || b.priority - a.priority || a.position - b.position)

export const TaskRow = memo(function TaskRow({ task }: { task: Task }) {
  const repo = useFleet((s) => s.repos.find((r) => r.id === task.repoId)?.name)
  const actions = taskActions(current()!, task)
  return (
    <Swipe id={task.id} left={pick(actions, 'approve', 'resume', 'retry', 'again')} right={pick(actions, 'pause', 'cancel')}>
      <Menu actions={actions} title={`#${task.id} ${task.title}`}>
        <Row
          title={task.title}
          subtitle={[`#${task.id}`, repo, task.error && task.status === 'failed' ? task.error : ago(task.updatedAt)].filter(Boolean).join(' · ')}
          right={<Badge tone={TASK_TONE[task.status]}>{TASK_STATUS_LABEL[task.status]}</Badge>}
          onPress={() => router.push(`/task/${task.id}`)}
        />
      </Menu>
    </Swipe>
  )
})

export default function Tasks() {
  const [filter, setFilter] = useState(0)
  const [search, setSearch] = useState('')
  const tasks = useFleet((s) => s.tasks)
  const shown = useMemo(() => {
    const match = FILTERS[filter]![1]
    const q = search.trim().toLowerCase()
    return (tasks ?? []).filter((x) => match(x.status) && (!q || x.title.toLowerCase().includes(q) || String(x.id) === q)).sort(order)
  }, [tasks, filter, search])
  const refresh = useRefresh(connect)
  return (
    <>
      <Stack.Screen options={{ title: 'Tasks', headerSearchBarOptions: { placeholder: 'Search tasks', onChangeText: (e) => setSearch(e.nativeEvent.text) } }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="New task" onPress={() => router.push('/new-task')} />
      </Stack.Toolbar>
      {!tasks ? (
        <Connection full />
      ) : (
        <FlashList
          data={shown}
          keyExtractor={(x) => String(x.id)}
          renderItem={({ item }) => <TaskRow task={item} />}
          ItemSeparatorComponent={() => <Separator />}
          ListHeaderComponent={
            <>
              <Connection />
              <SegmentedControl values={FILTERS.map(([l]) => l)} selectedIndex={filter} onChange={(e) => setFilter(e.nativeEvent.selectedSegmentIndex)} style={st.segments} />
            </>
          }
          ListEmptyComponent={<Empty icon="checklist" title="No tasks here" body="Tasks come from issues and pull requests, non-stop work, or the + button." />}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          refreshing={refresh.refreshing}
          onRefresh={refresh.onRefresh}
        />
      )}
    </>
  )
}

const st = StyleSheet.create({ segments: { marginHorizontal: PAD, marginBottom: 12, height: 34 } })
