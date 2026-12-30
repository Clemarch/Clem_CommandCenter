import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import * as C from './calendar'
import { parseCommand, type Ctx } from './jarvis/parse'
import { parseAiReply } from './jarvis/ai'
import { localCapture } from './jarvis/capture'
import { runJarvis } from './jarvis/run'
import { splitEntries } from '../bridge/mailbox'

let db: CockpitDB
const NOW = new Date(2026, 11, 7, 10, 0)
beforeEach(async () => {
  db = new CockpitDB(`cal-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

const CALS: C.CalInfo[] = [
  { id: 'C1', title: 'Perso', isDefault: true },
  { id: 'C2', title: 'Nous deux' },
  { id: 'C3', title: 'moi@gmail.com' },
]
const setCals = async () => {
  await A.setMeta('calendarList', { at: NOW.toISOString(), cals: CALS })
  await A.setMeta('calShared', 'C2')
  // Le prénom vient de la liste de cadeaux, jamais du code
  await A.createList('Cadeaux Camille')
}
const ctx: Ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }

describe('choix du calendrier', () => {
  const s = { defaultId: 'C1', sharedId: 'C2', people: ['Camille'] }
  it('le calendrier nommé, puis le partagé pour Camille ou « nous », sinon le défaut', () => {
    expect(C.pickCalendar('mets ça dans moi@gmail.com', CALS, s)?.id).toBe('C3')
    expect(C.pickCalendar('dîner avec Camille samedi', CALS, s)?.id).toBe('C2')
    expect(C.pickCalendar('partagé', CALS, s)?.id).toBe('C2')
    expect(C.pickCalendar('pour nous deux', CALS, s)?.id).toBe('C2')
    expect(C.pickCalendar('dentiste jeudi', CALS, s)?.id).toBe('C1')
    expect(C.pickCalendar('dentiste jeudi', CALS, { defaultId: 'C3' })?.id).toBe('C3')
    // Pas de défaut réglé : celui de l'iPhone
    expect(C.pickCalendar(undefined, CALS, {})?.id).toBe('C1')
    // Pas de calendrier partagé réglé : le défaut
    expect(C.pickCalendar('avec Camille', CALS, { defaultId: 'C1' })?.id).toBe('C1')
    expect(C.pickCalendar('x', [], s)).toBeUndefined()
  })
})

describe('Jarvis comprend « ajoute à l’agenda »', () => {
  it('titre, date, heure de fin, lieu ; sans le mot agenda, ça reste une tâche', () => {
    const c = parseCommand('ajoute à l’agenda dîner chez Paul samedi 20h', ctx, NOW)
    expect(c).toMatchObject({ kind: 'event', title: 'Dîner chez Paul' })
    expect(new Date((c as { start: string }).start)).toEqual(new Date(2026, 11, 12, 20, 0))
    const r = parseCommand("mets dans l'agenda partagé rdv dentiste jeudi de 14h à 15h30 à Lyon", ctx, NOW) as Extract<ReturnType<typeof parseCommand>, { kind: 'event' }>
    expect(r).toMatchObject({ kind: 'event', title: 'Rendez-vous dentiste', location: 'Lyon' })
    expect(new Date(r.start)).toEqual(new Date(2026, 11, 10, 14, 0))
    expect(new Date(r.end!)).toEqual(new Date(2026, 11, 10, 15, 30))
    expect(r.calendar).toContain('partagé')
    const allDay = parseCommand('calendrier : anniversaire de Léa le 20 décembre', ctx, NOW)
    expect(allDay).toMatchObject({ kind: 'event', title: 'Anniversaire de Léa', allDay: true })
    expect(parseCommand('rappelle-moi d’appeler le dentiste jeudi 14h', ctx, NOW)?.kind).toBe('task')
    expect(parseCommand('qu’est-ce que j’ai dans l’agenda demain ?', ctx, NOW)?.kind).not.toBe('event')
    expect(parseCommand('ajoute à l’agenda', ctx, NOW)?.kind).not.toBe('event')
  })

  it('une capture « mets au calendrier » part à l’IA, qui lit le billet', () => {
    expect(localCapture({ consigne: 'mets au calendrier', contenu: 'Vol AF901' }, ctx, NOW)).toBeNull()
    expect(localCapture({ consigne: 'ajoute le rdv', contenu: 'Dr Martin' }, ctx, NOW)).toBeNull()
    const plan = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [
      { type: 'event', title: 'vol Paris → Helsinki (AF901)', start: '2026-12-12T10:35', end: '2026-12-13T05:50', location: 'CDG T2E', notes: 'Réf. XYZ', calendar: 'partagé' },
      { type: 'event', title: 'Hôtel Riva', start: '2026-12-13', end: '2026-12-16', allDay: true },
      { type: 'event', title: 'cassé', start: 'demain' },
    ] }), { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, NOW)
    expect(plan.commands).toHaveLength(2)
    expect(plan.dropped).toBe(1)
    expect(plan.commands[0]).toMatchObject({ kind: 'event', title: 'Vol Paris → Helsinki (AF901)', location: 'CDG T2E', calendar: 'partagé' })
    expect(plan.summary).toContain('Agenda : Vol Paris → Helsinki (AF901) (12/12 10h35)')
    // Enregistrement déjà proposé par l'IA : pas de tâche automatique en double
    const p2 = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [
      { type: 'event', title: 'Vol', start: '2026-12-12T10:35' }, { type: 'task', title: 'Faire l’enregistrement', due: '2026-12-11T10:35' },
    ] }), { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, NOW)
    expect(p2.commands[0]).toMatchObject({ kind: 'event', noAutoTasks: true })
  })
})

describe('événements : brouillon, envoi, retour du script', () => {
  it('un vol crée l’événement dans le partagé, l’enregistrement la veille et le départ ; Annuler retire tout', async () => {
    await setCals()
    const r = await runJarvis('ajoute au calendrier vol Paris Helsinki avec Camille vendredi 10h35')
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/^Agenda \(Nous deux\) : Vol Paris Helsinki avec Camille · ven\. 11 déc\. 10:35 · \+ 2 tâches/)
    const [d] = await C.getDrafts()
    expect(d).toMatchObject({ status: 'pending', calendarId: 'C2', calendarTitle: 'Nous deux' })
    const tasks = await db.tasks.filter((t) => !t.deletedAt).toArray()
    const checkin = tasks.find((t) => t.title.startsWith("Faire l'enregistrement"))!
    expect(new Date(checkin.dueAt!)).toEqual(new Date(2026, 11, 10, 10, 35))
    const go = tasks.find((t) => t.title.startsWith("Partir pour l'aéroport"))!
    expect(new Date(go.dueAt!)).toEqual(new Date(2026, 11, 11, 8, 5))
    expect(go.alarm).toBe(true)
    // Ce que le script recevra
    expect(C.opsOf(await C.getDrafts())).toEqual([expect.objectContaining({ id: d.id, op: 'save', t: 'Vol Paris Helsinki avec Camille', cal: 'Nous deux', calId: 'C2', a: 0 })])
    await r.undo!()
    expect(await C.getDrafts()).toEqual([expect.objectContaining({ status: 'remove' })])
    expect((await db.tasks.filter((t) => !t.deletedAt).toArray()).some((t) => t.title.includes('aéroport'))).toBe(false)
  })

  it('changer l’heure déplace aussi les tâches liées ; changer de calendrier renvoie l’événement', async () => {
    await setCals()
    const { draft } = await C.addEvent({ title: 'Train pour Lyon', start: new Date(2026, 11, 9, 8, 0).toISOString() })
    expect(draft.calendarId).toBe('C1')
    expect(draft.taskIds).toHaveLength(1)
    // Le script l'a créé
    const back = (done: object[]) => `COCKPIT-CALS/1 x\n${JSON.stringify({ cals: [{ id: 'C1', t: 'Perso', c: '1BADF8', d: 1 }, { id: 'C2', t: 'Nous deux' }], done })}`
    expect(await C.applyCalendarBack(back([{ id: draft.id, op: 'save', ok: 1, ios: 'EV1' }]))).toEqual({ done: 1, errors: 0 })
    let [d] = await C.getDrafts()
    expect(d).toMatchObject({ status: 'added', iosId: 'EV1' })
    expect(C.opsOf([d])).toEqual([])
    expect(await C.getCalendars()).toEqual([{ id: 'C1', title: 'Perso', color: '#1BADF8', isDefault: true }, { id: 'C2', title: 'Nous deux' }])
    await C.updateEvent(d.id, { start: new Date(2026, 11, 9, 9, 0).toISOString(), calendarId: 'C2' })
    ;[d] = await C.getDrafts()
    expect(d).toMatchObject({ status: 'pending', calendarTitle: 'Nous deux' })
    expect(new Date(d.end)).toEqual(new Date(2026, 11, 9, 10, 0)) // la durée est gardée
    expect(C.opsOf([d])[0]).toMatchObject({ ios: 'EV1', calId: 'C2' })
    const go = (await db.tasks.get(d.taskIds![0]))!
    expect(new Date(go.dueAt!)).toEqual(new Date(2026, 11, 9, 8, 15))
    // Erreur du script : visible, et « Réessayer » le renvoie
    await C.applyCalendarBack(back([{ id: d.id, op: 'save', ok: 0, err: 'introuvable' }]))
    ;[d] = await C.getDrafts()
    expect(d).toMatchObject({ status: 'error', error: 'introuvable' })
    await C.retryEvent(d.id)
    expect((await C.getDrafts())[0].status).toBe('pending')
  })

  it('« me demander avant » : brouillon à confirmer, jamais envoyé tant qu’il n’est pas confirmé', async () => {
    await setCals()
    await A.setMeta('calAsk', true)
    const { draft } = await C.addEvent({ title: 'Mariage de Léa', start: new Date(2026, 11, 19).toISOString(), allDay: true })
    expect(draft.status).toBe('draft')
    expect(new Date(draft.start)).toEqual(new Date(2026, 11, 19, 0, 0))
    expect(new Date(draft.end)).toEqual(new Date(2026, 11, 19, 23, 59))
    expect(C.opsOf(await C.getDrafts())).toEqual([])
    expect(C.draftsAsEvents(await C.getDrafts())).toHaveLength(1) // déjà visible dans l'agenda du Cockpit
    expect(C.visibleDrafts(await C.getDrafts(), NOW)).toHaveLength(1)
    await C.confirmEvent(draft.id)
    expect(C.opsOf(await C.getDrafts())).toHaveLength(1)
    // Un brouillon jamais envoyé, retiré : oublié sans rien demander au script
    const second = (await C.addEvent({ title: 'Pot', start: new Date(2026, 11, 20, 18).toISOString() })).draft
    await C.removeEvent(second.id)
    expect((await C.getDrafts()).map((x) => x.id)).toEqual([draft.id])
  })

  it('le retour du script n’est pas pris pour une capture', () => {
    const r = splitEntries([{ seq: 1, text: 'COCKPIT-CALS/1 x\n{"cals":[]}' }, { seq: 2, text: 'pain' }])
    expect(r.calBack).toHaveLength(1)
    expect(r.plain).toEqual([{ externalId: 'ccin:mb2', text: 'pain' }])
  })

  it('pas de tâche pour un rendez-vous ordinaire, ni pour un vol déjà passé', () => {
    expect(C.eventTasks({ title: 'Dentiste', start: new Date(2026, 11, 9, 14).toISOString() }, NOW)).toEqual([])
    expect(C.eventTasks({ title: 'Vol AF901', start: new Date(2026, 11, 6, 14).toISOString() }, NOW)).toEqual([])
    // Vol demain à 8 h : l'enregistrement est dû tout de suite (dans 5 min), pas dans le passé
    const t = C.eventTasks({ title: 'Vol AF901', start: new Date(2026, 11, 8, 8).toISOString() }, NOW)
    expect(new Date(t[0].dueAt)).toEqual(new Date(2026, 11, 7, 10, 5))
  })
})

describe('tâches à heure fixe → créneaux dans le Calendrier (V0.15)', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
  const union = async () => A.setMeta('calendarList', { at: NOW.toISOString(), cals: [...CALS, { id: 'C9', title: 'UNION' }] })
  const mine = async () => (await C.getDrafts()).filter((d) => d.taskId)

  it('une tâche avec une heure devient un événement d’1 h dans le calendrier choisi ; il suit la tâche', async () => {
    await union()
    await A.setMeta('calTasks', { calendarId: 'C9' })
    const id = await A.createTask({ title: 'Appeler le notaire', dueAt: at(8, 10) })
    // V0.21 : « dans la journée » (9 h pile sans heure choisie) ne fait pas de créneau
    await A.createTask({ title: 'Dans la journée', dueAt: at(8, 9) })
    await A.createTask({ title: 'Sans heure', dueAt: at(8, 0) })
    await A.createTask({ title: 'Pas de date' })
    expect(await C.syncTaskEvents(NOW)).toBe(1)
    const [d] = await mine()
    expect(d).toMatchObject({ id: `cctask:${id}`, taskId: id, title: 'Appeler le notaire', start: at(8, 10), end: at(8, 11), calendarTitle: 'UNION', status: 'pending' })
    expect(C.opsOf(await C.getDrafts())).toEqual([expect.objectContaining({ id: `cctask:${id}`, op: 'save', cal: 'UNION', calId: 'C9' })])
    // Pas dans l'agenda une 2e fois, ni dans la carte « événements »
    expect(C.draftsAsEvents(await C.getDrafts())).toEqual([])
    expect(C.visibleDrafts(await C.getDrafts(), NOW)).toEqual([])
    // Rien n'a changé : rien à faire
    expect(await C.syncTaskEvents(NOW)).toBe(0)
    // Le script l'a créé, puis la tâche est reportée : l'événement bouge
    await C.applyCalendarBack(`${C.CALS_HEADER}\n${JSON.stringify({ done: [{ id: `cctask:${id}`, op: 'save', ok: 1, ios: 'EV1' }] })}`, NOW)
    expect(C.taskEventIds(await C.getDrafts())).toEqual(new Set(['EV1']))
    await A.updateTask(id, { dueAt: at(9, 14, 30) })
    expect(await C.syncTaskEvents(NOW)).toBe(1)
    expect((await mine())[0]).toMatchObject({ start: at(9, 14, 30), end: at(9, 15, 30), status: 'pending', iosId: 'EV1' })
    // Faite avant l'heure : l'événement part
    await A.setTaskStatus(id, 'done')
    await C.syncTaskEvents(NOW)
    expect((await mine())[0].status).toBe('remove')
    expect(C.opsOf(await C.getDrafts())).toEqual([expect.objectContaining({ op: 'remove', ios: 'EV1' })])
  })

  it('V0.75 : sans réglage, les tâches restent dans le calendrier où elles étaient déjà', async () => {
    await union()
    await A.setMeta('calTasks', { calendarId: 'C9' })
    await A.createTask({ title: 'Appeler le notaire', dueAt: at(8, 10) })
    await C.syncTaskEvents(NOW)
    await A.setMeta('calTasks', null)
    expect((await C.getTaskCal()).calendar?.id).toBe('C9')
    await A.createTask({ title: 'Passer à la poste', dueAt: at(8, 15) })
    await C.syncTaskEvents(NOW)
    expect((await mine()).map((d) => d.calendarId)).toEqual(['C9', 'C9'])
    // Le choix est retenu, même quand il n'y a plus aucune tâche
    expect(await A.getMeta('calTasks')).toMatchObject({ calendarId: 'C9' })
  })

  it('réglages : durée, calendrier choisi, désactivé = tout retiré', async () => {
    await union()
    await A.setMeta('calTasks', { minutes: 30, calendarId: 'C1' })
    await A.createTask({ title: 'Gants', dueAt: at(8, 8, 30) })
    await C.syncTaskEvents(NOW)
    expect((await mine())[0]).toMatchObject({ end: at(8, 9), calendarTitle: 'Perso' })
    await A.setMeta('calTasks', { on: false })
    await C.syncTaskEvents(NOW)
    expect((await mine())[0].status).toBe('remove')
  })
})

describe('synchro dans les deux sens (V0.21)', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
  it('le créneau prend la durée de la tâche ; déplacé dans le Calendrier, il déplace la tâche', async () => {
    await A.setMeta('calendarList', { at: NOW.toISOString(), cals: [...CALS, { id: 'C9', title: 'UNION' }] })
    const id = await A.createTask({ title: 'Réserver le bateau', dueAt: at(8, 14) })
    await A.updateTask(id, { timed: true, durationMin: 240 })
    await C.syncTaskEvents(NOW)
    expect((await C.getDrafts()).find((d) => d.taskId === id)).toMatchObject({ start: at(8, 14), end: at(8, 18) })
    await C.applyCalendarBack(`${C.CALS_HEADER}\n${JSON.stringify({ done: [{ id: `cctask:${id}`, op: 'save', ok: 1, ios: 'EV7' }] })}`, NOW)
    // Dans l'app Calendrier : déplacé à 15 h et raccourci à 2 h
    const moved = await C.pullTaskMoves([{ id: 'EV7', title: 'Réserver le bateau', start: at(8, 15), end: at(8, 17) }], NOW)
    expect(moved).toEqual(['Réserver le bateau'])
    const t = await A.currentDb().tasks.get(id)
    expect(t).toMatchObject({ dueAt: at(8, 15), timed: true, durationMin: 120 })
    // Plus rien à renvoyer : le Cockpit et le Calendrier sont d'accord
    expect(await C.syncTaskEvents(NOW)).toBe(0)
    expect(await C.pullTaskMoves([{ id: 'EV7', title: 'Réserver le bateau', start: at(8, 15), end: at(8, 17) }], NOW)).toEqual([])
  })
})

describe('heure d’une tâche', () => {
  it('« me la remontrer » d’abord ; une deadline en journée ; ni minuit ni 23 h', () => {
    const d = (h: number, m = 0) => new Date(2026, 11, 8, h, m).toISOString()
    expect(C.taskSlot({ dueAt: d(9) })).toBeNull()
    expect(C.taskSlot({ dueAt: d(9), timed: true })?.getHours()).toBe(9)
    expect(C.taskSlot({ dueAt: d(10) })?.getHours()).toBe(10)
    expect(C.taskSlot({ dueAt: d(0) })).toBeNull()
    expect(C.taskSlot({ hardDeadline: d(14) })?.getHours()).toBe(14)
    expect(C.taskSlot({ hardDeadline: d(23, 59) })).toBeNull()
    expect(C.taskSlot({})).toBeNull()
  })
})

describe('V0.26 : envoi vers le Calendrier de l’iPhone', () => {
  const cfg = { url: 'https://box.example', token: 'k' }
  it('un dépôt refusé n’est plus silencieux, les mêmes événements repartent après 10 min, « Envoyer » confirme les brouillons', async () => {
    await A.setMeta('calAsk', true)
    const { draft } = await C.addEvent({ title: 'Vol Helsinki → Vanha Rauma', start: '2026-12-20T08:00', notes: 'x'.repeat(5000), noAutoTasks: true })
    expect(draft.status).toBe('draft')
    const bodies: string[] = []
    let status = 413
    const f = vi.fn(async (_u: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response('', { status }) }) as unknown as typeof fetch
    // Brouillon : rien ne part tant qu'il n'est pas confirmé ; « Envoyer » le confirme
    expect(C.opsOf(await C.getDrafts())).toHaveLength(0)
    await C.confirmEvent(draft.id)
    await expect(C.pushCalendarOut(cfg, f)).rejects.toThrow(/trop d’événements/)
    expect(await A.getMeta('calPushError')).toMatch(/refusé/)
    status = 200
    expect(await C.pushCalendarOut(cfg, f)).toBe(true)
    expect(await A.getMeta('calPushError')).toBe('')
    expect(JSON.parse(bodies[1])[0].n.length).toBe(1200)
    // Même contenu : pas de second dépôt tout de suite, mais 10 min plus tard (le casier a pu être vidé sans création)
    expect(await C.pushCalendarOut(cfg, f)).toBe(false)
    expect(await C.pushCalendarOut(cfg, f, { now: new Date(NOW.getTime() + 11 * 60_000) })).toBe(true)
  })
})
