// Web Push: notifications to a phone that opened Fleet Pilot from its Home Screen. The message is
// encrypted for that browser (RFC 8291, aes128gcm) and handed to the browser vendor's push service,
// which can deliver it but not read it. The sender identifies itself with a VAPID key (RFC 8292).

import crypto from 'node:crypto'

/** What a browser hands over when it subscribes (`PushSubscription.toJSON()`). */
export interface PushSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** This installation's identity towards push services. Both are base64url; `publicKey` is what the browser subscribes with. */
export interface Vapid {
  publicKey: string
  privateKey: string
}

const b64 = (b: Buffer) => b.toString('base64url')
const raw = (s: string) => Buffer.from(s, 'base64url')
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, length: number) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length))

export function createVapid(): Vapid {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return { publicKey: b64(ecdh.getPublicKey()), privateKey: b64(ecdh.getPrivateKey()) }
}

// The services browsers actually use. A subscription makes this computer send requests to its
// endpoint, so anything else is refused.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/

export function isSubscription(x: unknown): x is PushSubscription {
  const s = x as PushSubscription | null
  if (typeof s?.endpoint !== 'string' || typeof s.keys?.p256dh !== 'string' || typeof s.keys.auth !== 'string') return false
  try {
    const url = new URL(s.endpoint)
    return url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname) && raw(s.keys.p256dh).length === 65 && raw(s.keys.auth).length === 16
  } catch {
    return false
  }
}

/** The request body: `payload` encrypted so that only the subscribed browser can read it. */
export function encrypt(sub: PushSubscription, payload: Buffer): Buffer {
  const receiver = raw(sub.keys.p256dh)
  const sender = crypto.createECDH('prime256v1')
  sender.generateKeys()
  const salt = crypto.randomBytes(16)
  const ikm = hkdf(sender.computeSecret(receiver), raw(sub.keys.auth), Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender.getPublicKey()]), 32)
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce)
  // 0x02 ends the last (and only) record.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(21)
  salt.copy(header)
  header.writeUInt32BE(4096, 16)
  header[20] = 65
  return Buffer.concat([header, sender.getPublicKey(), sealed])
}

/** `Authorization` for one push service: a short-lived token signed with the VAPID key. */
export function authorization(endpoint: string, vapid: Vapid, subject: string, nowMs = Date.now()): string {
  const pub = raw(vapid.publicKey)
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } })
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)))
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject })}`
  return `vapid t=${unsigned}.${b64(crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }))}, k=${vapid.publicKey}`
}

/**
 * Sends one notification. Resolves with the service's HTTP status: 201 is accepted, 404 and 410
 * mean the subscription is gone and should be forgotten.
 */
export async function send(sub: PushSubscription, vapid: Vapid, subject: string, message: { title: string; body: string; session?: string | null }): Promise<number> {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: authorization(sub.endpoint, vapid, subject), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
    body: new Uint8Array(encrypt(sub, Buffer.from(JSON.stringify(message)))),
    signal: AbortSignal.timeout(15_000),
  })
  return res.status
}

// ----- the iPhone app: Expo's push service -------------------------------------------------
// Expo hands the message to Apple. Unlike Web Push it is not end-to-end encrypted, so the engine
// sends only a title and the session's name, never a command, an error or a file.

export const isExpoToken = (x: unknown): x is string => typeof x === 'string' && /^Expo(nent)?PushToken\[[\w-]+\]$/.test(x)

/** Sends one notification to each token. Resolves with the tokens Expo says are gone (the app was removed). */
export async function sendExpo(tokens: string[], message: { title: string; body: string; session?: string | null }): Promise<string[]> {
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(tokens.map((to) => ({ to, title: message.title, body: message.body, data: { session: message.session ?? null }, sound: 'default', priority: 'high' }))),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const tickets = ((await res.json()) as { data?: { status: string; details?: { error?: string } }[] }).data ?? []
  return tokens.filter((_, i) => tickets[i]?.details?.error === 'DeviceNotRegistered')
}
