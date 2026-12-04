// Fleet Pilot without a window, for a machine with no desktop (a Linux server, say): the engine and
// the page phones use, which every browser uses here. It listens on this machine only; open it
// through Tailscale (set up here like phone access) or over an SSH tunnel to the port.
//
//   npm run build && node out/main/server.js [--terminal] [--no-tailscale] [--pair]
//
// --terminal lets browsers open a session's terminal (a shell on this machine), and add scheduled
// scripts. Without it both stay off, as phone access has them by default. --pair prints a code to
// pair the iPhone app with, good for ten minutes.

import path from 'node:path'

import { Engine } from './engine/engine'
import { dataDir } from './paths'
import { createRemote, followTailnet, tailnet } from './remote'
import { keyFile } from './secret'

const PORT = Number(process.env.FLEET_PILOT_PORT) || 4747
const flag = (name: string) => process.argv.includes(`--${name}`)

const dir = dataDir()
let remote: ReturnType<typeof createRemote> | null = null
const engine = new Engine(dir, {
  onChange: (_state, patch) => remote?.push(patch),
  onTranscript: (entry) => remote?.transcript(entry),
  onTerminal: (event) => remote?.terminal(event),
  // No desktop to show it on; phones that switched notifications on still get them.
  notify: () => {},
  ...keyFile(dir),
})
// Every page here is a remote one, which can't change these: the command line decides.
engine.command({ type: 'updateSettings', settings: { remoteAccess: true, remoteTerminal: flag('terminal') } })

remote = createRemote(engine, path.join(import.meta.dirname, '../renderer'))
try {
  await remote.listen(PORT)
} catch (e) {
  console.error((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${PORT} is in use. Set FLEET_PILOT_PORT to another port.` : e)
  engine.stop()
  process.exit(1)
}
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

const stop = () => {
  void remote?.close()
  engine.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
