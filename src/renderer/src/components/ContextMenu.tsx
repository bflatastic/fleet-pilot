// The right-click menu: one for the whole app, opened by `openMenu` (see lib/store.ts) with the
// same actions a row's detail panel shows as buttons.

import { Fragment, useLayoutEffect, useRef } from 'react'

import { closeMenu, useUi, type Action } from '../lib/store'

/** Actions as the lines of a daisyUI menu. `before` runs first: what closes the menu they are in. */
export function ActionItems({ items, before }: { items: Action[]; before: () => void }) {
  return items.map((a) => (
    <li key={a.label}>
      <button
        type="button"
        role="menuitem"
        className={a.tone === 'danger' || a.tone === 'caution' ? 'text-error' : ''}
        title={a.hint}
        disabled={a.disabled}
        onClick={() => {
          before()
          a.run()
        }}
      >
        <a.icon size={14} /> {a.label}
      </button>
    </li>
  ))
}

export function ContextMenu() {
  const menu = useUi((u) => u.menu)
  const ref = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Kept inside the window: near the right or bottom edge it moves in.
    el.style.left = `${Math.max(4, Math.min(menu!.x, innerWidth - el.offsetWidth - 4))}px`
    el.style.top = `${Math.max(4, Math.min(menu!.y, innerHeight - el.offsetHeight - 4))}px`
    // The menu takes the focus, so the arrow keys and Escape work at once.
    el.focus()
    const outside = (e: Event) => el.contains(e.target as Node) || closeMenu()
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('wheel', outside, true)
    window.addEventListener('resize', closeMenu)
    window.addEventListener('blur', closeMenu)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('wheel', outside, true)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
    }
  }, [menu])
  if (!menu) return null
  return (
    <ul
      ref={ref}
      role="menu"
      tabIndex={-1}
      className="menu menu-sm fixed z-50 w-60 rounded-box border hairline bg-base-100 p-1 shadow-xl outline-none"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Keys pressed in the menu are the menu's: the app's shortcuts stay out of it.
        e.stopPropagation()
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          closeMenu()
          menu.opener.focus()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const lines = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
          const at = lines.indexOf(document.activeElement as HTMLElement)
          const next = e.key === 'ArrowDown' ? at + 1 : (at < 0 ? lines.length : at) - 1
          lines[(next + lines.length) % lines.length]?.focus()
        }
      }}
    >
      {menu.groups.map((group, i) => (
        <Fragment key={i}>
          {/* An empty line is daisyUI's divider between groups. */}
          {i > 0 && <li />}
          <ActionItems items={group} before={closeMenu} />
        </Fragment>
      ))}
    </ul>
  )
}
