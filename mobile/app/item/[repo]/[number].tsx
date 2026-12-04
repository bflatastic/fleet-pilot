// A pull request or an issue: its description, checks and reviews, the agents' tasks for it, and
// the same actions as the desktop (agent work, then writes to GitHub that ask first).

import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo } from 'react'
import { ActivityIndicator, Linking, ScrollView, Text, View } from 'react-native'

import { prKey } from '@shared/api'
import type { PullRequest } from '@shared/github'
import { checkLabel, checkState, checkUrl, hasConflicts } from '@shared/github'
import { TASK_STATUS_LABEL } from '@shared/model'

import { Connection } from '@/components/Connection'
import { Markdown } from '@/components/Markdown'
import { Badge, Button, Empty, Icon, PAD, Row, Section, Separator } from '@/components/ui'
import { runAction } from '@/lib/act'
import { githubActions } from '@/lib/actions'
import { current, send, useFleet } from '@/lib/fleet'
import { ago } from '@/lib/format'
import { TASK_TONE, useTheme } from '@/lib/theme'

const CHECK_ICON = { passed: ['checkmark.circle.fill', 'success'], failed: ['xmark.circle.fill', 'error'], pending: ['clock.fill', 'warning'] } as const

export default function ItemScreen() {
  const t = useTheme()
  const params = useLocalSearchParams<{ repo: string; number: string; pr?: string }>()
  const repoId = Number(params.repo)
  const n = Number(params.number)
  const isPr = params.pr !== '0'
  const item = useFleet((s) => (isPr ? s.github[repoId]?.prs : s.github[repoId]?.issues)?.find((x) => x.number === n))
  const repo = useFleet((s) => s.repos.find((r) => r.id === repoId))
  const detail = useFleet((s) => s.prDetails[prKey(repoId, n)])
  const allTasks = useFleet((s) => s.tasks)
  const tasks = useMemo(() => (allTasks ?? []).filter((x) => x.repoId === repoId && x.sourceNumber === n).sort((a, b) => b.createdAt - a.createdAt), [allTasks, repoId, n])
  // A pull request's checks, reviews and files load when it is opened.
  useEffect(() => void (isPr && send({ type: 'loadPrDetail', repoId, number: n }).catch(() => {})), [isPr, repoId, n])

  if (!repo) return <Connection full />
  if (!item) return <Empty icon="questionmark.folder" title={`#${n} is not open`} body="It was merged or closed, or is not among the open items fetched from GitHub." />
  const pr = isPr ? (item as PullRequest) : null
  const full = detail?.status === 'ready' ? detail.value : null
  const checks = full?.statusCheckRollup ?? pr?.statusCheckRollup ?? []
  const actions = githubActions(current()!, repoId, item, isPr)
  const [first, second] = actions

  return (
    <>
      <Stack.Screen options={{ title: `#${n}` }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon="ellipsis" title={item.title}>
          {actions.map((a) => (
            <Stack.Toolbar.MenuAction key={a.id} icon={a.icon} destructive={a.destructive} disabled={a.disabled} onPress={() => runAction(actions, a.id)}>
              {a.title}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={{ paddingHorizontal: PAD, gap: 10, marginBottom: 20 }}>
          <Text style={{ color: t.text, fontSize: 22, fontWeight: '700', lineHeight: 28 }}>{item.title}</Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>
            {repo.name} · {item.author?.login ?? 'unknown'} · updated {ago(Date.parse(item.updatedAt))}
          </Text>
          {pr && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {pr.isDraft && <Badge tone="ghost">Draft</Badge>}
              {hasConflicts(pr) && <Badge tone="error">Conflicts</Badge>}
              {pr.reviewDecision === 'APPROVED' && <Badge tone="success">Approved</Badge>}
              {pr.reviewDecision === 'CHANGES_REQUESTED' && <Badge tone="error">Changes requested</Badge>}
              <Badge tone="neutral">{`${pr.headRefName} → ${pr.baseRefName}`}</Badge>
              {full && <Badge tone="neutral">{`+${full.additions} −${full.deletions} · ${full.changedFiles} files`}</Badge>}
            </View>
          )}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
            {first && <Button title={first.title} icon={first.icon} kind="primary" onPress={() => runAction(actions, first.id)} style={{ flex: 1 }} />}
            {second && <Button title={second.title} icon={second.icon} onPress={() => runAction(actions, second.id)} />}
          </View>
        </View>
        {tasks.length > 0 && (
          <Section title="Agent tasks">
            {tasks.map((x, i) => (
              <View key={x.id}>
                {i > 0 && <Separator />}
                <Row title={x.title} subtitle={`#${x.id} · ${ago(x.createdAt)}`} right={<Badge tone={TASK_TONE[x.status]}>{TASK_STATUS_LABEL[x.status]}</Badge>} onPress={() => router.push(`/task/${x.id}`)} />
              </View>
            ))}
          </Section>
        )}
        {pr && (
          <Section title={`Checks · ${checks.length}`}>
            {!checks.length ? (
              detail?.status === 'loading' ? <ActivityIndicator style={{ padding: PAD }} /> : <Text style={{ color: t.muted, padding: PAD }}>No checks.</Text>
            ) : (
              checks.map((c, i) => {
                const [icon, tone] = CHECK_ICON[checkState(c)]
                const url = checkUrl(c)
                return (
                  <View key={i}>
                    {i > 0 && <Separator inset={PAD + 28} />}
                    <Row left={<Icon name={icon} size={16} color={t[tone]} />} title={checkLabel(c)} titleStyle={{ fontSize: 15 }} onPress={url ? () => Linking.openURL(url) : undefined} />
                  </View>
                )
              })
            )}
          </Section>
        )}
        {(full?.body ?? item.body).trim() !== '' && (
          <Section title="Description">
            <View style={{ padding: PAD }}>
              <Markdown repo={repo.github}>{full?.body ?? item.body}</Markdown>
            </View>
          </Section>
        )}
        {full && full.reviews.length > 0 && (
          <Section title="Reviews">
            {full.reviews.map((r, i) => (
              <View key={i}>
                {i > 0 && <Separator />}
                <Row title={`${r.author?.login ?? 'unknown'} · ${r.state.toLowerCase().replace(/_/g, ' ')}`} subtitle={r.body.slice(0, 300)} lines={1} chevron={false} />
              </View>
            ))}
          </Section>
        )}
      </ScrollView>
    </>
  )
}
