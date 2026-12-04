import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { Engine } from '../src/main/engine/engine'
import { authorization, createVapid, encrypt, isExpoToken, isSubscription, sendExpo, type PushSubscription } from '../src/main/engine/push'

const b64 = (b: Buffer) => b.toString('base64url')

/** A browser's side of a subscription: its key pair and secret, and the subscription it would hand over. */
function browser(endpoint = 'https://web.push.apple.com/QEexample') {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = crypto.randomBytes(16)
  const sub: PushSubscription = { endpoint, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } }
  return { ecdh, auth, sub }
}

/** Decrypts an aes128gcm push message the way a browser does (RFC 8291, section 3.4), written from the receiving side. */
function decrypt(body: Buffer, ecdh: crypto.ECDH, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16)
  const idLength = body[20]!
  const senderKey = body.subarray(21, 21 + idLength)
  const sealed = body.subarray(21 + idLength)
  const hkdf = (ikm: Buffer, s: Buffer, info: Buffer, n: number) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n))
  const ikm = hkdf(ecdh.computeSecret(senderKey), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), senderKey]), 32)
  const decipher = crypto.createDecipheriv('aes-128-gcm', hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()])
  expect(plain.at(-1)).toBe(2)
  return plain.subarray(0, -1)
}

describe('phone notifications', () => {
  it('encrypts a message only the subscribed browser can read', () => {
    const { ecdh, auth, sub } = browser()
    const message = Buffer.from(JSON.stringify({ title: 'Claude needs your input', body: '#2 PR reviews asks to run gh pr merge' }))
    const body = encrypt(sub, message)
    // Header: 16-byte salt, record size, then the sender's 65-byte public key.
    expect(body.readUInt32BE(16)).toBe(4096)
    expect(body[20]).toBe(65)
    expect(body[21]).toBe(4)
    expect(decrypt(body, ecdh, auth)).toEqual(message)
    // Fresh keys and salt each time, and a different browser cannot read it.
    expect(encrypt(sub, message).equals(body)).toBe(false)
    const other = browser()
    expect(() => decrypt(body, other.ecdh, other.auth)).toThrow()
  })

  it('matches the Web Push standard: the published example decrypts with the same derivation', () => {
    // RFC 8291, section 5. The round trip above only shows encrypt and decrypt agree with each other;
    // this ties `decrypt`, and so `encrypt`, to the standard.
    const ecdh = crypto.createECDH('prime256v1')
    ecdh.setPrivateKey(Buffer.from('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', 'base64url'))
    const body = Buffer.from(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
      'base64url',
    )
    expect(decrypt(body, ecdh, Buffer.from('BTBZMqHH6r4Tts7J_aSIgg', 'base64url')).toString()).toBe('When I grow up, I want to be a watermelon')
  })

  it('signs a token the push service can check against the public key', () => {
    const vapid = createVapid()
    const now = Date.UTC(2026, 10, 29)
    const header = authorization('https://web.push.apple.com/QEexample', vapid, 'https://pc.tail1234.ts.net', now)
    const [, token, key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(header)!
    expect(key).toBe(vapid.publicKey)
    const [head, claims, signature] = token!.split('.')
    expect(JSON.parse(Buffer.from(head!, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({ aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: 'https://pc.tail1234.ts.net' })
    const pub = Buffer.from(vapid.publicKey, 'base64url')
    const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } })
    expect(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true)
  })

  it('accepts only real push services as subscriptions', () => {
    const { sub } = browser()
    expect(isSubscription(sub)).toBe(true)
    expect(isSubscription(browser('https://fcm.googleapis.com/fcm/send/abc').sub)).toBe(true)
    for (const endpoint of ['http://web.push.apple.com/x', 'https://evil.example/x', 'https://push.apple.com.evil.example/x', 'https://127.0.0.1:4747/api/command', 'nonsense'])
      expect([endpoint, isSubscription({ ...sub, endpoint })]).toEqual([endpoint, false])
    expect(isSubscription({ ...sub, keys: { ...sub.keys, p256dh: 'AAAA' } })).toBe(false)
    expect(isSubscription({ endpoint: sub.endpoint })).toBe(false)
    expect(isSubscription(null)).toBe(false)
  })

  it('keeps one key and the subscriptions across restarts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-push-'))
    const hooks = { onChange() {}, onTranscript() {}, notify() {}, seal: (x: string) => x, unseal: (x: string) => x }
    const first = new Engine(dir, hooks)
    const key = first.pushKey()
    expect(Buffer.from(key, 'base64url')).toHaveLength(65)
    expect(() => first.pushSubscribe({ endpoint: 'https://evil.example/x', keys: { p256dh: 'a', auth: 'b' } })).toThrow('Not a push subscription')
    first.pushSubscribe(browser().sub)
    first.stop()
    const second = new Engine(dir, hooks)
    expect(second.pushKey()).toBe(key)
    second.stop()
  })

  it('sends to the iPhone app through Expo, and names the tokens of removed apps', async () => {
    expect(isExpoToken('ExponentPushToken[xX_-1]')).toBe(true)
    expect(isExpoToken('ExpoPushToken[abc]')).toBe(true)
    for (const t of ['https://exp.host/x', 'ExponentPushToken[a b]', 'ExponentPushToken[]', 42]) expect(isExpoToken(t)).toBe(false)
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ status: 'ok', id: '1' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }] }))
    try {
      expect(await sendExpo(['ExpoPushToken[a]', 'ExpoPushToken[b]'], { title: 'Claude was blocked', body: 'Fix login', session: 's1' })).toEqual(['ExpoPushToken[b]'])
      const [url, init] = fetch.mock.calls[0]!
      expect(url).toBe('https://exp.host/--/api/v2/push/send')
      expect(JSON.parse(String(init!.body))[0]).toMatchObject({ to: 'ExpoPushToken[a]', title: 'Claude was blocked', body: 'Fix login', data: { session: 's1' } })
    } finally {
      fetch.mockRestore()
    }
  })

  it('pairs an iPhone app once with the code shown, and forgets it when removed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-pair-'))
    const hooks = { onChange() {}, onTranscript() {}, notify() {}, seal: (x: string) => x, unseal: (x: string) => x }
    const first = new Engine(dir, hooks)
    expect(first.pair('123456', 'iPhone')).toBeNull()
    first.command({ type: 'startPairing' })
    const code = first.state.pairing!.code
    expect(code).toMatch(/^\d{6}$/)
    const wrong = code === '000000' ? '111111' : '000000'
    const { token, id } = first.pair(code, ' Pat’s iPhone ')!
    expect(token).toHaveLength(43)
    // Good once only.
    expect(first.state.pairing).toBeNull()
    expect(first.pair(code, 'again')).toBeNull()
    expect(first.device(token)).toBe(id)
    expect(first.state.devices).toEqual([{ id, name: 'Pat’s iPhone', pairedAt: expect.any(Number), push: false }])
    expect(first.device('guessed')).toBeNull()
    expect(() => first.devicePush(id, 'https://evil.example')).toThrow('Not an Expo push token')
    first.devicePush(id, 'ExponentPushToken[abc-123]')
    expect(first.state.devices[0]!.push).toBe(true)
    // Five wrong codes end a pairing.
    first.command({ type: 'startPairing' })
    for (let i = 0; i < 5; i++) expect(first.pair(wrong, 'x')).toBeNull()
    expect(first.state.pairing).toBeNull()
    first.stop()

    // The token is kept as a hash only, and works after a restart until the device is removed.
    expect(fs.readFileSync(path.join(dir, 'fleet-pilot.db')).includes(token)).toBe(false)
    const second = new Engine(dir, hooks)
    expect(second.device(token)).toBe(id)
    expect(second.state.devices[0]!.push).toBe(true)
    second.command({ type: 'removeDevice', id })
    expect(second.device(token)).toBeNull()
    expect(second.state.devices).toEqual([])
    second.stop()
  })
})
