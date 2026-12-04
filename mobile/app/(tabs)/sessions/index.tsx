// Sessions: every conversation, pinned and working ones first. Archived ones show when searched for.

import { FlashList } from '@shopify/flash-list'
import { Stack } from 'expo-router'
import { useMemo, useState } from 'react'

import { Connection } from '@/components/Connection'
import { SessionRow } from '@/components/SessionRow'
import { Empty, PAD, Separator, useRefresh } from '@/components/ui'
import { sessionOrder } from '@/lib/derive'
import { connect, useFleet } from '@/lib/fleet'

export default function Sessions() {
  const [search, setSearch] = useState('')
  const sessions = useFleet((s) => s.sessions)
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (sessions ?? []).filter((x) => (q ? x.title.toLowerCase().includes(q) : !x.archived)).sort(sessionOrder)
  }, [sessions, search])
  const refresh = useRefresh(connect)
  return (
    <>
      <Stack.Screen options={{ title: 'Sessions', headerSearchBarOptions: { placeholder: 'Search sessions', onChangeText: (e) => setSearch(e.nativeEvent.text) } }} />
      {!sessions ? (
        <Connection full />
      ) : (
        <FlashList
          data={shown}
          keyExtractor={(x) => x.id}
          renderItem={({ item }) => <SessionRow x={item} />}
          ItemSeparatorComponent={() => <Separator inset={PAD + 21} />}
          ListHeaderComponent={<Connection />}
          ListEmptyComponent={<Empty icon="bubble.left.and.bubble.right" title={search ? 'No session matches' : 'No sessions yet'} body="Sessions start when tasks run, or from the computer." />}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          refreshing={refresh.refreshing}
          onRefresh={refresh.onRefresh}
        />
      )}
    </>
  )
}
