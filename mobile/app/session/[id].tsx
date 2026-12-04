// A conversation, live: the transcript streams in, a waiting question can be answered right under
// it, and the message box continues the session. Stop, pause and resume sit in the header.

import { FlashList } from '@shopify/flash-list'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, StyleSheet, Text, View } from 'react-native'

import type { TranscriptEntry } from '@shared/model'
import { AGENT_LABEL, isLive } from '@shared/model'

import { Composer } from '@/components/Composer'
import { Connection } from '@/components/Connection'
import { QuestionCard } from '@/components/QuestionCard'
import { Entry, Tools } from '@/components/Transcript'
import { Dot, Empty, PAD } from '@/components/ui'
import { runAction } from '@/lib/act'
import { isStopping, sessionActions } from '@/lib/actions'
import { lines, sessionLook, type Line } from '@/lib/derive'
import { current, onTranscript, transcript, useFleet, useStatus } from '@/lib/fleet'
import { money } from '@/lib/format'
import { useTheme } from '@/lib/theme'

/** The conversation: loaded once, then each new entry as it happens. Loaded again after a reconnect. */
function useTranscript(id: string) {
  const [entries, setEntries] = useState<TranscriptEntry[] | null>(null)
  const online = useStatus() === 'online'
  useEffect(() => {
    if (!online) return
    let loaded = false
    const early: TranscriptEntry[] = []
    const append = (list: TranscriptEntry[], e: TranscriptEntry) => (list.some((x) => x.id === e.id) ? list : [...list, e])
    const off = onTranscript((e) => {
      if (e.sessionId !== id) return
      if (loaded) setEntries((cur) => append(cur ?? [], e))
      else early.push(e)
    })
    transcript(id).then(
      (list) => {
        loaded = true
        setEntries(early.reduce(append, list))
      },
      () => setEntries((cur) => cur ?? []),
    )
    return off
  }, [id, online])
  return entries
}

export default function SessionScreen() {
  const t = useTheme()
  const { id } = useLocalSearchParams<{ id: string }>()
  const x = useFleet((s) => s.sessions.find((y) => y.id === id))
  const stopping = useFleet((s) => isStopping(s, id)) ?? false
  const stalled = useFleet((s) => s.stalled.includes(id)) ?? false
  const task = useFleet((s) => (x?.taskId == null ? undefined : s.tasks.find((y) => y.id === x.taskId)))
  const repo = useFleet((s) => s.repos.find((r) => r.id === x?.repoId))
  const questions = useFleet((s) => s.questions)
  const waiting = useMemo(() => (questions ?? []).filter((q) => q.sessionId === id && q.status === 'pending'), [questions, id])
  const entries = useTranscript(id)
  const data = useMemo(() => lines(entries ?? []), [entries])
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((key: string) => setOpen((cur) => {
    const next = new Set(cur)
    if (!next.delete(key)) next.add(key)
    return next
  }), [])

  if (!x) return <Connection full />
  const live = isLive(x.status)
  const working = x.status === 'working' || x.status === 'starting'
  const look = sessionLook(x, stopping, stalled)
  const who = AGENT_LABEL[x.agent]
  const actions = sessionActions(current()!, x)
  const pause = actions.find((a) => a.id === 'pause' || a.id === 'resume')

  return (
    <>
      <Stack.Screen options={{ title: x.title }} />
      <Stack.Toolbar placement="right">
        {live && !stopping && <Stack.Toolbar.Button icon="stop.fill" accessibilityLabel="Stop" onPress={() => runAction(actions, 'stop')} />}
        {pause && <Stack.Toolbar.Button icon={pause.id === 'pause' ? 'pause.fill' : 'play.fill'} accessibilityLabel={pause.title} onPress={() => runAction(actions, pause.id)} />}
        <Stack.Toolbar.Menu icon="ellipsis" title={x.title}>
          {actions
            .filter((a) => a.id !== 'stop' && a !== pause)
            .map((a) => (
              <Stack.Toolbar.MenuAction key={a.id} icon={a.icon} destructive={a.destructive} disabled={a.disabled} onPress={() => runAction(actions, a.id)}>
                {a.title}
              </Stack.Toolbar.MenuAction>
            ))}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <FlashList
          data={data}
          keyExtractor={(l: Line) => l.id}
          getItemType={(l: Line) => (l.tools ? 'tools' : l.entry.kind)}
          renderItem={({ item, index }) =>
            item.tools ? (
              <Tools entries={item.tools} open={open.has(item.id)} active={working && index === data.length - 1} onToggle={() => toggle(item.id)} />
            ) : (
              <Entry e={item.entry} repo={repo?.github} who={item.entry.kind === 'assistant' && data[index - 1]?.entry?.kind !== 'assistant' ? who : null} />
            )
          }
          maintainVisibleContentPosition={{ startRenderingFromBottom: true, autoscrollToBottomThreshold: 0.2, animateAutoScrollToBottom: true }}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="interactive"
          ListHeaderComponent={
            <View style={st.status}>
              <Dot tone={look.tone} />
              <Text style={{ color: t.muted, fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
                {[look.label, repo?.name, task && `task #${task.id}`, x.agent === 'claude' && x.costUsd > 0 && money(x.costUsd)].filter(Boolean).join(' · ')}
              </Text>
              {task && (
                <Text style={{ color: t.primary, fontSize: 13.5 }} onPress={() => router.push(`/task/${task.id}`)}>
                  Task
                </Text>
              )}
            </View>
          }
          ListEmptyComponent={entries ? <Empty icon="bubble.left" title="No messages yet" /> : <ActivityIndicator style={{ marginTop: 40 }} />}
          ListFooterComponent={
            <View style={{ paddingBottom: 12 }}>
              {working && entries && (
                <View style={[st.status, { paddingTop: 8 }]}>
                  <ActivityIndicator size="small" />
                  <Text style={{ color: t.faint, fontSize: 13.5 }}>{who} is working…</Text>
                </View>
              )}
              {waiting.map((q) => (
                <View key={q.id} style={{ paddingHorizontal: PAD, paddingTop: 10 }}>
                  <QuestionCard q={q} inSession />
                </View>
              ))}
            </View>
          }
        />
        <Composer x={x} />
      </KeyboardAvoidingView>
    </>
  )
}

const st = StyleSheet.create({
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: PAD, paddingBottom: 10 },
})
