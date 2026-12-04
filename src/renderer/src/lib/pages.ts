import { ChartGantt, FolderGit2, GitPullRequest, History, Inbox, LayoutDashboard, ListTodo, ScrollText, Settings, SquareTerminal, type LucideIcon } from 'lucide-react'

import type { Page } from './store'

export const PAGE_META: Record<Page, { label: string; icon: LucideIcon }> = {
  overview: { label: 'Overview', icon: LayoutDashboard },
  inbox: { label: 'Inbox', icon: Inbox },
  activity: { label: 'Activity', icon: History },
  github: { label: 'Issues & PRs', icon: GitPullRequest },
  tasks: { label: 'Tasks', icon: ListTodo },
  timeline: { label: 'Timeline', icon: ChartGantt },
  sessions: { label: 'Sessions', icon: SquareTerminal },
  repos: { label: 'Repositories', icon: FolderGit2 },
  rules: { label: 'Rules', icon: ScrollText },
  settings: { label: 'Settings', icon: Settings },
}
