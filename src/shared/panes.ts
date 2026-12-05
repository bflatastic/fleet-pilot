// Sessions shown side by side on the Sessions page. Pure: the UI store applies these.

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
