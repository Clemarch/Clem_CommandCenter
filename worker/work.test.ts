import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { runDuePushes } from './push.js'
// @ts-expect-error module JS autonome, sans types
import { atLocal, dayWeather, freeSlot, localOf, mailChange, prepareShares, runWork } from './work.js'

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
const TZ = 'Asia/Jakarta'
/** Heure de Helsinki, le 8 janvier 2027 par défaut. */
const local = (time: string, day = '2027-01-08') => new Date(`${day}T${time}:00+07:00`)
const iso = (time: string, day?: string) => local(time, day).toISOString()

const file = (more: object = {}) => ({
  v: 1, tz: TZ, projects: [], prefs: { digest: true, ai: true },
  tasks: [{ id: 'visa', title: 'Rendre le dossier', deadline: iso('23:00', '2027-01-10'), min: 60, level: 2 }],
  events: [{ id: 'bus', title: 'Bus Annecy → Chamonix', start: iso('09:00', '2027-01-09'), end: iso('11:00', '2027-01-09') }],
  preps: [{ date: '2027-01-09', place: 'Chamonix', title: 'Route', lines: [{ kind: 'ride', text: 'Départ à 9h : Bus Annecy → Chamonix' }, { kind: 'sleep', text: 'Hôtel des Marmottes' }] }],
  ...more,
})
const setup = async (f: object | null = file()) => {
  const env = { TOKEN: 't', DB: fakeD1() }
  const call = async (path: string, body?: unknown) => {
    const r: Response = await handle(new Request(`https://box.example${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer t' }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }), env)
    const t = await r.text()
    try { return JSON.parse(t) } catch { return t }
  }
  if (f) { expect(await call('/work/file', { file: f })).toEqual({ ok: true }); await env.DB.prepare("UPDATE work_kv SET value = json_set(value, '$.savedAt', ?) WHERE key = 'file'").bind(iso('06:00')).run() }
  const queued = async () => (await env.DB.prepare('SELECT id, due, body FROM push_queue ORDER BY due').all()).results.map((r) => ({ id: String((r as { id: string }).id), due: String((r as { due: string }).due), ...JSON.parse(String((r as { body: string }).body)) }))
  return { env, call, queued }
}
const hourly = (rain: number, days = ['2027-01-08', '2027-01-09', '2027-01-10']) => {
  const time = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`))
  return { time, precipitation_probability: time.map(() => rain), temperature_2m: time.map((t) => 10 + +t.slice(11, 13) / 2), wind_speed_10m: time.map(() => 5), weather_code: time.map(() => 1) }
}
const sky = (rain = 80, timezone = TZ) => vi.fn(async (u: string) => (String(u).includes('geocoding') ? Response.json({ results: [{ latitude: 1, longitude: 1, timezone: 'America/Lima' }, { latitude: 45.92, longitude: 6.87, timezone: TZ }] }) : Response.json({ timezone, hourly: hourly(rain) })))
const mail = (env: { DB: ReturnType<typeof fakeD1> }, id: string, at: string, from: string, subject: string, state = 'new', why: string | null = null) =>
  env.DB.prepare("INSERT INTO mail_msgs (id, acc, box, uid, validity, at, from_, sender, subject, snippet, kind, cat, seen, state, why, updated) VALUES (?, 'imap', 'B', 1, 1, ?, ?, ?, ?, '', 'jarvis', 'action', 0, ?, ?, ?)").bind(id, at, from, from.replace(/.*<|>/g, ''), subject, state, why, at).run()

describe('V0.79 : Jarvis travaille app fermée', () => {
  it('compte à l’heure de l’endroit', () => {
    expect(localOf(new Date('2027-01-08T23:45:00Z'), TZ)).toEqual({ date: '2027-01-09', min: 6 * 60 + 45 })
    expect(atLocal('2027-01-09', 7 * 60 + 31, TZ).toISOString()).toBe('2027-01-09T00:31:00.000Z')
    // Passage à l'heure d'été en France
    expect(atLocal('2027-03-28', 8 * 60, 'Europe/Paris').toISOString()).toBe('2027-03-28T06:00:00.000Z')
    expect(dayWeather(hourly(70), '2027-01-09')).toBe('14 à 21 °C, pluie probable (70 %)')
  })

  it('le soir en voyage, prépare demain, en un seul message avec le résumé de l’app', async () => {
    const { env, call, queued } = await setup()
    expect(await runWork(env, { now: local('18:15'), fetchImpl: sky() })).toMatchObject({ pass: null, sent: 0 })
    expect(await runWork(env, { now: local('18:30'), fetchImpl: sky() })).toMatchObject({ pass: 'evening', sent: 1 })
    const [m] = await queued()
    expect(m).toMatchObject({ id: 'work:evening:2027-01-08', due: iso('19:01'), title: 'Demain à Chamonix' })
    expect(m.body).toContain('🕗 Départ à 9h : Bus Annecy → Chamonix')
    expect(m.body).toContain('pluie probable (80 %)')
    // Une seule fois par soir
    expect(await runWork(env, { now: local('18:45'), fetchImpl: sky() })).toMatchObject({ pass: null })
    // L'app dépose son résumé : il ne chasse pas le travail du serveur, et les deux partent ensemble
    await call('/push/schedule', { items: [{ id: 'digest:evening:x', at: iso('19:00'), title: 'Bilan du jour', body: 'Fait : 2 tâches.' }] })
    expect((await queued()).map((q) => q.id)).toEqual(['digest:evening:x', 'work:evening:2027-01-08'])
    await runDuePushes(env, local('19:02'), vi.fn())
    expect((await queued()).map((q) => q.id)).toEqual(['digest:evening:x'])
    const { log } = await call('/work/log')
    expect(log[0]).toMatchObject({ kind: 'evening', sent: true, useful: null, usd: 0 })
  })

  it('le matin, une décision au plus ; rien la nuit', async () => {
    const { env, call, queued } = await setup()
    expect(await runWork(env, { now: local('03:00'), fetchImpl: sky() })).toBeNull()
    await runWork(env, { now: local('06:45'), fetchImpl: sky() })
    const [m] = await queued()
    expect(m.due).toBe(iso('07:31'))
    expect(m.body).toContain('Caler « Rendre le dossier » aujourd’hui à 9h ?')
    const { log } = await call('/work/log')
    expect(log[0].decision).toMatchObject({ type: 'slot', taskId: 'visa', at: iso('09:00'), min: 60 })
    expect(freeSlot([{ start: iso('08:00'), end: iso('18:30') }], 60, local('07:00'), TZ, local('23:00', '2027-01-10'))).toMatchObject({ date: '2027-01-09', min: 540 })
    expect(freeSlot([], 60, local('18:30'), TZ, local('09:00', '2027-01-09'))).toBeNull()
  })

  it('résumé coupé et rien de neuf : il se tait', async () => {
    const { env, queued } = await setup(file({ tasks: [], preps: [], prefs: { digest: false, ai: true } }))
    expect(await runWork(env, { now: local('07:00'), fetchImpl: sky() })).toMatchObject({ pass: 'morning', sent: 0 })
    expect(await queued()).toEqual([])
  })

  it('un e-mail change un trajet : l’IA l’explique, sa proposition est vérifiée, et l’IA n’est pas appelée sans raison', async () => {
    const { env, call, queued } = await setup(file({ tasks: [{ id: 'taxi', title: 'Réserver un taxi', due: iso('08:00', '2027-01-09') }] }))
    await call('/mail/status')
    const ask = vi.fn(async (_o: unknown) => ({ text: JSON.stringify({ text: 'Ton bus de demain a peut-être changé d’heure : vérifie avant de partir.', decision: { type: 'move', task: 'T1', at: '2027-01-09T07:30' }, why: 'Le taxi dépend du bus.' }), usd: 0.0004 }))
    await runWork(env, { now: local('11:00'), fetchImpl: sky(), ask })
    expect(ask).not.toHaveBeenCalled()
    await mail(env, 'm1', iso('11:05'), 'Alpes Bus <noreply@alpesbus.example>', 'Changement d’horaire de votre bus pour Chamonix', 'sent')
    await mail(env, 'm2', iso('11:06'), 'Boutique <news@boutique.example>', 'Vos trajets changent : -20 % sur les valises')
    expect(await runWork(env, { now: local('11:15'), fetchImpl: sky(), ask })).toMatchObject({ facts: 1, sent: 1 })
    const [m] = await queued()
    expect(m).toMatchObject({ title: 'À vérifier : Bus Annecy → Chamonix', body: 'Ton bus de demain a peut-être changé d’heure : vérifie avant de partir.', url: '?go=activity' })
    const { log } = await call('/work/log')
    expect(log[0]).toMatchObject({ kind: 'mail', usd: 0.0004, decision: { type: 'slot', taskId: 'taxi', at: iso('07:30', '2027-01-09') } })
    // Le même e-mail ne revient pas
    expect(await runWork(env, { now: local('11:30'), fetchImpl: sky(), ask })).toMatchObject({ facts: 0 })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('l’IA en panne, ou une décision inventée : les règles suffisent', async () => {
    for (const ask of [vi.fn(async () => { throw new Error('402') }), vi.fn(async () => ({ text: '{"decision":{"type":"move","task":"T9","at":"2027-01-09T07:30"}}', usd: 0 })), vi.fn(async () => ({ text: '{"decision":{"type":"task","title":"x","at":"2020-01-01T07:30"}}', usd: 0 }))]) {
      const { env, call } = await setup()
      await call('/mail/status')
      await mail(env, 'm1', iso('11:05'), 'Alpes Bus <noreply@alpesbus.example>', 'Retard de votre bus pour Chamonix')
      await runWork(env, { now: local('11:15'), fetchImpl: sky(), ask })
      const { log } = await call('/work/log')
      expect(log[0].text).toContain('samedi à 9h')
      expect(log[0].decision).toBeUndefined()
    }
  })

  it('un sujet privé n’est jamais retenu, une réponse attendue oui', async () => {
    const evs = [{ title: 'Visite Chamonix', start: iso('09:00', '2027-01-09'), end: iso('10:00', '2027-01-09') }]
    expect(mailChange({ from_: 'Clinique', subject: 'Report de votre rendez-vous Chamonix, trajet', snippet: '' }, evs, local('10:00'))).toBeNull()
    const { env, call } = await setup()
    await call('/mail/status')
    await mail(env, 'old', iso('10:00'), 'Camille <camille@exemple.fr>', 'Dates', 'archived', 'Réponse reçue')
    await mail(env, 'new', iso('10:05'), 'Camille <camille@exemple.fr>', 'Re : Dates')
    await runWork(env, { now: local('10:15'), fetchImpl: sky() })
    expect((await call('/work/log')).log[0]).toMatchObject({ kind: 'reply', title: 'Camille t’a répondu' })
  })

  it('trois messages par jour au plus ; ce qui déborde attend le soir', async () => {
    const { env, queued, call } = await setup()
    await call('/mail/status')
    await runWork(env, { now: local('07:00'), fetchImpl: sky() })
    let n = 0
    for (const t of ['10:00', '12:00', '14:00']) {
      await mail(env, `m${n++}`, iso(t), 'Alpes Bus <noreply@alpesbus.example>', `Retard de votre bus pour Chamonix ${n}`)
      await runWork(env, { now: new Date(local(t).getTime() + 60_000), fetchImpl: sky() })
    }
    expect((await queued()).map((q) => q.id.split(':')[1])).toEqual(['morning', 'alert'])
    await runWork(env, { now: local('18:30'), fetchImpl: sky() })
    const all = await queued()
    expect(all).toHaveLength(3)
    expect(all[2].body).toContain('À vérifier')
  })

  it('la pluie sur une sortie : dite tôt si c’est proche, sinon gardée pour le soir ; trois « Pas utile » la font taire', async () => {
    const out = (start: string, day?: string) => file({ tasks: [], preps: [], events: [{ id: `r${start}`, title: 'Randonnée', start: iso(start, day), end: iso('16:00', day), out: true, city: 'Chamonix' }] })
    const { env, call, queued } = await setup(out('14:00'))
    await runWork(env, { now: local('11:00'), fetchImpl: sky() })
    expect((await queued())[0].title).toBe('Pluie probable (80 %) : Randonnée')
    const far = await setup(out('10:00', '2027-01-09'))
    expect(await runWork(far.env, { now: local('11:00'), fetchImpl: sky() })).toMatchObject({ facts: 1, sent: 0 })
    await runWork(far.env, { now: local('18:30'), fetchImpl: sky() })
    expect((await far.queued())[0].body).toContain('Pluie probable')
    // Avis
    const id = (await call('/work/log')).log[0].id
    expect(await call('/work/useful', { id, useful: false })).toMatchObject({ ok: true, muted: [] })
    for (const x of ['a', 'b']) await env.DB.prepare("INSERT INTO work_log (id, at, kind, body, useful) VALUES (?, ?, 'weather', '{}', 0)").bind(x, iso('08:00')).run()
    expect((await call('/work/log')).muted).toEqual(['weather'])
    vi.useFakeTimers({ toFake: ['Date'], now: local('12:00') })
    await call('/work/unmute', { kind: 'weather' })
    expect((await call('/work/log')).muted).toEqual([])
    vi.useRealTimers()
  })

  it('s’efface après 7 jours sans nouvelles, et tout de suite quand on coupe', async () => {
    const { env, call, queued } = await setup()
    await runWork(env, { now: local('18:30'), fetchImpl: sky() })
    expect(await queued()).toHaveLength(1)
    expect(await runWork(env, { now: local('08:00', '2027-01-16'), fetchImpl: sky() })).toBeNull()
    expect(await call('/work/log')).toMatchObject({ savedAt: null, log: [] })
    expect(await queued()).toEqual([])
    await call('/work/file', { file: file() })
    await call('/work/off', {})
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM work_kv').first())).toEqual({ n: 0 })
  })

  it('un partage est lu avec la demande de l’app, une seule fois ; ni e-mail, ni sujet privé', async () => {
    const share = { id: 'tpl', messages: [{ role: 'system', content: 'Règles' }, { role: 'user', content: 'Maintenant : §MAINTENANT§\nPhrase : « §CONSIGNE§ »\n§CONTENU§' }] }
    const { env, call } = await setup(file({ share }))
    await call('/box/to-cockpit', 'Jarvis \n---\nCinq cafés à Annecy, coûte $& et $1')
    await call('/box/to-cockpit', 'Jarvis trie cet e-mail\n---\nBonjour')
    await call('/box/to-cockpit', 'Jarvis \n---\nRésultats de votre clinique')
    await call('/box/to-cockpit', 'Jarvis appelle maman')
    const ask = vi.fn(async (_o: { messages: Array<{ content: string }> }) => ({ text: '{"actions":[]}', usd: 0.001 }))
    expect(await prepareShares(env, { now: local('12:00'), ask })).toBe(1)
    expect(await prepareShares(env, { now: local('12:01'), ask })).toBe(0)
    expect(ask.mock.calls[0][0].messages[0].content).toBe('Maintenant : 2027-01-08T12:00 (vendredi)\nPhrase : « (aucune consigne) »\nCinq cafés à Annecy, coûte $& et $1')
    const box = await call('/box/to-cockpit?format=json')
    expect(box.entries.map((e: { ahead?: unknown }) => e.ahead)).toEqual([{ tpl: 'tpl', content: '{"actions":[]}' }, undefined, undefined, undefined])
    await call(`/box/to-cockpit/ack?upto=${box.cursor}`, {})
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM work_ahead').first()).toEqual({ n: 0 })
  })

  it('un dossier invalide ou sans clé est refusé', async () => {
    const { env, call } = await setup(null)
    expect(await call('/work/file', { file: { v: 2 } })).toBe('Dossier invalide')
    const r: Response = await handle(new Request('https://box.example/work/log'), env)
    expect(r.status).toBe(401)
  })
})
