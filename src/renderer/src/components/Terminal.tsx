// A session's terminal: a real shell on the computer, in the session's folder (see
// src/main/engine/terminal.ts). It is loaded on demand, since the terminal screen is a large
// library, and keeps running when this page goes away.

import { FitAddon } from '@xterm/addon-fit'
import { Terminal as Screen } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { CornerDownLeft, Eye, EyeOff, Power, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { AppState, TerminalEvent, TerminalPlace } from '../../../shared/api'
import type { Session } from '../../../shared/model'
import { ui } from '../lib/store'
import { useMedia } from '../lib/web-api'
import { Banner, Segmented, Spinner } from './ui'

/** Keys a phone's keyboard lacks, with what a terminal receives for each. */
const KEYS: [label: string, data: string][] = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C']]

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
const themed = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

type Opened = { cwd: string; ended: boolean } | { error: string } | null

/** One terminal on screen. Remounted (by `key`) for another folder or a fresh shell. `lead` and `tail` go at the ends of its toolbar. */
function TerminalScreen({ id, session, place, onRestart, lead, tail }: { id: string; session: string; place: TerminalPlace; onRestart: () => void; lead?: ReactNode; tail?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState<Opened>(null)
  const [line, setLine] = useState('')
  const [hidden, setHidden] = useState(false)
  // A phone gets a line to type in and the keys its keyboard lacks: typing straight into a terminal
  // fights autocorrect there.
  const touch = useMedia('(pointer: coarse)')
  const write = (data: string) => window.api.terminal.write(id, data)

  useEffect(() => {
    // shortcut: colours are read once; a terminal left open across a theme switch keeps the old ones until reopened.
    const screen = new Screen({
      fontFamily: themed('--font-mono'),
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: themed('--color-base-300'), foreground: themed('--color-base-content'), cursor: themed('--color-primary'), selectionBackground: `${themed('--color-primary')}55` },
    })
    const fit = new FitAddon()
    screen.loadAddon(fit)
    // The app's palette (Ctrl K) and the drawer's own toggle (Ctrl J) work from inside the shell too.
    screen.attachCustomKeyEventHandler((e) => !((e.ctrlKey || e.metaKey) && /^[kj]$/i.test(e.key)))
    screen.open(box.current!)
    fit.fit()

    let alive = true
    // Until the terminal answers with what it printed so far, events wait; then only news is shown.
    let end = -1
    const early: TerminalEvent[] = []
    const show = (e: TerminalEvent) => {
      if (e.data != null && (e.at ?? 0) >= end) screen.write(e.data)
      if (e.exit) setOpened((o) => (o && 'cwd' in o ? { ...o, ended: true } : o))
    }
    const off = window.api.terminal.onEvent((e) => {
      if (e.id !== id) return
      if (end < 0) early.push(e)
      else show(e)
    })
    window.api.terminal.open(session, place, screen.cols, screen.rows).then(
      (info) => {
        if (!alive) return
        screen.write(info.output)
        end = info.end
        setOpened({ cwd: info.cwd, ended: false })
        early.forEach(show)
        // A command picked in the conversation is typed in, not run: Enter is the developer's.
        const typed = ui.get().typed
        if (typed?.session === session) {
          window.api.terminal.write(id, typed.command)
          ui.set({ typed: null })
        }
        if (!matchMedia('(pointer: coarse)').matches) screen.focus()
      },
      (e: Error) => alive && setOpened({ error: e.message.replace(/^Error invoking remote method '[\w:]+': (Error: )?/, '') }),
    )
    const typing = screen.onData((data) => window.api.terminal.write(id, data))
    let frame = 0
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        fit.fit()
        window.api.terminal.resize(id, screen.cols, screen.rows)
      })
    })
    resized.observe(box.current!)
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      off()
      typing.dispose()
      resized.disconnect()
      screen.dispose()
    }
  }, [id, session, place])

  const running = opened != null && 'cwd' in opened && !opened.ended
  return (
    <>
      <div className="mb-2 flex min-h-7 items-center gap-2">
        {lead}
        {opened && 'cwd' in opened && (
          <span className="faint min-w-0 flex-1 truncate font-mono text-xs" title={opened.cwd}>
            {opened.cwd}
          </span>
        )}
        {opened && 'cwd' in opened && opened.ended && <span className="muted shrink-0 text-xs">The shell has ended.</span>}
        <span className="flex-1" />
        {running ? (
          <button className="btn btn-ghost btn-xs shrink-0" title="End the shell and whatever runs in it" onClick={() => window.api.terminal.close(id)}>
            <Power size={13} /> End
          </button>
        ) : (
          opened && (
            <button className="btn btn-xs shrink-0" onClick={onRestart}>
              <RotateCcw size={13} /> Start again
            </button>
          )
        )}
        {tail}
      </div>
      {opened && 'error' in opened && <Banner tone="error">{opened.error}</Banner>}
      {!opened && <Spinner label="Opening the terminal…" />}
      <div className={`min-h-40 flex-1 overflow-hidden rounded-field border hairline bg-base-300 p-2 ${opened && 'error' in opened ? 'hidden' : ''}`}>
        <div ref={box} className="size-full" />
      </div>
      {touch && running && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-1">
            {KEYS.map(([label, data]) => (
              <button key={label} type="button" className="btn btn-xs min-w-9" onClick={() => write(data)}>
                {label}
              </button>
            ))}
          </div>
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              write(`${line}\r`)
              setLine('')
            }}
          >
            <input
              type={hidden ? 'password' : 'text'}
              className="input input-sm min-w-0 flex-1 font-mono"
              aria-label="Type into the terminal"
              placeholder="Type here; Enter sends it"
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={line}
              onChange={(e) => setLine(e.target.value)}
            />
            <button type="button" className="btn btn-ghost btn-sm btn-square shrink-0" title={hidden ? 'Show what you type' : 'Hide what you type, for a password'} aria-label={hidden ? 'Show what you type' : 'Hide what you type'} aria-pressed={hidden} onClick={() => setHidden(!hidden)}>
              {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
            <button className="btn btn-primary btn-sm btn-square shrink-0" title="Send, then Enter" aria-label="Send, then Enter">
              <CornerDownLeft size={15} />
            </button>
          </form>
        </div>
      )}
    </>
  )
}

/** A session's terminal: its shell in the task's folder, or in the repository's own checkout. `tail`: buttons at the end of its toolbar. */
export default function SessionTerminal({ s, x, tail }: { s: AppState; x: Session; tail?: ReactNode }) {
  const project = s.repos.find((r) => r.id === x.repoId)?.path
  const [place, setPlace] = useState<TerminalPlace>('task')
  const [round, setRound] = useState(0)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TerminalScreen
        key={`${place}:${round}`}
        id={`${x.id}:${place}`}
        session={x.id}
        place={place}
        onRestart={() => setRound(round + 1)}
        // A session that works in the checkout itself has one folder.
        lead={project && !samePath(project, x.cwd) && <Segmented<TerminalPlace> value={place} onChange={setPlace} options={[['task', 'Task folder'], ['project', 'Project folder']]} />}
        tail={tail}
      />
    </div>
  )
}
