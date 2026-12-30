import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, agendaEvents, applyCalendarBack, getDrafts, isMoment, knownEvents } from './calendar'
import { isPlaceName } from './countries'
import { isCity, withHours } from './eventTime'
import { followArrivals } from './jarvis/arrival'
import { parseAiReply } from './jarvis/ai'
import { getJournal, undoJournal } from './jarvis/journal'
import { runJarvis } from './jarvis/run'
import { receiveTrip } from './jarvis/tripCalendar'
import { resetGraphCache } from './network'
import { programEvents } from './program'
import { getTrips } from './tripImport'
import { pullMomentMoves, syncTripEvents } from './tripMirror'

/** Voyage inventé. La v2 garde l'étape de Sintra et avance le train de Porto. */
const NOW = new Date(2027, 3, 5, 9, 0)
const carnet = (v: number) => `PORTUGAL
Du lundi 5 au jeudi 8 avril 2027
Version ${v} du ${v} avril 2027

L'ESSENTIEL
Maintenant : réserver le guide.

LUNDI 5 AVRIL — Lisbonne
• 14h · Tour de Belém
• 19h30 · Dîner au marché
On dort : Alfama

MARDI 6 AVRIL — Sintra
• 9h-10h · Bus Lisbonne → Sintra
• 11h-13h · Palais de Sintra
• 13h30 · Déjeuner en terrasse
On dort : Sintra

MERCREDI 7 AVRIL — Porto
• ${v === 1 ? '10h-13h' : '9h-12h'} · Train Coimbra → Porto
• 15h · Caves de Gaia
On dort : Porto

JEUDI 8 AVRIL — Retour
• 8h-11h · Train Porto → Lisbonne

SOURCES
Blogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.
`
const send = (v: number) => receiveTrip(new Blob([`v${v}`], { type: 'application/pdf' }), 'portugal', carnet(v), `voici la v${v}`, NOW)
const program = async () => programEvents(Object.values(await getTrips())).map((e) => e.title)
const titles = async () => (await knownEvents()).map((e) => e.title).sort()
const at = (d: number, h: number, m = 0) => new Date(2027, 3, d, h, m).toISOString()

let db: CockpitDB
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  db = new CockpitDB(`keep-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  await A.setMeta('scriptVersion', 'V0.22')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('V0.73 : ce que tu as retiré du voyage ne revient pas', () => {
  it('« Sintra ne fait plus partie du voyage » : programme et Calendrier, puis la version suivante', async () => {
    await send(1)
    await runJarvis('ok', { now: NOW })
    expect(await titles()).toContain('Bus Lisbonne → Sintra')
    const r = await runJarvis('Sintra ne fait plus partie du voyage', { now: NOW })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('Sintra ne fait plus partie du voyage')
    expect((await program()).join()).not.toContain('Sintra')
    expect((await titles()).join()).not.toContain('Sintra')
    const v2 = await send(2)
    expect(v2.message).toContain('laissé de côté Sintra')
    expect((await program()).join()).not.toContain('Sintra')
    expect((await titles()).join()).not.toContain('Sintra')
    // Et le retour, dit aussi simplement
    expect((await runJarvis('remets Sintra dans le voyage', { now: NOW })).message).toContain('de nouveau partie')
    expect(await program()).toContain('Palais de Sintra')
  })

  it('« Annuler » dans la discussion remet tout', async () => {
    await send(1)
    await runJarvis('ok', { now: NOW })
    const before = [await program(), await titles()]
    await runJarvis('on ne va plus à Sintra', { now: NOW })
    expect((await undoJournal((await getJournal()).at(-1)!.id)).ok).toBe(true)
    expect([await program(), await titles()]).toEqual(before)
  })

  it('un seul jour, et un billet qui attend ton accord', async () => {
    await send(1)
    await addEvent({ title: 'Visite guidée de Sintra', start: at(6, 16), notes: 'Référence : ABC123', confirm: false, noAutoTasks: true })
    const r = await runJarvis('enlève Sintra du 6 avril du voyage', { now: NOW })
    expect(r.clarify?.question).toContain('retire aussi')
    expect(await titles()).toContain('Visite guidée de Sintra')
    expect(Object.values(await getTrips())[0].gone).toEqual([{ place: 'Sintra', date: '2027-04-06' }])
    await runJarvis('oui', { now: NOW })
    expect(await titles()).not.toContain('Visite guidée de Sintra')
  })

  it('un moment retiré le reste d’une version à l’autre ; « enlève le palais » n’est pas une étape', async () => {
    await send(1)
    await runJarvis('enlève le palais de Sintra', { now: NOW })
    expect(await program()).not.toContain('Palais de Sintra')
    expect(await program()).toContain('Bus Lisbonne → Sintra')
    await send(2)
    expect(await program()).not.toContain('Palais de Sintra')
  })

  it('un trajet effacé à la main dans l’app Calendrier n’est pas remis', async () => {
    await send(1)
    await runJarvis('ok', { now: NOW })
    const list = (await getDrafts()).filter((d) => !d.taskId)
    await applyCalendarBack(`X\n${JSON.stringify({ v: 'V0.22', done: list.map((d) => ({ id: d.id, op: 'save', ok: 1, ios: `ios-${d.id}` })) })}`)
    vi.setSystemTime(new Date(Date.now() + 60_000))
    await A.setMeta('calendar', { at: new Date().toISOString(), events: list.filter((d) => !d.title.startsWith('Bus')).map((d) => ({ id: `ios-${d.id}`, title: d.title, start: d.start, end: d.end })) })
    expect((await runJarvis('mets à jour le calendrier avec le guide', { now: NOW })).message).toContain('il est à jour')
  })
})

describe('V0.73 : un début et une fin, la journée entière pour les villes', () => {
  it('reconnaît une ville', () => {
    expect(isPlaceName('Vanha Rauma')).toBe(true)
    expect(isPlaceName('Hôtel Helsinki')).toBe(false)
    expect(isCity('📍 Lyon')).toBe(true)
    expect(isCity('Porto', ['Porto'])).toBe(true)
    expect(isCity('Bus pour Porto', ['Porto'])).toBe(false)
  })

  it('un document sans heure : estimée et dite ; une ville reste sur la journée', () => {
    const plan = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [
      { type: 'event', title: '📍 Helsinki', start: '2027-04-10', end: '2027-04-12', allDay: true },
      { type: 'event', title: 'Hôtel Riva', start: '2027-04-10', end: '2027-04-12', allDay: true },
    ] }), { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, NOW)
    expect(plan.commands[0]).toMatchObject({ allDay: true })
    expect(plan.commands[1]).toMatchObject({ start: at(10, 15), end: at(10, 16) })
    expect(plan.commands[1]).not.toHaveProperty('allDay')
    expect((plan.commands[1] as { notes: string }).notes).toContain('Heure estimée')
    expect(withHours({ kind: 'event', title: 'Concert', start: at(10, 0), allDay: true })).toMatchObject({ start: at(10, 20), end: at(10, 22) })
  })

  it('dit par toi sans heure : Jarvis la demande, puis pose l’événement', async () => {
    const r = await runJarvis('ajoute à l’agenda visite du musée samedi', { now: NOW })
    expect(r.clarify?.question).toContain('À quelle heure')
    expect(await getDrafts()).toHaveLength(0)
    const e = (await getJournal()).at(-1)!
    const r2 = await runJarvis('14h', { now: NOW, answer: e.id })
    expect(r2.ok).toBe(true)
    expect((await getDrafts())[0]).toMatchObject({ title: 'Visite du musée', start: at(10, 14), end: at(10, 15, 30) })
    expect(r2.message).toContain('fin estimée à 15:30')
  })

  it('« toute la journée », si tu le dis', async () => {
    await runJarvis('ajoute à l’agenda salon du livre samedi toute la journée', { now: NOW })
    expect((await getDrafts())[0]).toMatchObject({ title: 'Salon du livre', allDay: true })
  })
})

describe('V0.73 : le billet gagne sur le guide, après une question', () => {
  const ticket = () => runJarvis('ajoute au calendrier Train Porto Lisbonne jeudi de 9h15 à 12h15', { now: NOW })
  it('le billet arrive après le guide : la question, et chaque réponse', async () => {
    await send(1)
    const r = await ticket()
    expect(r.message).toContain('dit 9h15, le guide 8h')
    expect(r.clarify?.options).toEqual(['Garder mon Calendrier', 'Suivre le guide'])
    await runJarvis('oui', { now: NOW })
    const train = programEvents(Object.values(await getTrips())).find((e) => e.title === 'Train Porto → Lisbonne')!
    expect([train.start, train.end]).toEqual([at(8, 9, 15), at(8, 12, 15)])
    expect((await agendaEvents()).filter((e) => /Porto.*Lisbonne/.test(e.title))).toHaveLength(1)
  })
  it('« Suivre le guide » remet l’heure du guide dans le Calendrier', async () => {
    await send(1)
    await ticket()
    const e = (await getJournal()).at(-1)!
    await runJarvis('Suivre le guide', { now: NOW, answer: e.id })
    expect((await knownEvents()).find((x) => x.title === 'Train Porto Lisbonne')).toMatchObject({ start: at(8, 8), end: at(8, 11) })
  })
  it('le guide arrive après le billet : dit dans son message', async () => {
    await addEvent({ title: 'Train Porto Lisbonne', start: at(8, 9, 15), end: at(8, 12, 15), notes: 'Billet 1234', confirm: false, noAutoTasks: true })
    const r = await send(1)
    expect(r.message).toContain('ton billet dit 9h15, le guide 8h')
    expect((await knownEvents()).filter((x) => /Lisbonne$/.test(x.title))).toHaveLength(1)
  })
})

describe('V0.73 : visites et repas dans « Voyage », rappels qui suivent', () => {
  const moments = async () => (await getDrafts()).filter(isMoment)
  it('sans calendrier « Voyage », rien ; avec, le reflet suit le programme sans doubler l’agenda', async () => {
    await send(1)
    expect(await syncTripEvents(NOW)).toBe(0)
    await A.setMeta('calendarList', { at: NOW.toISOString(), cals: [{ id: 'P', title: 'Perso', isDefault: true }, { id: 'V', title: '✈️ Voyage' }] })
    const agenda = (await agendaEvents()).length
    expect(await syncTripEvents(NOW)).toBe(5)
    expect((await moments()).map((d) => d.title)).toEqual(['Tour de Belém', 'Dîner au marché', 'Palais de Sintra', 'Déjeuner en terrasse', 'Caves de Gaia'])
    expect((await moments()).every((d) => d.calendarId === 'V' && d.end > d.start)).toBe(true)
    expect(await agendaEvents()).toHaveLength(agenda)
    expect(await syncTripEvents(NOW)).toBe(0)
    await runJarvis('enlève les caves de Gaia', { now: NOW })
    await syncTripEvents(NOW)
    expect((await moments()).find((d) => d.title === 'Caves de Gaia')?.status).toBe('remove')
    // Déplacé à la main dans l'app Calendrier : le programme suit
    const d = (await moments()).find((x) => x.title === 'Palais de Sintra')!
    await applyCalendarBack(`X\n${JSON.stringify({ v: 'V0.22', done: [{ id: d.id, op: 'save', ok: 1, ios: 'I1' }] })}`)
    expect(await pullMomentMoves([{ id: 'I1', title: d.title, start: at(6, 15), end: at(6, 17) }], NOW)).toEqual(['Palais de Sintra'])
    expect(programEvents(Object.values(await getTrips())).find((e) => e.title === 'Palais de Sintra')).toMatchObject({ start: at(6, 15), end: at(6, 17) })
    expect(await syncTripEvents(NOW)).toBe(0)
  })

  it('le rappel d’arrivée suit le trajet, sauf si tu l’as déplacé', async () => {
    await send(1)
    const r = await runJarvis('rappelle-moi de retirer de l’argent quand j’arrive à Porto', { now: NOW })
    const id = r.touched!.id
    expect((await db.tasks.get(id))?.dueAt).toBe(at(7, 13))
    await send(2)
    await followArrivals(NOW)
    expect((await db.tasks.get(id))?.dueAt).toBe(at(7, 12))
    await A.updateTask(id, { dueAt: at(7, 18) })
    await runJarvis('le train Coimbra Porto est à 10h', { now: NOW })
    await followArrivals(NOW)
    expect((await db.tasks.get(id))?.dueAt).toBe(at(7, 18))
  })
})
