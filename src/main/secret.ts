// Account tokens at rest for the server, which has no system keychain to lean on (the desktop app
// uses Electron's safeStorage). AES-256-GCM with a random key kept in a file only this user can
// read, next to the database: a copy of the database alone doesn't give the tokens away.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const IV = 12
const TAG = 16

export function keyFile(dir: string): { seal(plain: string): string; unseal(sealed: string): string } {
  const file = path.join(dir, 'secret.key')
  fs.mkdirSync(dir, { recursive: true })
  let key: Buffer
  try {
    key = fs.readFileSync(file)
  } catch {
    key = crypto.randomBytes(32)
    fs.writeFileSync(file, key, { mode: 0o600, flag: 'wx' })
  }
  if (key.length !== 32) throw new Error(`${file} is not a Fleet Pilot key`)
  return {
    seal(plain) {
      const iv = crypto.randomBytes(IV)
      const c = crypto.createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
    },
    unseal(sealed) {
      const b = Buffer.from(sealed, 'base64')
      const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, IV))
      d.setAuthTag(b.subarray(IV, IV + TAG))
      return Buffer.concat([d.update(b.subarray(IV + TAG)), d.final()]).toString('utf8')
    },
  }
}
