// Account tokens at rest: AES-256-GCM. The desktop app keeps the key in the system's keyring (the
// Tauri shell reads it and hands it over, see src-tauri/src/main.rs). The server has no keyring to
// lean on, so its key is a file only this user can read, next to the database: a copy of the
// database alone doesn't give the tokens away.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const IV = 12
const TAG = 16

export interface Sealer {
  seal(plain: string): string
  unseal(sealed: string): string
}

export function sealer(key: Buffer): Sealer {
  if (key.length !== 32) throw new Error('A token key is 32 bytes')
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

export function keyFile(dir: string): Sealer {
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
  return sealer(key)
}

/**
 * Reads a token the Electron app sealed with `safeStorage` on Windows: `v10`, a 12-byte nonce, then
 * AES-256-GCM with the key Electron kept in its `Local State` (the shell unwraps that key).
 */
export function electronUnseal(key: Buffer, sealed: string): string {
  const b = Buffer.from(sealed, 'base64')
  if (b.subarray(0, 3).toString('latin1') !== 'v10') throw new Error('Not sealed by Electron')
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(3, 3 + IV))
  d.setAuthTag(b.subarray(b.length - TAG))
  return Buffer.concat([d.update(b.subarray(3 + IV, b.length - TAG)), d.final()]).toString('utf8')
}
