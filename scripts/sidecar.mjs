// Puts together what the desktop app ships beside its Tauri shell (src-tauri): the Node running this
// script as `binaries/fleet-pilot-node-<target>` (Tauri's naming for a bundled program), and in
// `sidecar/` the engine (out/main), the page (out/renderer) and node-pty, which the engine loads from
// there. Runs after `npm run build`, before Tauri builds (see tauri.conf.json).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// The engine needs node:sqlite.
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 5)) throw new Error(`Fleet Pilot needs Node 22.5 or later to build; this is ${process.version}.`)

const host = /^host: (\S+)$/m.exec(execFileSync('rustc', ['-vV']).toString())?.[1]
if (!host) throw new Error('rustc did not say which system it builds for')
const tauri = 'src-tauri'
const bin = path.join(tauri, 'binaries', `fleet-pilot-node-${host}${process.platform === 'win32' ? '.exe' : ''}`)
fs.mkdirSync(path.dirname(bin), { recursive: true })
fs.copyFileSync(process.execPath, bin)

const out = path.join(tauri, 'sidecar')
fs.rmSync(out, { recursive: true, force: true })
fs.cpSync('out/main', path.join(out, 'main'), { recursive: true })
fs.cpSync('out/renderer', path.join(out, 'renderer'), { recursive: true })
// node-pty without its sources: its code, and the native part for this system (prebuilt for Windows
// and macOS, compiled by `npm ci` on Linux).
const pty = 'node_modules/node-pty'
const native = fs.existsSync(path.join(pty, 'build/Release/pty.node')) ? 'build/Release' : `prebuilds/${process.platform}-${process.arch}`
for (const part of ['package.json', 'lib', native]) {
  // Debug symbols stay behind.
  fs.cpSync(path.join(pty, part), path.join(out, pty, part), { recursive: true, filter: (f) => !f.endsWith('.pdb') })
}
console.log(`Sidecar ready: ${bin}, ${out}`)
