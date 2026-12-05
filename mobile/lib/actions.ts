// What can be done to a session, a task, a pull request or an issue: the same choices as the
// desktop's menus (src/renderer/src/pages), for context menus and the header's menu.

import { router } from 'expo-router'
import { Linking } from 'react-native'

import type { AppState } from '@shared/api'
import type { Issue, MergeMethod, PullRequest, WriteOp } from '@shared/github'
import { hasConflicts, MERGE_METHOD_LABEL } from '@shared/github'
import type { Id, Session, Task } from '@shared/model'
import { AGENT_LABEL, isActive, isLive, isTerminal, WORKFLOW_FIX, WORKFLOW_TRIAGE } from '@shared/model'

import { act, ask, choose, confirm, type Action } from './act'

const some = (list: (Action | false | null | undefined)[]) => list.filter((a): a is Action => !!a)

/** The first of these actions that applies, for a row's swipe. */
export const pick = (actions: Action[], ...ids: string[]) => ids.map((id) => actions.find((a) => a.id === id)).find(Boolean)

export const isStopping = (s: Pick<AppState, 'stopping'>, id: string | null) => id != null && s.stopping.includes(id)

export function sessionActions(s: AppState, x: Session): Action[] {
  const live = isLive(x.status)
  const task = x.taskId != null ? s.tasks.find((t) => t.id === x.taskId) : undefined
  return some([
    live && !isStopping(s, x.id) && { id: 'stop', title: 'Stop', icon: 'stop.circle', destructive: true, run: () => act({ type: 'stopSession', id: x.id }) },
    task && taskActions(s, task).find((a) => a.id === 'pause' || a.id === 'resume'),
    task && { id: 'task', title: `Task #${task.id}`, icon: 'checklist', run: () => router.push(`/task/${task.id}`) },
    !x.archived && { id: 'pin', title: x.pinned ? 'Unpin' : 'Pin to the top', icon: x.pinned ? 'pin.slash' : 'pin', run: () => act({ type: 'pinSession', id: x.id, on: !x.pinned }) },
    !live && { id: 'archive', title: x.archived ? 'Bring back to the list' : 'Archive', icon: x.archived ? 'tray.and.arrow.up' : 'archivebox', run: () => act({ type: 'archiveSession', id: x.id, on: !x.archived }) },
    {
      id: 'rename',
      title: 'Rename',
      icon: 'pencil',
      run: () => ask('Rename session', '', 'Rename', (title) => act({ type: 'renameSession', id: x.id, title })),
    },
    !live && {
      id: 'delete',
      title: 'Delete',
      icon: 'trash',
      destructive: true,
      run: () =>
        confirm(
          `Delete “${x.title}”?`,
          'The conversation is removed from Fleet Pilot for good. Archive it instead to keep it out of the way. Its folder and branch stay on the computer.',
          'Delete',
          () => act({ type: 'deleteSession', id: x.id }),
        ),
    },
  ])
}

export function taskActions(s: AppState, t: Task): Action[] {
  const id = t.id
  return some([
    t.status === 'draft' && { id: 'approve', title: 'Approve', icon: 'checkmark.circle', run: () => act({ type: 'approveTask', id }) },
    t.status === 'paused' && { id: 'resume', title: 'Resume', icon: 'play', run: () => act({ type: 'resumeTask', id }) },
    t.status === 'failed' && { id: 'retry', title: 'Retry', icon: 'arrow.clockwise', run: () => act({ type: 'retryTask', id }) },
    (t.status === 'queued' || isActive(t.status)) && !isStopping(s, t.sessionId) && { id: 'pause', title: 'Pause', icon: 'pause', run: () => act({ type: 'pauseTask', id }) },
    (t.status === 'completed' || t.status === 'cancelled') && { id: 'again', title: 'Run again', icon: 'arrow.clockwise', run: () => act({ type: 'retryTask', id }) },
    !!t.sessionId && { id: 'session', title: 'Open session', icon: 'bubble.left.and.bubble.right', run: () => router.push(`/session/${t.sessionId}`) },
    !isTerminal(t.status) && {
      id: 'cancel',
      title: 'Cancel task',
      icon: 'xmark.circle',
      destructive: true,
      run: () =>
        confirm(`Cancel task #${id}?`, isActive(t.status) ? 'Its running session stops. The worktree and its branch are kept.' : 'The task will not run. You can run it again later.', 'Cancel task', () =>
          act({ type: 'cancelTask', id }),
        ),
    },
    !isActive(t.status) && {
      id: 'delete',
      title: 'Delete',
      icon: 'trash',
      destructive: true,
      run: () => confirm(`Delete task #${id}?`, 'The task and its history are removed from Fleet Pilot. Its worktree, branch and transcripts stay on the computer.', 'Delete', () => act({ type: 'deleteTask', id })),
    },
  ])
}

/** A workflow key, if the developer still has it. */
const workflow = (s: AppState, key: string) => (s.workflows.some((w) => w.key === key) ? key : null)
const write = (repoId: Id, op: WriteOp) => act({ type: 'githubWrite', repoId, op })
const busy = (s: AppState, repoId: Id, n: number, kind: WriteOp['kind']) => s.githubWrites.some((w) => w.repoId === repoId && w.number === n && w.kind === kind)

/** Agent work first, then writes to GitHub, each asked for first. */
export function githubActions(s: AppState, repoId: Id, item: Issue | PullRequest, isPr: boolean): Action[] {
  const n = item.number
  const agent = AGENT_LABEL[s.settings.agent]
  const task = (workflowKey: string | null, startNow: boolean) => act({ type: 'importFromGithub', repoId, number: n, isPr, workflow: workflowKey && workflow(s, workflowKey), startNow })
  const pr = isPr ? (item as PullRequest) : null
  const comment: Action = {
    id: 'comment',
    title: 'Comment…',
    icon: 'text.bubble',
    disabled: busy(s, repoId, n, 'comment'),
    run: () => ask(`Comment on #${n}`, 'Posted on GitHub as you.', 'Comment', (body) => write(repoId, { kind: 'comment', number: n, isPr, body })),
  }
  const close: Action = {
    id: 'close',
    title: 'Close…',
    icon: 'xmark.circle',
    destructive: true,
    disabled: busy(s, repoId, n, isPr ? 'closePr' : 'closeIssue'),
    run: () => ask(`Close #${n}?`, 'An optional comment goes with it.', 'Close', (c) => write(repoId, isPr ? { kind: 'closePr', number: n, comment: c } : { kind: 'closeIssue', number: n, comment: c }), true),
  }
  const open: Action = { id: 'open', title: 'Open on GitHub', icon: 'safari', run: () => Linking.openURL(item.url) }
  if (!pr)
    return [
      { id: 'fix', title: `Fix with ${agent}`, icon: 'wrench.and.screwdriver', run: () => task(WORKFLOW_FIX, true) },
      { id: 'triage', title: 'Triage', icon: 'tag', run: () => task(WORKFLOW_TRIAGE, true) },
      { id: 'task', title: 'Create task', icon: 'plus', run: () => task(null, false) },
      comment,
      open,
      close,
    ]
  const merge = (method: MergeMethod) => write(repoId, { kind: 'merge', number: n, method, deleteBranch: true })
  return [
    { id: 'review', title: `Review with ${agent}`, icon: 'eye', run: () => task('pr-review', true) },
    { id: 'task', title: 'Create task', icon: 'plus', run: () => task(null, false) },
    {
      id: 'merge',
      title: 'Merge…',
      icon: 'arrow.triangle.merge',
      disabled: pr.isDraft || hasConflicts(pr) || busy(s, repoId, n, 'merge'),
      run: () =>
        choose(`Merge #${n}?`, `${pr.title}\n\nIts branch is deleted after the merge.`, (Object.keys(MERGE_METHOD_LABEL) as MergeMethod[]).map((m) => [MERGE_METHOD_LABEL[m], () => merge(m)])),
    },
    {
      id: 'approve',
      title: 'Approve…',
      icon: 'hand.thumbsup',
      disabled: busy(s, repoId, n, 'approve'),
      run: () => ask(`Approve #${n}?`, 'An optional comment goes with the review.', 'Approve', (body) => write(repoId, { kind: 'approve', number: n, body }), true),
    },
    comment,
    open,
    close,
  ]
}
