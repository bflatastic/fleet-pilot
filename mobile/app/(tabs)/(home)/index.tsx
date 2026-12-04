// Overview: how the fleet is doing at a glance, what is working now, and the latest activity.

import { router, Stack } from 'expo-router'
import { memo, useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'

import type { AppState } from '@shared/api'
import { isLive, nonStopSessions } from '@shared/model'

import { ActivityRow } from '@/components/ActivityRow'
import { Connection } from '@/components/Connection'
import { SessionRow } from '@/components/SessionRow'
import { Banner, Button, Icon, PAD, RADIUS, Section, Separator, useRefresh } from '@/components/ui'
import { act } from '@/lib/act'
import { decisions } from '@/lib/derive'
import { connect, useFleet } from '@/lib/fleet'
import { money, plural, startOfToday } from '@/lib/format'
import { toneColor, useTheme, type Tone } from '@/lib/theme'

const Stat = memo(function Stat({ icon, label, value, sub, tone, href }: { icon: SFSymbol; label: string; value: string | number; sub?: string; tone: Tone; href: Parameters<typeof router.push>[0] }) {
  const t = useTheme()
  return (
    <Pressable onPress={() => router.push(href)} style={({ pressed }) => [st.stat, { backgroundColor: t.card, opacity: pressed ? 0.75 : 1 }]}>
      <View style={st.statHead}>
        <Icon name={icon} size={15} color={toneColor(t, tone)} />
        <Text style={[st.statLabel, { color: t.muted }]} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={[st.statValue, { color: t.text }]}>{value}</Text>
      {sub ? <Text style={[st.statSub, { color: t.faint }]} numberOfLines={1}>{sub}</Text> : null}
    </Pressable>
  )
})

function Banners({ s }: { s: AppState }) {
  const nonStop = Object.keys(s.nonStop).map(Number)
  const names = nonStop.map((id) => s.repos.find((r) => r.id === id)?.name).filter(Boolean)
  return (
    <>
      {s.settings.schedulerPaused && (
        <Banner tone="info" action={<Button title="Resume" kind="plain" onPress={() => act({ type: 'setSchedulerPaused', paused: false })} />}>
          The queue is paused. Running sessions go on; no new tasks start.
        </Banner>
      )}
      {names.length > 0 && (
        <Banner
          tone="success"
          action={<Button title="Stop" kind="plain" onPress={() => act(...nonStop.map((repoId) => ({ type: 'setNonStop' as const, repoId, issues: false as const, prs: false as const })))} />}
        >
          Working non-stop on {names.join(', ')}: {plural(nonStopSessions(s).length, 'agent')} on it, up to {s.settings.maxConcurrent} at a time.
        </Banner>
      )}
      {s.env.claude?.ok === false && <Banner tone="error">Claude Code is unavailable on the computer: {s.env.claude.detail}</Banner>}
      {s.env.gh?.ok === false && <Banner tone="warning">The GitHub CLI is not ready on the computer ({s.env.gh.detail}).</Banner>}
    </>
  )
}

function Overview({ s }: { s: AppState }) {
  const t = useTheme()
  const today = startOfToday()
  const live = useMemo(() => s.sessions.filter((x) => isLive(x.status)), [s.sessions])
  const waiting = useMemo(() => decisions(s).length, [s.questions, s.tasks])
  const counts = useMemo(() => {
    const by = (st: string) => s.tasks.filter((x) => x.status === st)
    return { queued: by('queued').length, failed: by('failed').length, done: by('completed').filter((x) => (x.finishedAt ?? 0) >= today).length }
  }, [s.tasks, today])
  const prs = useMemo(() => Object.values(s.github).reduce((n, g) => n + g.prs.length, 0), [s.github])
  const spent = useMemo(() => s.sessions.reduce((n, x) => n + (x.startedAt >= today ? x.costUsd : 0), 0), [s.sessions, today])
  const refresh = useRefresh(() => {
    connect()
    return act({ type: 'refreshGithub', repoId: null })
  })

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" refreshControl={refresh.refreshControl} contentContainerStyle={{ paddingBottom: 40 }}>
      <Connection />
      <Banners s={s} />
      <View style={st.grid}>
        <Stat icon="cpu" label="Agents busy" value={`${live.length} of ${s.settings.maxConcurrent}`} sub={s.settings.schedulerPaused ? 'queue paused' : `${counts.queued} queued`} tone="primary" href="/sessions" />
        <Stat icon="tray.full" label="Needs you" value={waiting} sub={waiting ? 'open the Inbox' : 'all clear'} tone="warning" href="/inbox" />
        <Stat icon="checkmark.circle" label="Done today" value={counts.done} tone="success" href="/tasks" />
        <Stat icon="xmark.octagon" label="Failed" value={counts.failed} sub={counts.failed ? 'retry from Tasks' : ''} tone="error" href="/tasks" />
        <Stat icon="arrow.triangle.pull" label="Open PRs" value={prs} sub={plural(s.repos.length, 'repository')} tone="info" href="/github" />
        <Stat icon="dollarsign.circle" label="Spent today" value={money(spent)} tone="neutral" href="/sessions" />
      </View>
      <Section title={live.length ? `Working now · ${live.length}` : 'Working now'}>
        {live.length ? (
          live.map((x, i) => (
            <View key={x.id}>
              {i > 0 && <Separator inset={PAD + 21} />}
              <SessionRow x={x} />
            </View>
          ))
        ) : (
          <Text style={[st.none, { color: t.muted }]}>No agent is working. Queued tasks start as slots free up.</Text>
        )}
      </Section>
      <Section title="Recent activity">
        {s.activity.slice(0, 6).map((a, i) => (
          <View key={`${a.id}-${i}`}>
            {i > 0 && <Separator />}
            <ActivityRow a={a} />
          </View>
        ))}
        <Separator />
        <Pressable onPress={() => router.push('/activity')} style={({ pressed }) => [st.more, pressed && { backgroundColor: t.fill }]}>
          <Text style={{ color: t.primary, fontSize: 16 }}>All activity</Text>
        </Pressable>
      </Section>
    </ScrollView>
  )
}

export default function OverviewScreen() {
  const s = useFleet((x) => x)
  return (
    <>
      <Stack.Screen options={{ title: 'Overview' }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="gearshape" accessibilityLabel="Settings" onPress={() => router.push('/settings')} />
      </Stack.Toolbar>
      {s ? <Overview s={s} /> : <Connection full />}
    </>
  )
}

const st = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingHorizontal: PAD, marginBottom: 24 },
  stat: { flexBasis: '47%', flexGrow: 1, padding: 14, borderRadius: RADIUS, borderCurve: 'continuous', gap: 4 },
  statHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statLabel: { fontSize: 13, fontWeight: '600' },
  statValue: { fontSize: 26, fontWeight: '700', fontVariant: ['tabular-nums'] },
  statSub: { fontSize: 12.5 },
  none: { padding: PAD, fontSize: 15, lineHeight: 20 },
  more: { padding: PAD, minHeight: 50, justifyContent: 'center' },
})
