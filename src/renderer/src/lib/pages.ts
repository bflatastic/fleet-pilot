import { ChartGantt, FolderGit2, Gauge, GitPullRequest, History, Inbox, LayoutDashboard, ListTodo, ScrollText, Settings, SquareTerminal, type LucideIcon } from 'lucide-react'

import type { Page } from './store'

export const PAGE_META: Record<Page, { label: string; icon: LucideIcon }> = {
  overview: { label: 'Overview', icon: LayoutDashboard },
  timeline: { label: 'Timeline', icon: ChartGantt },
  inbox: { label: 'Inbox', icon: Inbox },
  tasks: { label: 'Tasks', icon: ListTodo },
  sessions: { label: 'Sessions', icon: SquareTerminal },
  github: { label: 'Issues & PRs', icon: GitPullRequest },
  repos: { label: 'Repositories', icon: FolderGit2 },
  rules: { label: 'Rules', icon: ScrollText },
  resources: { label: 'Resources', icon: Gauge },
  activity: { label: 'Activity', icon: History },
  settings: { label: 'Settings', icon: Settings },
}
