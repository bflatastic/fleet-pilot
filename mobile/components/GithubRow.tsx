// A pull request or an issue in a list, with its checks at a glance. Long-press for its actions.

import { router } from 'expo-router'
import { memo } from 'react'
import { View } from 'react-native'

import type { Issue, PullRequest } from '@shared/github'
import { hasConflicts, summarizeChecks, type CheckSummary } from '@shared/github'
import type { Id } from '@shared/model'

import { githubActions } from '@/lib/actions'
import { current } from '@/lib/fleet'
import { ago } from '@/lib/format'
import { useTheme } from '@/lib/theme'

import { Badge, Icon, Menu, Row } from './ui'

export function ChecksIcon({ sum }: { sum: CheckSummary }) {
  const t = useTheme()
  if (sum.failed) return <Icon name="xmark.circle.fill" size={17} color={t.error} />
  if (sum.pending) return <Icon name="clock.fill" size={17} color={t.warning} />
  if (sum.passed) return <Icon name="checkmark.circle.fill" size={17} color={t.success} />
  return <Icon name="circle.dotted" size={17} color={t.faint} />
}

export const GithubRow = memo(function GithubRow({ repoId, item, isPr }: { repoId: Id; item: Issue | PullRequest; isPr: boolean }) {
  const pr = isPr ? (item as PullRequest) : null
  return (
    <Menu actions={githubActions(current()!, repoId, item, isPr)} title={`#${item.number} ${item.title}`}>
      <Row
        title={item.title}
        lines={2}
        subtitle={`#${item.number} · ${item.author?.login ?? 'unknown'} · ${ago(Date.parse(item.updatedAt))}`}
        left={pr ? <ChecksIcon sum={summarizeChecks(pr.statusCheckRollup)} /> : <Icon name="smallcircle.filled.circle" size={17} />}
        right={
          pr && (pr.isDraft || hasConflicts(pr) || pr.reviewDecision === 'APPROVED') ? (
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              {pr.isDraft && <Badge tone="ghost">Draft</Badge>}
              {hasConflicts(pr) && <Badge tone="error">Conflicts</Badge>}
              {pr.reviewDecision === 'APPROVED' && <Badge tone="success">Approved</Badge>}
            </View>
          ) : undefined
        }
        onPress={() => router.push(`/item/${repoId}/${item.number}?pr=${isPr ? 1 : 0}`)}
      />
    </Menu>
  )
})
