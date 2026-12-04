// Inbox: everything that waits on you. Tasks to approve, then questions, permissions, plans,
// review outcomes and blocked actions from every session, answered in place.

import SegmentedControl from '@expo/ui/community/segmented-control'
import { FlashList } from '@shopify/flash-list'
import { router, Stack } from 'expo-router'
import { memo, useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'

import type { Question, Task } from '@shared/model'
import { questionSummary } from '@shared/model'

import { Connection } from '@/components/Connection'
import { QUESTION_ICON, QuestionCard } from '@/components/QuestionCard'
import { Badge, Button, Card, Empty, Icon, Menu, PAD, Row, Separator } from '@/components/ui'
import { act } from '@/lib/act'
import { taskActions } from '@/lib/actions'
import { decisions } from '@/lib/derive'
import { current, useFleet } from '@/lib/fleet'
import { ago, plural } from '@/lib/format'
import { useTheme } from '@/lib/theme'

const Draft = memo(function Draft({ task }: { task: Task }) {
  const t = useTheme()
  const repo = useFleet((s) => s.repos.find((r) => r.id === task.repoId)?.name)
  return (
    <Menu actions={taskActions(current()!, task)} title={`#${task.id} ${task.title}`}>
      <Row
        left={<Icon name="checklist" size={17} color={t.info} />}
        title={task.title}
        subtitle={`#${task.id} · ${repo ?? 'No repository'} · ${ago(task.createdAt)}`}
        onPress={() => router.push(`/task/${task.id}`)}
        chevron={false}
        right={<Button title="Approve" kind="primary" style={{ minHeight: 34, paddingHorizontal: 14 }} onPress={() => act({ type: 'approveTask', id: task.id })} />}
      />
    </Menu>
  )
})

const Resolved = memo(function Resolved({ q }: { q: Question }) {
  const t = useTheme()
  const session = useFleet((s) => s.sessions.find((x) => x.id === q.sessionId)?.title)
  return (
    <Row
      left={<Icon name={QUESTION_ICON[q.kind]} size={16} color={t.faint} />}
      title={questionSummary(q)}
      titleStyle={{ fontSize: 15 }}
      subtitle={`${(q.answer ?? 'No answer (session ended)').replace(/\n/g, ' · ')}\n${session ?? ''} · ${ago(q.resolvedAt ?? q.createdAt)}`}
      right={<Badge tone={q.status === 'answered' ? 'success' : 'ghost'}>{q.status === 'answered' ? 'Answered' : 'Expired'}</Badge>}
      onPress={() => router.push(`/session/${q.sessionId}`)}
      chevron={false}
    />
  )
})

function Pending({ questions, tasks, search }: { questions: Question[]; tasks: Task[]; search: string }) {
  const t = useTheme()
  const all = useMemo(() => decisions({ questions, tasks }), [questions, tasks])
  const q = search.toLowerCase()
  const shown = q ? all.filter((d) => (d.kind === 'task' ? d.task.title : questionSummary(d.q)).toLowerCase().includes(q)) : all
  const drafts = shown.flatMap((d) => (d.kind === 'task' ? [d.task] : []))
  const asks = shown.flatMap((d) => (d.kind === 'question' ? [d.q] : []))
  if (!shown.length) return <Empty icon="tray" title={all.length ? 'Nothing matches' : 'Inbox zero'} body="Tasks to approve, and every question, permission, plan or blocked action from any session, land here." />
  // Few, and each with its own answer being typed: a plain list keeps every card's state its own.
  return (
    <View style={{ gap: 14, paddingHorizontal: PAD }}>
      {drafts.length > 0 && (
        <View>
          <View style={st.groupHead}>
            <Text style={[st.groupTitle, { color: t.muted }]}>{`Approve ${plural(drafts.length, 'task')}`.toUpperCase()}</Text>
            {drafts.length > 1 && <Button title="Approve all" kind="plain" style={{ minHeight: 30 }} onPress={() => act(...drafts.map((d) => ({ type: 'approveTask' as const, id: d.id })))} />}
          </View>
          <Card>
            {drafts.map((d, i) => (
              <View key={d.id}>
                {i > 0 && <Separator inset={PAD + 29} />}
                <Draft task={d} />
              </View>
            ))}
          </Card>
        </View>
      )}
      {asks.map((x) => <QuestionCard key={x.id} q={x} />)}
    </View>
  )
}

export default function Inbox() {
  const [tab, setTab] = useState(0)
  const [search, setSearch] = useState('')
  const questions = useFleet((s) => s.questions)
  const tasks = useFleet((s) => s.tasks)
  const resolved = useMemo(() => {
    const q = search.toLowerCase()
    return (questions ?? []).filter((x) => x.status !== 'pending' && (!q || questionSummary(x).toLowerCase().includes(q))).slice(0, 300)
  }, [questions, search])
  const header = (
    <>
      <Connection />
      <SegmentedControl values={['Pending', 'Resolved']} selectedIndex={tab} onChange={(e) => setTab(e.nativeEvent.selectedSegmentIndex)} style={st.segments} />
    </>
  )
  return (
    <>
      <Stack.Screen options={{ title: 'Inbox', headerSearchBarOptions: { placeholder: 'Filter', onChangeText: (e) => setSearch(e.nativeEvent.text), hideWhenScrolling: true } }} />
      {!questions || !tasks ? (
        <Connection full />
      ) : tab === 0 ? (
        <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingBottom: 40 }}>
          {header}
          <Pending questions={questions} tasks={tasks} search={search} />
        </ScrollView>
      ) : (
        <FlashList
          data={resolved}
          keyExtractor={(q) => String(q.id)}
          renderItem={({ item }) => <Resolved q={item} />}
          ItemSeparatorComponent={() => <Separator inset={PAD + 28} />}
          ListHeaderComponent={header}
          ListEmptyComponent={<Empty icon="clock.arrow.circlepath" title="No past decisions yet" />}
          contentInsetAdjustmentBehavior="automatic"
        />
      )}
    </>
  )
}

const st = StyleSheet.create({
  segments: { marginHorizontal: PAD, marginBottom: 16, height: 34 },
  groupHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7, minHeight: 30 },
  groupTitle: { fontSize: 13, fontWeight: '600', letterSpacing: 0.3, marginLeft: PAD },
})
