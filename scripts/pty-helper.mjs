// node-pty's macOS helper program comes out of npm without its execute bit, and every terminal then
// fails with "posix_spawnp failed". Runs after `npm install`; does nothing on other systems.
import fs from 'node:fs'

for (const arch of ['darwin-arm64', 'darwin-x64']) {
  const helper = `node_modules/node-pty/prebuilds/${arch}/spawn-helper`
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
}
