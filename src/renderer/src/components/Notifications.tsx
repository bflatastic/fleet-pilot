// On a phone, activity that needs you collects behind a bell in the title bar instead of popping
// up as toasts. Opening the menu marks everything in it as seen.

import { Bell } from 'lucide-react'
import { useMemo, useState } from 'react'

import type { AppState } from '../../../shared/api'
import { interrupts } from '../../../shared/model'
import { go, ui, useUi } from '../lib/store'
import { ActivityRow } from '../pages/Activity'
import { IconButton } from './TitleBar'

const SHOWN = 30

export function NotificationBell({ s }: { s: AppState }) {
  const [open, setOpen] = useState(false)
  const seen = useUi((u) => u.notesSeen) ?? 0
  const notes = useMemo(() => s.activity.filter(interrupts).slice(0, SHOWN), [s.activity])
  const unread = notes.filter((a) => a.id > seen).length
  const toggle = () => {
    if (!open && notes[0]) ui.set({ notesSeen: notes[0].id })
    setOpen(!open)
  }
  return (
    <>
      <IconButton title={unread ? `Notifications, ${unread} new` : 'Notifications'} onClick={toggle} expanded={open} className="relative md:hidden">
        <Bell size={16} />
        {!!unread && (
          <span className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-content tabular-nums">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </IconButton>
      {open && (
        <>
          <div className="no-drag fixed inset-0 z-40" onClick={() => setOpen(false)} />
          {/* Any choice closes the menu: a row opens its session or task. */}
          <div className="no-drag surface fixed top-11 right-3 left-3 z-50 flex max-h-[70vh] flex-col p-1.5 shadow-2xl animate-in md:hidden" onClick={() => setOpen(false)}>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {notes.length ? notes.map((a) => <ActivityRow key={a.id} a={a} s={s} />) : <p className="faint px-3 py-6 text-center text-sm">Nothing needs you right now.</p>}
            </div>
            <button className="btn btn-ghost btn-sm mt-1 shrink-0" onClick={() => go('activity')}>
              All activity
            </button>
          </div>
        </>
      )}
    </>
  )
}
