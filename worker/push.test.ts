import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { b64url, encryptPayload, runDuePushes } from './push.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let args: unknown[] = []
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt },
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}

/** Déchiffrement RFC 8291 côté « iPhone », pour vérifier ce que le Worker envoie. */
async function decrypt(body: Uint8Array, ua: crypto.ECDH, auth: Buffer): Promise<string> {
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen)
  const ecdh = ua.computeSecret(Buffer.from(asPub))
  const h = (k: Uint8Array, d: Uint8Array) => crypto.createHmac('sha256', k).update(d).digest()
  const ikm = h(h(auth, ecdh), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub, Buffer.from([1])]))
  const prk = h(salt, ikm)
  const cek = h(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16)
  const nonce = h(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12)
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce)
  d.setAuthTag(Buffer.from(cipher.slice(-16)))
  const plain = Buffer.concat([d.update(Buffer.from(cipher.slice(0, -16))), d.final()])
  return plain.subarray(0, plain.lastIndexOf(2)).toString()
}

describe('notifications iPhone (Web Push)', () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys()
  const auth = crypto.randomBytes(16)
  const subscription = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } }

  it('chiffre selon la RFC 8291 (aes128gcm)', async () => {
    const body = await encryptPayload(subscription, '{"title":"Dentiste"}')
    expect(await decrypt(body, ua, auth)).toBe('{"title":"Dentiste"}')
  })

  it('abonne, planifie, puis le cron envoie ce qui est dû avec un jeton VAPID', async () => {
    const env = { TOKEN: 't', DB: fakeD1() }
    const call = (path: string, body?: unknown) => handle(new Request(`https://box.example${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env) as Promise<Response>
    const { key } = await (await call('/push/key')).json() as { key: string }
    expect(key).toMatch(/^B[\w-]{80,}$/)
    expect((await (await call('/push/key')).json() as { key: string }).key).toBe(key)
    expect((await call('/push/subscribe', { subscription, origin: 'https://clemarch.github.io/Clem_CommandCenter/' })).status).toBe(200)
    const soon = new Date(Date.now() - 60_000).toISOString(), later = new Date(Date.now() + 3600_000).toISOString()
    const s = await (await call('/push/schedule', { items: [{ id: 'brief:1', at: soon, title: 'Dans 1 h : Dentiste', body: 'Prévoir la carte vitale' }, { id: 'digest:1', at: later, title: 'Bilan', body: '…' }] })).json()
    expect(s).toMatchObject({ ok: true, scheduled: 2 })
    const sent: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response('', { status: 201 }) })
    expect(await runDuePushes(env, new Date(), fetchImpl)).toEqual({ sent: 1 })
    expect(sent[0].url).toBe(subscription.endpoint)
    const h = sent[0].init.headers as Record<string, string>
    expect(h.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/)
    expect(JSON.parse(await decrypt(new Uint8Array(sent[0].init.body as Uint8Array), ua, auth))).toMatchObject({ title: 'Dans 1 h : Dentiste' })
    // Rien ne repart, et un abonnement expiré (410) est oublié
    expect(await runDuePushes(env, new Date(), fetchImpl)).toEqual({ sent: 0 })
    await call('/push/schedule', { items: [{ id: 'x', at: soon, title: 'X' }] })
    await runDuePushes(env, new Date(), vi.fn(async () => new Response('', { status: 410 })))
    expect(await (env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first())).toEqual({ n: 0 })
  })

  it('V0.36 : le résumé du matin ajoute la ligne des e-mails, comptée au moment d’envoyer', async () => {
    const env = { TOKEN: 't', DB: fakeD1() }
    const call = (path: string, body?: unknown) => handle(new Request(`https://box.example${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env) as Promise<Response>
    await call('/push/key')
    await call('/push/subscribe', { subscription, origin: 'https://clemarch.github.io/Clem_CommandCenter/' })
    // Deux e-mails à traiter, dont le plus récent de Léa
    await call('/mail/status')
    const ins = 'INSERT INTO mail_msgs (id, acc, box, uid, validity, at, from_, sender, subject, snippet, kind, cat, seen, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)'
    await env.DB.prepare(ins).bind('m1', 'imap', 'La Poste', 1, 1, '2026-12-14T08:00:00Z', 'FlixBus <noreply@flixbus.fr>', 'flixbus.fr', 'Réservation', '', 'jarvis', 'action', 'new').run()
    await env.DB.prepare(ins).bind('m2', 'imap', 'La Poste', 2, 1, '2026-12-14T09:00:00Z', 'Léa Martin <lea@exemple.fr>', 'lea@exemple.fr', 'Projet de groupe', '', 'jarvis', 'personne', 'new').run()
    const soon = new Date(Date.now() - 60_000).toISOString()
    await call('/push/schedule', { items: [{ id: 'digest:morning:x', at: soon, title: 'Ta journée', body: '3 tâches au programme.' }] })
    const sent: Array<{ init: RequestInit }> = []
    await runDuePushes(env, new Date(), vi.fn(async (_u: string, init: RequestInit) => { sent.push({ init }); return new Response('', { status: 201 }) }))
    const msg = JSON.parse(await decrypt(new Uint8Array(sent[0].init.body as Uint8Array), ua, auth)) as { body: string }
    expect(msg.body).toBe('3 tâches au programme.\n✉️ 2 à traiter (dernier : Léa Martin, « Projet de groupe »)')
  })
})
