// Activity: what the fleet did, newest first. Filter by level; tap a line to open its session.

import SegmentedControl from '@expo/ui/community/segmented-control'
import { FlashList } from '@shopify/flash-list'
import { Stack } from 'expo-router'
import { useMemo, useState } from 'react'

import type { Level } from '@shared/model'

import { ActivityRow } from '@/components/ActivityRow'
import { Connection } from '@/components/Connection'
import { Empty, PAD, Separator } from '@/components/ui'
import { useFleet } from '@/lib/fleet'

const FILTERS: [string, (l: Level) => boolean][] = [
  ['All', () => true],
  ['Problems', (l) => l === 'warning' || l === 'error'],
  ['Done', (l) => l === 'success'],
]

export default function Activity() {
  const [filter, setFilter] = useState(0)
  const [search, setSearch] = useState('')
  const activity = useFleet((s) => s.activity)
  const shown = useMemo(() => {
    const match = FILTERS[filter]![1]
    const q = search.trim().toLowerCase()
    return (activity ?? []).filter((a) => match(a.level) && (!q || a.message.toLowerCase().includes(q)))
  }, [activity, filter, search])
  return (
    <>
      <Stack.Screen options={{ headerSearchBarOptions: { placeholder: 'Search activity', onChangeText: (e) => setSearch(e.nativeEvent.text) } }} />
      <FlashList
        data={shown}
        // An entry the database could not store has id 0, so the position keeps keys unique.
        keyExtractor={(a, i) => (a.id ? String(a.id) : `n${i}`)}
        renderItem={({ item }) => <ActivityRow a={item} />}
        ItemSeparatorComponent={() => <Separator inset={PAD + 28} />}
        ListHeaderComponent={
          <>
            <Connection />
            <SegmentedControl values={FILTERS.map(([l]) => l)} selectedIndex={filter} onChange={(e) => setFilter(e.nativeEvent.selectedSegmentIndex)} style={{ marginHorizontal: PAD, marginBottom: 8, height: 34 }} />
          </>
        }
        ListEmptyComponent={<Empty icon="list.bullet.rectangle" title="Nothing here yet" />}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
      />
    </>
  )
}
