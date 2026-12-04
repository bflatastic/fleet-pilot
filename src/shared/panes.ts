// Sessions on screen: how the sidebar lists them under their repositories, and which are shown
// side by side. Pure: the UI store applies these.

import { isLive, type Id, type Repo, type Session } from './model'

/**
 * The list's order: pinned ones first, then the running ones, which keep their place while they
 * work (newest started first); the rest by latest activity.
 */
export const sortSessions = (list: Session[]): Session[] =>
  [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(isLive(b.status)) - Number(isLive(a.status)) || (isLive(a.status) ? b.startedAt - a.startedAt : b.lastActivity - a.lastActivity))

/** The sessions of one repository; `repo` is null for those without one (or whose repository is gone). */
export interface SessionGroup {
  repo: Repo | null
  sessions: Session[]
}

/**
 * The sidebar's groups: every repository in its own order, each with its sessions, then the
 * sessions of no repository. `archived` lists the archived sessions instead of the others.
 */
export function sessionGroups(sessions: Session[], repos: Repo[], archived: boolean): SessionGroup[] {
  const by = new Map<Id | null, Session[]>()
  const known = new Set(repos.map((r) => r.id))
  for (const x of sessions) {
    if (x.archived !== archived) continue
    const key = x.repoId != null && known.has(x.repoId) ? x.repoId : null
    const list = by.get(key)
    if (list) list.push(x)
    else by.set(key, [x])
  }
  const groups: SessionGroup[] = repos.map((repo) => ({ repo, sessions: sortSessions(by.get(repo.id) ?? []) }))
  const loose = by.get(null)
  if (loose) groups.push({ repo: null, sessions: sortSessions(loose) })
  return groups
}

/** The session `step` places from `current` in the groups' order, wrapping around; null when there are none. */
export function stepSession(groups: SessionGroup[], current: string | null, step: 1 | -1): string | null {
  const ids = groups.flatMap((g) => g.sessions.map((x) => x.id))
  if (!ids.length) return null
  const at = current == null ? -1 : ids.indexOf(current)
  if (at < 0) return ids[step > 0 ? 0 : ids.length - 1]!
  return ids[(at + step + ids.length) % ids.length]!
}

/** Most sessions shown side by side: two by two. */
export const MAX_PANES = 4

/** Panes in order, and the one with the focus (the selected session). */
export type Panes = [panes: string[], active: string | null]

/**
 * The sessions on screen. The selected session is the pane with the focus; one selected from
 * elsewhere (a link, the command palette), which is not among the panes, is shown alone.
 */
export const sessionPanes = (active: string | null, panes: string[]): string[] => (active == null ? [] : panes.includes(active) ? panes : [active])

/** A click in the list: focuses the session's pane if it has one, otherwise shows it in the pane that has the focus. */
export function showInPane(active: string | null, panes: string[], id: string): Panes {
  const open = sessionPanes(active, panes)
  return [open.includes(id) ? open : open.length ? open.map((p) => (p === active ? id : p)) : [id], id]
}

/** Adds a session beside the open ones. When every pane is taken it replaces the one with the focus. */
export function openInNewPane(active: string | null, panes: string[], id: string): Panes {
  const open = sessionPanes(active, panes)
  return open.includes(id) || open.length >= MAX_PANES ? showInPane(active, panes, id) : [[...open, id], id]
}

/** Closes one pane; if it had the focus, the focus moves to the last pane that is left. */
export function closeOnePane(active: string | null, panes: string[], id: string): Panes {
  const left = sessionPanes(active, panes).filter((p) => p !== id)
  return [left, active === id ? (left.at(-1) ?? null) : active]
}
