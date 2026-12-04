// Issues & PRs: every repository's open pull requests or issues, newest first, grouped by
// repository. A repository's menu works it non-stop. Pull down to fetch from GitHub again.

import SegmentedControl from '@expo/ui/community/segmented-control'
import { FlashList } from '@shopify/flash-list'
import { Stack } from 'expo-router'
import { memo, useMemo, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import type { AppState } from '@shared/api'
import type { Issue, PullRequest } from '@shared/github'
import type { Id, Repo } from '@shared/model'
import { WORKFLOW_TRIAGE } from '@shared/model'

import { Connection } from '@/components/Connection'
import { GithubRow } from '@/components/GithubRow'
import { Badge, Empty, Icon, Menu, PAD, Separator, useRefresh } from '@/components/ui'
import { act } from '@/lib/act'
import { current, useFleet } from '@/lib/fleet'
import { useTheme } from '@/lib/theme'

type Item = { type: 'repo'; repo: Repo; count: number; loading: boolean } | { type: 'item'; repoId: Id; item: Issue | PullRequest }

/** Starts or stops non-stop work with the workflows the desktop suggests. */
const nonStopAction = (s: AppState, repoId: Id) => {
  const on = !!s.nonStop[repoId]
  const usual = (key: string) => (s.workflows.some((w) => w.key === key) ? key : '')
  return {
    id: 'nonstop',
    title: on ? 'Stop working non-stop' : 'Work on it non-stop',
    icon: on ? ('stop.circle' as const) : ('infinity' as const),
    destructive: on,
    run: () => act({ type: 'setNonStop', repoId, issues: on ? false : usual(WORKFLOW_TRIAGE), prs: on ? false : usual('pr-review') }),
  }
}

const RepoHeader = memo(function RepoHeader({ repo, count, loading }: { repo: Repo; count: number; loading: boolean }) {
  const t = useTheme()
  const nonStop = useFleet((s) => !!s.nonStop[repo.id])
  return (
    <Menu actions={[nonStopAction(current()!, repo.id), { id: 'refresh', title: 'Fetch from GitHub', icon: 'arrow.clockwise', run: () => act({ type: 'refreshGithub', repoId: repo.id }) }]} title={repo.github ?? repo.name}>
      <View style={[st.repo, { backgroundColor: t.bg }]}>
        <Icon name="folder" size={14} color={t.muted} />
        <Text style={[st.repoName, { color: t.text }]} numberOfLines={1}>
          {repo.name}
        </Text>
        <Text style={{ color: t.faint, fontSize: 13 }}>{loading ? 'fetching…' : count}</Text>
        {nonStop && <Badge tone="success">Non-stop</Badge>}
      </View>
    </Menu>
  )
})

export default function Github() {
  const [tab, setTab] = useState(0)
  const [search, setSearch] = useState('')
  const github = useFleet((s) => s.github)
  const repos = useFleet((s) => s.repos)
  const isPr = tab === 0
  const data = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (repos ?? []).flatMap((repo): Item[] => {
      const g = github?.[repo.id]
      if (!g) return []
      const list = (isPr ? g.prs : g.issues).filter((x: Issue | PullRequest) => !q || x.title.toLowerCase().includes(q) || `#${x.number}` === q || String(x.number) === q)
      if (!list.length && !g.loading) return []
      const sorted = [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      return [{ type: 'repo', repo, count: list.length, loading: g.loading }, ...sorted.map((item): Item => ({ type: 'item', repoId: repo.id, item }))]
    })
  }, [github, repos, isPr, search])
  const headers = useMemo(() => data.flatMap((x, i) => (x.type === 'repo' ? [i] : [])), [data])
  const refresh = useRefresh(() => act({ type: 'refreshGithub', repoId: null }))
  return (
    <>
      <Stack.Screen options={{ title: 'Issues & PRs', headerSearchBarOptions: { placeholder: 'Search by title or number', onChangeText: (e) => setSearch(e.nativeEvent.text) } }} />
      {!github ? (
        <Connection full />
      ) : (
        <FlashList
          data={data}
          keyExtractor={(x) => (x.type === 'repo' ? `r${x.repo.id}` : `${x.repoId}:${x.item.number}`)}
          getItemType={(x) => x.type}
          renderItem={({ item, index }) =>
            item.type === 'repo' ? (
              <RepoHeader repo={item.repo} count={item.count} loading={item.loading} />
            ) : (
              <View>
                {data[index - 1]?.type === 'item' && <Separator inset={PAD + 29} />}
                <GithubRow repoId={item.repoId} item={item.item} isPr={isPr} />
              </View>
            )
          }
          stickyHeaderIndices={headers}
          ListHeaderComponent={
            <>
              <Connection />
              <SegmentedControl values={['Pull requests', 'Issues']} selectedIndex={tab} onChange={(e) => setTab(e.nativeEvent.selectedSegmentIndex)} style={st.segments} />
            </>
          }
          ListEmptyComponent={<Empty icon={isPr ? 'arrow.triangle.pull' : 'smallcircle.filled.circle'} title={isPr ? 'No open pull requests' : 'No open issues'} body="Repositories on GitHub show their open items here. Pull down to fetch again." />}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          refreshing={refresh.refreshing}
          onRefresh={refresh.onRefresh}
        />
      )}
    </>
  )
}

const st = StyleSheet.create({
  segments: { marginHorizontal: PAD, marginBottom: 8, height: 34 },
  repo: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: PAD, paddingTop: 16, paddingBottom: 8 },
  repoName: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
})
