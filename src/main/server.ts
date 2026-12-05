// The engine and the page every window and browser uses, served on this computer only.
//
// The desktop app (src-tauri) starts it with --desktop: the shell writes one line of JSON to its
// stdin (the window's key and the token keys, never in the environment, which agents inherit), and
// it answers with lines of JSON on stdout: `ready` with the port, then `theme`, `notify` and
// `reveal` for the shell to carry out. Its stdin closing, when the shell quits or dies, stops it
// cleanly, so running work resumes on the next start.
//
// Without --desktop it is Fleet Pilot for a machine with no desktop (a Linux server, say). Open it
// through Tailscale (set up here like phone access) or over an SSH tunnel to the port.
//
//   npm run build && node out/main/server.js [--terminal] [--no-tailscale] [--pair]
//
// --terminal lets browsers open a session's terminal (a shell on this machine), and add scheduled
// scripts. Without it both stay off, as phone access has them by default. --pair prints a code to
// pair the iPhone app with, good for ten minutes.

import path from 'node:path'
import readline from 'node:readline'

import type { AppState } from '../shared/api'
import { Engine, REMOTE_OFF } from './engine/engine'
import { dataDir } from './paths'
import { createRemote, followTailnet, tailnet } from './remote'
import { electronUnseal, keyFile, sealer, type Sealer } from './secret'

const PORT = Number(process.env.FLEET_PILOT_PORT) || 4747
const flag = (name: string) => process.argv.includes(`--${name}`)
const DESKTOP = flag('desktop')

/** What the shell hands over, as hex: `key` for the window, `tokenKey` from the keyring, `legacyKey` the Electron app's. */
interface Handover {
  key: string
  tokenKey?: string
  legacyKey?: string
}

const lines = DESKTOP ? readline.createInterface({ input: process.stdin }) : null
const handover = lines && (await new Promise<Handover>((resolve) => lines.once('line', (l) => resolve(JSON.parse(l) as Handover))))
/** A message to the shell. */
const tell = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`)

const dir = dataDir()
/** No keyring (a Linux desktop without one): the key file, as on a server. */
function tokens(h: Handover | null): Sealer {
  const own = h?.tokenKey ? sealer(Buffer.from(h.tokenKey, 'hex')) : keyFile(dir)
  if (!h?.legacyKey) return own
  const legacy = Buffer.from(h.legacyKey, 'hex')
  return {
    seal: own.seal,
    unseal: (sealed) => {
      try {
        return own.unseal(sealed)
      } catch {
        return electronUnseal(legacy, sealed)
      }
    },
  }
}

let remote: ReturnType<typeof createRemote> | null = null
let theme: AppState['settings']['theme'] | null = null
/** Desktop: the shell has the port, so changes may go to it. */
let ready = false
let remoteOn = false
/** Counts phone access starts and stops, so a Tailscale lookup still under way can tell it is stale. */
let remoteRun = 0
const engine = new Engine(dir, {
  onChange: (state, patch) => {
    remote?.push(patch)
    if (!ready) return
    void syncRemote(state.settings.remoteAccess)
    if (state.settings.theme !== theme) tell({ theme: (theme = state.settings.theme) })
  },
  onTranscript: (entry) => remote?.transcript(entry),
  onTerminal: (event) => remote?.terminal(event),
  // A server has no desktop to show it on; phones that switched notifications on still get them.
  notify: (title, body) => DESKTOP && tell({ notify: { title, body } }),
  ...tokens(handover),
})
// Tokens the Electron app sealed are sealed again with the keyring's key.
if (handover?.legacyKey) engine.resealTokens()
// Every page of a server is a remote one, which can't change these: the command line decides.
if (!DESKTOP) engine.command({ type: 'updateSettings', settings: { remoteAccess: true, remoteTerminal: flag('terminal') } })

remote = createRemote(engine, path.join(import.meta.dirname, '../renderer'), handover ? { key: handover.key, reveal: (file) => tell({ reveal: file }) } : undefined)
let port = PORT
try {
  port = await remote.listen(PORT)
} catch (e) {
  const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
  if (!DESKTOP || !busy) {
    console.error(busy ? `Port ${PORT} is in use. Set FLEET_PILOT_PORT to another port.` : e)
    engine.stop()
    process.exit(1)
  }
  // The window still needs a port; phone access says what is wrong when it is turned on.
  port = await remote.listen(0)
}

/** Desktop: phone access follows the setting. */
async function syncRemote(on: boolean) {
  if (on === remoteOn) return
  remoteOn = on
  const run = ++remoteRun
  if (!on) {
    remote?.dropPhones()
    return engine.setRemote(REMOTE_OFF)
  }
  if (port !== PORT) return engine.setRemote({ ...REMOTE_OFF, error: `Port ${PORT} is used by another program. Close it, then restart Fleet Pilot.` })
  // A test instance on its own port must not take over the tailnet address from the real app.
  await followTailnet(() => tailnet(PORT, !process.env.FLEET_PILOT_PORT), (t) => engine.setRemote({ port: PORT, ...t, error: null }), () => run === remoteRun)
}

const stop = () => {
  void remote?.close()
  engine.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

if (DESKTOP) {
  lines!.on('close', stop)
  theme = engine.state.settings.theme
  tell({ ready: port, theme })
  ready = true
  engine.start()
  void syncRemote(engine.state.settings.remoteAccess)
} else {
  const link = await followTailnet(() => tailnet(PORT, !flag('no-tailscale')), (t) => engine.setRemote({ port: PORT, ...t, error: null }), () => true)
  engine.start()
  console.log(`Fleet Pilot is running. Data: ${dir}`)
  console.log(`  On this machine: http://localhost:${PORT}`)
  const tunnel = `use an SSH tunnel: ssh -L ${PORT}:localhost:${PORT} <this server>`
  if (link.served) console.log(`  Your devices:    ${link.url}`)
  else if (link.enableUrl) console.log(`  Tailscale needs HTTPS switched on for ${link.url}: ${link.enableUrl}, then restart. Or ${tunnel}.`)
  else if (link.url && !flag('no-tailscale')) console.log(`  Tailscale could not serve ${link.url}. Allow this user once (sudo tailscale set --operator=$USER), then restart. Or ${tunnel}.`)
  else console.log(`  From elsewhere, ${tunnel}.`)
  // No Settings window here to show the iPhone app's pairing code, so the command line shows it.
  if (flag('pair')) {
    engine.command({ type: 'startPairing' })
    const p = engine.state.pairing
    if (p) console.log(`  Pair the iPhone app with code ${p.code} (good until ${new Date(p.expires).toLocaleTimeString()}).`)
  }
}
