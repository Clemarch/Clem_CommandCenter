import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import { BARK_LABELS } from '../src/domain/bark'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { payloadOf, runDuePushes, topicOf } from './push.js'
// @ts-expect-error module JS autonome, sans types
import { BARK_KINDS, barkTarget } from './bark.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let args: unknown[] = []
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt },
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}
const SECRET = 'abcdefghijkmnopqrstuvwxyz2345678'
const open = (b: { ciphertext: string; iv: string }) => {
  const raw = Buffer.from(b.ciphertext, 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(SECRET), Buffer.from(b.iv))
  d.setAuthTag(raw.subarray(-16))
  return JSON.parse(Buffer.concat([d.update(raw.subarray(0, -16)), d.final()]).toString())
}
const setup = async (extra: Record<string, string>) => {
  const env = { TOKEN: 't', DB: fakeD1(), ...extra }
  const call = async (path: string, body?: unknown) => (await handle(new Request(`https://box.example${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env) as Response).json()
  return { env, call }
}
const due = () => ({ id: 'task:a@x', at: new Date(Date.now() - 1000).toISOString(), title: 'Payer le visa', body: 'Critique · Immédiat', bark: 'critique' })

describe('V0.66 : relances par Bark', () => {
  it('chiffre le titre, garde en clair de quoi sonner, et n’envoie qu’une fois', async () => {
    const { env, call } = await setup({ BARK_KEY: 'https://api.day.app/CLE123/Essai', BARK_SECRET: SECRET })
    expect(await call('/push/bark')).toMatchObject({ ready: true, cipher: 'ok', waiting: 0, last: null })
    expect(await call('/push/schedule', { items: [due()] })).toMatchObject({ scheduled: 1, bark: true })
    const f = vi.fn(async (_u: string, _i: RequestInit) => Response.json({ code: 200 }))
    expect(await runDuePushes(env, new Date(), f)).toEqual({ sent: 1 })
    expect(await runDuePushes(env, new Date(), f)).toEqual({ sent: 0 })
    expect(f.mock.calls[0][0]).toBe('https://api.day.app/push')
    const text = String(f.mock.calls[0][1].body), sent = JSON.parse(text)
    expect(text).not.toContain('visa')
    expect(sent).toMatchObject({ device_key: 'CLE123', level: 'critical', sound: 'healthnotification', volume: '2' })
    expect(sent.iv).toHaveLength(12)
    expect(open(sent)).toMatchObject({ title: 'Payer le visa', body: 'Critique · Immédiat', level: 'critical', icon: expect.stringMatching(/notif\/critique\.png$/) })
  })

  it('sans clé de chiffrement, le titre ne part pas', async () => {
    const { env, call } = await setup({ BARK_KEY: 'CLE123' })
    await call('/push/schedule', { items: [due()] })
    const f = vi.fn(async (_u: string, _i: RequestInit) => Response.json({ code: 200 }))
    await runDuePushes(env, new Date(), f)
    expect(String(f.mock.calls[0][1].body)).not.toContain('visa')
    expect(JSON.parse(String(f.mock.calls[0][1].body))).toMatchObject({ title: 'Tâche critique' })
  })

  it('Bark en panne : la notification part par le Cockpit', async () => {
    const { env, call } = await setup({ BARK_KEY: 'CLE123' })
    const ua = crypto.createECDH('prime256v1'); ua.generateKeys()
    await call('/push/subscribe', { subscription: { endpoint: 'https://web.push.apple.com/a', keys: { p256dh: ua.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } }, origin: 'https://clemarch.github.io/C/' })
    await call('/push/schedule', { items: [due()] })
    const urls: string[] = []
    expect(await runDuePushes(env, new Date(), async (u: string) => { urls.push(u); return new Response('', { status: u.includes('day.app') ? 500 : 201 }) })).toEqual({ sent: 1 })
    expect(urls).toEqual(['https://api.day.app/push', 'https://web.push.apple.com/a'])
  })

  it('V0.67 : toutes les relances traversent les modes Concentration', () => {
    for (const k of Object.values(BARK_KINDS) as Array<{ level: string }>) expect(['timeSensitive', 'critical']).toContain(k.level)
  })

  it('V0.70 : le volume choisi vaut pour les critiques seulement ; une valeur fausse est ignorée', async () => {
    const { env, call } = await setup({ BARK_KEY: 'CLE123', BARK_SECRET: SECRET })
    const at = new Date(Date.now() - 1000).toISOString()
    await call('/push/schedule', { items: [{ ...due(), id: 'a', vol: 0 }, { ...due(), id: 'b', vol: 99 }, { id: 'c', at, title: 'T', bark: 'urgente', vol: 0 }] })
    const f = vi.fn(async (_u: string, _i: RequestInit) => Response.json({ code: 200 }))
    await runDuePushes(env, new Date(), f)
    const inner = f.mock.calls.map((c) => open(JSON.parse(String(c[1].body))))
    expect(inner.map((m) => m.volume).sort()).toEqual(['0', '2', undefined])
  })

  it('V0.67 : refusée partout, la relance repart à la minute suivante', async () => {
    const { env, call } = await setup({ BARK_KEY: 'CLE123' })
    await call('/push/schedule', { items: [due()] })
    expect(await runDuePushes(env, new Date(), async () => new Response('', { status: 500 }))).toEqual({ sent: 0 })
    expect(await call('/push/bark')).toMatchObject({ last: { ok: false, kind: 'critique' } })
    expect(await runDuePushes(env, new Date(), async () => Response.json({ code: 200 }))).toEqual({ sent: 1 })
    expect(await call('/push/bark')).toMatchObject({ last: { ok: true }, waiting: 0, cronAt: expect.any(String) })
  })

  it('V0.67 : l’essai différé passe par la file et survit à une synchro ; un appareil sans Bark n’efface pas les relances', async () => {
    const { env, call } = await setup({ BARK_KEY: 'CLE123' })
    const soon = { ...due(), at: new Date(Date.now() + 600_000).toISOString() }
    expect(await call('/push/bark', { kind: 'urgente', later: true })).toMatchObject({ ok: true })
    await call('/push/schedule', { items: [soon] })
    await call('/push/schedule', { items: [], keepBark: true })
    expect(await call('/push/bark')).toMatchObject({ waiting: 2 })
    await call('/push/schedule', { items: [] })
    expect(await call('/push/bark')).toMatchObject({ waiting: 1 })
    expect(await runDuePushes(env, new Date(Date.now() + 61_000), async () => Response.json({ code: 200 }))).toEqual({ sent: 1 })
  })

  it('clé absente ou mal collée', () => {
    expect(barkTarget({})).toBeNull()
    expect(barkTarget({ BARK_KEY: 'http://api.day.app/x' })).toBeNull()
    expect(barkTarget({ BARK_KEY: ' abc ' })).toEqual({ server: 'https://api.day.app', key: 'abc' })
  })

  it('chaque genre a son style et son icône, les mêmes dans l’app et sur le serveur', () => {
    expect(Object.keys(BARK_KINDS)).toEqual(Object.keys(BARK_LABELS))
    for (const k of Object.keys(BARK_KINDS)) expect(existsSync(new URL(`../public/notif/${k}.png`, import.meta.url))).toBe(true)
  })

  it('deux rendez-vous du même calendrier n’ont plus la même étiquette ; format déclaratif pour l’iPhone seulement', async () => {
    const cal = 'brief:5B1C2D3E-1111-2222-3333-444455556666:'
    expect(await topicOf(`${cal}A`)).not.toBe(await topicOf(`${cal}B`))
    expect(await topicOf(cal)).toMatch(/^[\w-]{32}$/)
    const m = { title: 'T', body: 'B', url: '?jarvis=1' }
    expect(payloadOf({ endpoint: 'https://web.push.apple.com/x' }, m, 'https://a.io/C/')).toMatchObject({ title: 'T', web_push: 8030, notification: { title: 'T', navigate: 'https://a.io/C/?jarvis=1' } })
    expect(payloadOf({ endpoint: 'https://fcm.googleapis.com/x' }, m, 'https://a.io/C/')).toEqual(m)
  })
})
