// Where Fleet Pilot keeps its database, worktrees and attachments: the same place for the desktop
// app and the server (server.ts), so either can open the other's data on one machine.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function dataDir(): string {
  if (process.env.FLEET_PILOT_DATA) return process.env.FLEET_PILOT_DATA
  const home = os.homedir()
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    // The app was called Craft Pilot until 0.4: a data folder from then is used where it is, so its
    // tasks, rules and worktrees carry over.
    const before = path.join(local, 'CraftPilot', 'Craft Pilot', 'data')
    return fs.existsSync(before) ? before : path.join(local, 'FleetPilot', 'Fleet Pilot', 'data')
  }
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Fleet Pilot', 'data')
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'fleet-pilot')
}
