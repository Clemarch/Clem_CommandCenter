import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { getJournal } from './journal'
import { OPT_YES, runJarvis, runPendingJarvisInbox } from './run'
import { cashLines, dayWeather, prepDay, prepTarget, refreshPrepWeather } from './tomorrow'
import { buildWorkFile, isPrivate, keepAhead, pullWork, rateWork, sendWorkFile, setWork } from './workfile'

const NOW = new Date(2027, 0, 8, 18, 0)
const at = (d: number, h: number, m = 0) => new Date(2027, 0, d, h, m).toISOString()
const cfg = { url: 'https://box.example', token: 't' }
let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`work-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const trip = async () => {
  await A.setMeta('trips', { t: { key: 't', title: 'Alpes', projectId: 'p', start: '2027-01-07', end: '2027-01-12', notes: {}, tasks: {}, importedAt: NOW.toISOString(), days: [
    { date: '2027-01-08', title: 'Annecy', place: 'Annecy' },
    { date: '2027-01-09', title: 'Route vers Chamonix', place: 'Chamonix', sleep: 'Hôtel des Marmottes', body: '- **9h** : bus pour Chamonix\n- La navette se paie en espèces, 5 €.\n- Prévoir un pull.' },
  ] } })
  await A.setMeta('calendar', { at: NOW.toISOString(), events: [
    { id: 'bus', title: 'Bus Annecy → Chamonix', start: at(9, 9), end: at(9, 11), location: 'Gare routière' },
    { id: 'doc', title: 'Dentiste', start: at(9, 15), end: at(9, 16), location: 'Rue du Lac' },
  ] })
}

describe('V0.79 : préparer le lendemain', () => {
  it('réunit départ, nuit, argent liquide et météo, sans rien inventer', async () => {
    await trip()
    vi.stubGlobal('fetch', vi.fn())
    const time = Array.from({ length: 24 }, (_, h) => `2027-01-09T${String(h).padStart(2, '0')}:00`)
    const hourly = { time, precipitation_probability: time.map((_, h) => (h >= 13 && h < 18 ? 80 : 10)), temperature_2m: time.map((_, h) => h), wind_speed_10m: time.map(() => 5) }
    expect(dayWeather(hourly, '2027-01-09')).toBe('7 à 21 °C, pluie probable (80 %) l’après-midi')
    const f = vi.fn(async (u: string) => (u.includes('geocoding') ? Response.json({ results: [{ latitude: 45.9, longitude: 6.8, name: 'Chamonix' }] }) : Response.json({ hourly })))
    await refreshPrepWeather(NOW, f as never)
    const p = (await prepDay('2027-01-09', NOW))!
    expect(p.lines.map((l) => [l.kind, l.text])).toEqual(expect.arrayContaining([
      ['ride', 'Départ à 9h : Bus Annecy → Chamonix, Gare routière'], ['weather', '7 à 21 °C, pluie probable (80 %) l’après-midi'],
      ['sleep', 'Hôtel des Marmottes'], ['cash', 'La navette se paie en espèces, 5 €.'],
    ]))
    expect(await prepDay('2027-02-09', NOW)).toBeNull()
    // Relu dans les 3 heures : rien ne repart
    const n = f.mock.calls.length
    await refreshPrepWeather(NOW, f as never)
    expect(f.mock.calls.filter(([u]) => u.includes('geocoding')).length).toBeLessThanOrEqual(3)
    expect(f.mock.calls.length).toBe(n)
  })
  it('demain dès 16 h, aujourd’hui jusqu’à 10 h', () => {
    expect([8, 12, 16].map((h) => prepTarget(new Date(2027, 0, 8, h)))).toEqual(['2027-01-08', null, '2027-01-09'])
    expect(cashLines('Rien ici. Il n’y a pas de distributeur au village !')).toEqual(['Il n’y a pas de distributeur au village !'])
  })
})

describe('V0.79 : le dossier de travail', () => {
  it('ne contient ni santé, ni banque, ni contexte, ni note, ni document verrouillé', async () => {
    await trip()
    await A.createTask({ title: 'Acheter une valise' })
    await A.createTask({ title: 'Renouveler l’ordonnance' })
    await A.createTask({ title: 'Appeler Paul', details: 'pour le virement' })
    await A.setMeta('lifeContext', { text: 'Fiche secrète' })
    await db.notes.add({ id: 'n', title: 'Journal secret', body: 'Texte secret', attachmentIds: [], createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() } as never)
    const { file } = await buildWorkFile(NOW)
    const raw = JSON.stringify(file)
    expect(raw).toContain('Acheter une valise')
    for (const s of ['ordonnance', 'virement', 'Appeler Paul', 'Dentiste', 'Rue du Lac', 'secret']) expect(raw, s).not.toContain(s)
    // Le créneau reste pris, sans dire à quoi
    expect(file.events.find((e) => e.start === at(9, 15))?.title).toBe('Rendez-vous')
    expect(file.preps.map((p) => p.place)).toEqual(['Annecy', 'Chamonix'])
    expect(file.share!.messages.at(-1)!.content).toMatch(/^Maintenant : §MAINTENANT§\n[\s\S]*Étapes du voyage en cours : 2027-01-08 Annecy ; 2027-01-09 Chamonix[\s\S]*§CONSIGNE§[\s\S]*§CONTENU§/)
    expect(isPrivate('Rendez-vous Dr Martin')).toBe(true)
    expect(isPrivate('Visite du musée')).toBe(false)
  })

  it('part seulement s’il a changé ; l’IA coupée, pas de modèle ; l’interrupteur efface', async () => {
    const f = vi.fn(async (_u: string, _i: RequestInit) => Response.json({ ok: true }))
    expect(await sendWorkFile(cfg, NOW, f as never)).toBe(true)
    expect(await sendWorkFile(cfg, new Date(NOW.getTime() + 60_000), f as never)).toBe(false)
    await A.setMeta('aiEnabled', false)
    expect(await sendWorkFile(cfg, NOW, f as never)).toBe(true)
    expect(JSON.parse(String(f.mock.calls.at(-1)![1].body)).file.share).toBeUndefined()
    // Réseau coupé au moment de couper : l'effacement est refait
    expect(await setWork(false, cfg, vi.fn(async () => { throw new Error('réseau') }) as never)).toMatchObject({ ok: false })
    expect(await sendWorkFile(cfg, NOW, f as never)).toBe(false)
    await pullWork(cfg, NOW, f as never)
    expect(f.mock.calls.at(-1)![0]).toBe('https://box.example/work/off')
    const n = f.mock.calls.length
    await pullWork(cfg, NOW, f as never)
    expect(f.mock.calls.length).toBe(n)
  })

  it('une proposition du serveur attend ton oui, une seule fois, et s’annule', async () => {
    const id = await A.createTask({ title: 'Rendre le dossier' })
    const entry = (eid: string, decision: object) => ({ id: eid, at: at(8, 7), kind: 'morning', title: 'Ta journée', text: 'x', why: 'y', usd: 0, sent: true, useful: null, decision })
    const log = { savedAt: at(8, 6), lastAt: at(8, 7), muted: [], log: [
      entry('a', { type: 'slot', taskId: id, title: 'Rendre le dossier', at: at(9, 9), min: 60, text: 'Caler « Rendre le dossier » samedi à 9h ?', why: 'Date limite dimanche.' }),
      entry('b', { type: 'slot', taskId: 'disparue', title: 'x', at: at(9, 9), text: 'x' }), entry('c', { type: 'task', title: 'Trop tard', at: at(8, 9), text: 'x' }),
    ] }
    const f = vi.fn(async () => Response.json(log))
    expect(await pullWork(cfg, NOW, f as never)).toBe(1)
    expect(await pullWork(cfg, NOW, f as never)).toBe(0)
    expect((await db.tasks.get(id))!.dueAt).toBeUndefined()
    const j = (await getJournal()).find((e) => e.source === 'server')!
    const r = await runJarvis(OPT_YES, { answer: j.id, keepIfMissed: false })
    expect(r.ok).toBe(true)
    expect((await db.tasks.get(id))!.dueAt).toBe(at(9, 9))
    await r.undo!()
    expect((await db.tasks.get(id))!.dueAt).toBeUndefined()
    expect(await rateWork('a', true, cfg, vi.fn(async () => Response.json({ ok: true, muted: [] })) as never)).toBe(true)
    expect((await A.getMeta<typeof log>('workLog'))!.log[0].useful).toBe(true)
  })

  it('la fiche préparée app fermée évite un second appel à l’IA', async () => {
    await A.createList('Cafés')
    await A.setMeta('syncUrl', cfg.url)
    await A.setMeta('syncToken', cfg.token)
    const f = vi.fn(async (_u: string, _i: RequestInit) => Response.json({ ok: true }))
    await sendWorkFile(cfg, NOW, f as never)
    const share = JSON.parse(String(f.mock.calls[0][1].body)).file.share as { id: string; messages: Array<{ content: string }> }
    const ref = /(L\d+)=Cafés/.exec(share.messages.at(-1)!.content)![1]
    const net = vi.fn(async (_u: string, _i?: RequestInit) => Response.json({}))
    vi.stubGlobal('fetch', net)
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis \n---\nLe Café du Lac, un café calme à Annecy', source: 'reminders' })
    await keepAhead(id, { tpl: share.id, content: JSON.stringify({ confidence: 0.7, actions: [{ type: 'listAdd', list: ref, items: [{ text: 'Café du Lac', kind: 'place', where: 'Annecy' }] }] }) })
    await runPendingJarvisInbox(id)
    const item = (await db.inbox.get(id))!
    expect(JSON.stringify(item.aiPlan?.commands)).toContain('Café du Lac')
    expect(net.mock.calls.filter(([u, i]) => String(u).includes('/ai/chat') && String(i?.body).includes('"feature":"partage"'))).toEqual([])
  })
})
