import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { labelSubject, parseTrip } from '../trip'
import { getTrips, importTrip } from '../tripImport'
import { clearTitles, tripPart, twoActions } from './clearTitles'

const NOW = new Date(2026, 11, 28, 9, 0)
/** Voyage inventé : le moyen de réserver d'un côté, le train dans le programme du 2 janvier. */
const guide = (v: number, dinner = 'réserver le dîner du 31 et la randonnée du 29') => `MAROC TEST
Du samedi 26 décembre 2026 au lundi 4 janvier 2027
Version ${v} du 27 décembre 2026

À RÉSERVER OU VÉRIFIER, ET POUR QUAND
• Dès que possible : application ONX Ticket, gare, ou bureau de la vieille ville pour les billets.
• Dès que possible, pour deux : la table du réveillon chez Tamarin.

LUNDI 28 DÉCEMBRE — Les cascades
• 9h · Aujourd'hui, à faire : ${dinner}.
On dort : Beni Mellal (nuit 3 sur 7)

MARDI 29 DÉCEMBRE — Randonnée
• 8h · Randonnée aux trois villages.
On dort : Beni Mellal (nuit 4 sur 7)

SAMEDI 2 JANVIER — Le train
• 10h · Train ONX pour Ait Baha.
On dort : Ait Baha (nuit 1 sur 2)
`
let db: CockpitDB
let answer: (body: string) => unknown
let calls: string[]
beforeEach(async () => {
  db = new CockpitDB(`v86-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (!String(url).endsWith('/ai/chat')) return new Response('', { status: 404 })
    const all = (JSON.parse(String(init.body)) as { messages: Array<{ content: string }> }).messages.map((m) => m.content).join('\n')
    calls.push(all)
    return new Response(JSON.stringify({ content: JSON.stringify(answer(all)) }))
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const n = (body: string, re: string) => Number(body.match(new RegExp(`(\\d+)\\. titre : [^\\n]*${re}`))?.[1])
const live = async () => (await db.tasks.filter((t) => !t.deletedAt && Boolean(t.tags?.includes('voyage'))).toArray()).map((t) => t.title).sort()
const full = (b: string) => ({ tasks: [
  { n: n(b, 'ONX'), into: [{ title: 'Réserver le train pour Ait Baha', place: 'Beni Mellal', on: '2027-01-02' }] },
  { n: n(b, 'dîner du 31'), into: [{ same: n(b, 'réveillon') }, { title: 'Réserver la randonnée aux trois villages', place: 'Beni Mellal', on: '2026-12-29' }] },
  { n: n(b, 'réveillon'), into: [{ title: 'Réserver la table du réveillon chez Tamarin', place: 'Beni Mellal', on: '2026-12-31' }] },
].filter((x) => x.n) })

describe('V0.86 : des tâches de voyage utilisables', () => {
  it('« Aujourd’hui, pour quatre » ne dit pas quoi', () => {
    for (const l of ['Aujourd\'hui, pour quatre', 'Dès que possible', 'Dès l’arrivée, pour deux', 'Maintenant, en ligne']) expect(labelSubject(l), l).toBeUndefined()
    expect(labelSubject('Train pour Ait Baha')).toBe('Train pour Ait Baha')
    expect(parseTrip(guide(1))!.todos.map((t) => t.title)).toEqual([expect.stringMatching(/ONX/), 'Réserver la table du réveillon chez Tamarin'])
  })
  it('deux actions se voient ; une seule course, non', () => {
    for (const t of ['Appeler la banque et envoyer le dossier', 'Payer la facture, puis demander un reçu']) expect(twoActions(t), t).toBe(true)
    for (const t of ['Acheter du pain et des œufs', 'Réserver le train', 'Demander les nuits du 2 et du 3']) expect(twoActions(t), t).toBe(false)
  })
  it('ville, jour et limite viennent du carnet ; une invention est refusée', () => {
    const src = 'Beni Mellal. SAMEDI 2 JANVIER Train ONX pour Ait Baha. Avant le 30.'
    const trip = { start: '2026-12-26', end: '2027-01-04' }
    const part = (o: object) => tripPart(o, src, trip, NOW)
    expect(part({ title: 'réserver le train pour Ait Baha', place: 'Beni Mellal', on: '2027-01-02' })).toEqual({ title: 'Réserver le train pour Ait Baha — Beni Mellal, sam. 2 janv.', deadline: new Date(2027, 0, 1, 20).toISOString() })
    expect(part({ title: 'Réserver le train du 2 pour Ait Baha', on: '2027-01-02', by: '2026-12-30' })).toEqual({ title: 'Réserver le train du 2 pour Ait Baha', deadline: new Date(2026, 11, 30, 20).toISOString() })
    expect(part({ title: 'Réserver le train pour Pakse' })).toBeNull()
    expect(part({ title: 'Réserver le train de 14h' })).toBeNull()
    expect(part({ title: 'Réserver le train', place: 'Cuzco', on: '2027-02-02' })).toEqual({ title: 'Réserver le train' })
  })
  it('les 4 tâches illisibles : complétées, séparées, sans doublon ; Annuler remet tout', async () => {
    await importTrip(parseTrip(guide(1))!, NOW)
    const before = await live()
    // Le titre que la V0.81 avait écrit sans le carnet
    const rail = (await db.tasks.filter((t) => /ONX/.test(t.title)).first())!
    const trips = await getTrips()
    const rec = Object.values(trips)[0]
    const key = Object.keys(rec.tasks).find((k) => rec.tasks[k] === rail.id)!
    await db.tasks.update(rail.id, { title: 'Réserver le billet ONX Ticket' })
    rec.taskTitles![key] = 'Réserver le billet ONX Ticket'
    rec.clear = { [key]: { from: rail.title, to: 'Réserver le billet ONX Ticket' } }
    await A.setMeta('trips', trips)
    await A.setMeta('titlesSeen', { [rail.id]: { titles: [rail.title, 'Réserver le billet ONX Ticket'] } })
    answer = full
    const r = (await clearTitles({ now: NOW }))!
    expect(calls[0]).toContain('Train ONX pour Ait Baha')
    const good = ['Réserver la randonnée aux trois villages — Beni Mellal, mar. 29 déc.', 'Réserver la table du réveillon chez Tamarin — Beni Mellal, jeu. 31 déc.', 'Réserver le train pour Ait Baha — Beni Mellal, sam. 2 janv.'].sort()
    expect(await live()).toEqual(good)
    expect((await db.tasks.get(rail.id))!.hardDeadline).toBe(new Date(2027, 0, 1, 20).toISOString())
    // Une seule lecture ; la version suivante du PDF garde tout
    expect(await clearTitles({ now: NOW })).toBeNull()
    expect(calls).toHaveLength(1)
    await importTrip(parseTrip(guide(2))!, NOW)
    expect(await live()).toEqual(good)
    expect((await db.tasks.get(rail.id))!.hardDeadline).toBe(new Date(2027, 0, 1, 20).toISOString())
    expect(await clearTitles({ now: NOW })).toBeNull()
    await r.undo!()
    expect(await live()).toEqual(before.map((t) => (/ONX/.test(t) ? 'Réserver le billet ONX Ticket' : t)).sort())
    expect(await clearTitles({ now: NOW })).toBeNull()
  })
  it('deux actions dans une phrase : deux tâches ; la phrase change, elles suivent', async () => {
    await importTrip(parseTrip(guide(1))!, NOW)
    answer = (b) => ({ tasks: [{ n: n(b, 'dîner du 31'), into: [{ title: 'Réserver le dîner du 31' }, { title: 'Réserver la randonnée du 29' }] }] })
    expect((await clearTitles({ now: NOW }))!.message).toContain('1 action séparée')
    const two = (await db.tasks.filter((t) => !t.deletedAt && /dîner du 31|randonnée du 29/.test(t.title)).toArray())
    expect(two).toHaveLength(2)
    expect(two[0].dueAt).toBe(two[1].dueAt)
    expect(two[0].importance).toBe(two[1].importance)
    await importTrip(parseTrip(guide(2))!, NOW)
    expect(await live()).toContain('Réserver la randonnée du 29')
    await importTrip(parseTrip(guide(3, 'réserver le massage'))!, NOW)
    expect((await live()).filter((t) => /dîner du 31|randonnée/.test(t))).toEqual([])
  })
  it('une action refusée : la tâche n’est pas séparée à moitié ; tâche renommée par toi : jamais envoyée', async () => {
    await importTrip(parseTrip(guide(1))!, NOW)
    const t = (await db.tasks.filter((x) => /ONX/.test(x.title)).first())!
    await db.tasks.update(t.id, { title: 'Mon train à moi' })
    answer = (b) => ({ tasks: [{ n: n(b, 'dîner du 31'), into: [{ title: 'Réserver le dîner du 31' }, { title: 'Réserver le spa Zenith' }] }] })
    const before = await live()
    expect(await clearTitles({ now: NOW })).toBeNull()
    expect(await live()).toEqual(before)
    expect(calls[0].split('À REVOIR (')[1].split('DÉJÀ REVUES')[0]).not.toContain('Mon train à moi')
  })
  it('hors voyage aussi : « appeler… et envoyer… » se sépare', async () => {
    await A.createTask({ title: 'Appeler la banque et envoyer le dossier' })
    answer = () => ({ titles: [{ n: 1, title: 'Appeler la banque', also: ['Envoyer le dossier'] }] })
    await clearTitles({ now: NOW })
    expect((await db.tasks.filter((t) => !t.deletedAt && /banque|dossier/.test(t.title)).toArray()).map((t) => t.title).sort()).toEqual(['Appeler la banque', 'Envoyer le dossier'])
  })
})
