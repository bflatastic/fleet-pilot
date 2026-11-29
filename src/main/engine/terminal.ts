// Terminals: a real shell (a pseudo-terminal) in a session's folder, for what only the developer
// can do there: a command that asks for a password, a login, a quick look. The window and the
// phone type into the same one. It outlives the page that opened it; a page that opens later is
// handed what it printed meanwhile. Nothing typed or printed here reaches an agent or the history.

import * as pty from 'node-pty'

import type { TerminalEvent, TerminalInfo } from '../../shared/api'
import { killTree } from './claude'

// shortcut: the kept output is cut by length, so a long one may start inside an escape sequence; cut at a line if that shows.
const KEPT_OUTPUT = 200_000
const SHELL: [string, string[]] = process.platform === 'win32' ? ['powershell.exe', ['-NoLogo']] : [process.env.SHELL || 'bash', []]
/** A screen size a page reports, kept to what a terminal can be. */
const size = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(500, Math.max(2, Math.floor(n))) : fallback)

interface Running {
  shell: pty.IPty
  cwd: string
  output: string
  /** Output not sent on yet: a build prints faster than it is worth sending piece by piece. */
  unsent: string
  /** How much has been sent on in all. */
  sent: number
  timer: NodeJS.Timeout | null
  flush(): void
}

export class Terminals {
  private running = new Map<string, Running>()

  constructor(private emit: (e: TerminalEvent) => void) {}

  /** The terminal `id`, with its output so far; started in `cwd` when it is not running. */
  open(id: string, cwd: string, cols: unknown, rows: unknown): TerminalInfo {
    const known = this.running.get(id)
    if (known) {
      this.resize(id, cols, rows)
      // Everything in `output` has then been sent, so a page can tell what it already has.
      known.flush()
      return { id, cwd: known.cwd, output: known.output, end: known.sent }
    }
    const shell = pty.spawn(SHELL[0], SHELL[1], { name: 'xterm-256color', cols: size(cols, 80), rows: size(rows, 24), cwd, env: process.env as Record<string, string> })
    const flush = () => {
      if (t.timer) clearTimeout(t.timer)
      t.timer = null
      if (!t.unsent) return
      this.emit({ id, data: t.unsent, at: t.sent })
      t.sent += t.unsent.length
      t.unsent = ''
    }
    const t: Running = { shell, cwd, output: '', unsent: '', sent: 0, timer: null, flush }
    shell.onData((data) => {
      t.output = (t.output + data).slice(-KEPT_OUTPUT)
      t.unsent += data
      t.timer ??= setTimeout(flush, 16)
    })
    shell.onExit(() => {
      flush()
      // Only if it is still the one under this name: a new one may have been opened since.
      if (this.running.get(id) === t) this.running.delete(id)
      this.emit({ id, exit: true })
    })
    this.running.set(id, t)
    return { id, cwd, output: '', end: 0 }
  }

  write(id: string, data: unknown) {
    if (typeof data === 'string') this.running.get(id)?.shell.write(data)
  }

  resize(id: string, cols: unknown, rows: unknown) {
    try {
      this.running.get(id)?.shell.resize(size(cols, 80), size(rows, 24))
    } catch {
      // The shell ended in the meantime.
    }
  }

  /** Ends the shell and whatever runs in it. */
  close(id: string) {
    const shell = this.running.get(id)?.shell
    if (!shell) return
    // On Windows the library is only sure to end the shell itself; a server started in it must go too.
    if (process.platform === 'win32') killTree(shell.pid)
    else shell.kill()
  }

  closeAll() {
    for (const id of [...this.running.keys()]) this.close(id)
  }
}
