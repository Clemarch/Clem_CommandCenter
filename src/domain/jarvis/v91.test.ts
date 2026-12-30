import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { agendaEvents, getDrafts } from '../calendar'
import { resetGraphCache } from '../network'
import { programEvents } from '../program'
import { parseTrip } from '../trip'
import { getTrips, importTrip } from '../tripImport'
import { tierOf } from './ai'
import { refreshAsks } from './asks'
import { oneRequest } from './gate'
import { getJournal } from './journal'
import { getJarvisQueue, runDigest, runJarvis, watchConflicts } from './run'

/** Voyage inventé, la veille au soir. */
const NOW = new Date(2027, 3, 6, 20, 58)
const CARNET = `VOYAGE TEST
Du mardi 6 au jeudi 8 avril 2027
Version 1 du 5 avril 2027

MARDI 6 AVRIL — Vieille ville
• 9h30 · Marché couvert.
On dort : Beni Mellal (3 nuits)

MERCREDI 7 AVRIL — Randonnée et cascades
• 8h · Randonnée aux trois villages, environ 3h.
• 12h · Déjeuner de la randonnée chez l'habitant.
• 14h · Les cascades de Oued Zem, environ 2h.
On dort : Beni Mellal (2 nuits)

JEUDI 8 AVRIL — Repos
• 10h · Musée royal.
On dort : Beni Mellal (1 nuit)
`
const SAID = 'finalement nous avons changé les plans. Demain nous partons à 9h avec un bus directement aux cascades de Oued Zem. Oublie et supprime tout ce qui concerne la randonee. Compris ? Corrige le calendrier.'

let db: CockpitDB
type Sent = { messages: Array<{ content: string }>; tier: string }
/** IA simulée : `answer` reçoit tout ce qui lui est envoyé et répond avec les codes (E1, T2…) qu'elle y lit. */
function fakeAi(answer: (all: string) => unknown) {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/ai/chat')) return new Response('', { status: 404 })
    const body = JSON.parse(String(init!.body)) as Sent
    sent.push(body)
    return new Response(JSON.stringify({ content: JSON.stringify(answer(body.messages.at(-1)!.content)) }))
  }))
  return sent
}
const code = (all: string, k: string, title: string) => all.match(new RegExp(`\\b(${k}\\d+)=${title}`))?.[1]
const tomorrow = async () => (await agendaEvents()).filter((e) => new Date(e.start).getDate() === 7).sort((a, b) => a.start.localeCompare(b.start)).map((e) => `${new Date(e.start).getHours()}h ${e.title}`)

beforeEach(async () => {
  db = new CockpitDB(`v89-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('V0.91 : changer les plans en une phrase', () => {
  beforeEach(async () => { await importTrip(parseTrip(CARNET)!, NOW) })
  const plan = (all: string) => ({
    actions: [
      { type: 'event', title: 'Bus pour les cascades de Oued Zem', start: '2027-04-07T09:00', end: '2027-04-07T10:00' },
      { type: 'eventDelete', event: code(all, 'E', 'Randonnée aux') }, { type: 'eventDelete', event: code(all, 'E', 'Déjeuner de la') },
    ], confidence: 0.92,
  })

  it('la phrase de la capture : l’IA la lit en entier, la randonnée part, les cascades restent, le départ de 9 h est créé', async () => {
    const sent = fakeAi(plan)
    const r = await runJarvis(SAID, { now: NOW })
    expect(sent[0].tier).toBe('heavy')
    expect(sent[0].messages.map((m) => m.content).join('\n')).toContain('CHANGEMENT DE PLANS')
    expect(r.ok).toBe(true)
    expect(r.ai).toBe(true)
    expect(await tomorrow()).toEqual(['9h Bus pour les cascades de Oued Zem', '14h Les cascades de Oued Zem'])
    // Le carnet n'a pas eu besoin d'une nouvelle version, et tout s'annule d'un coup
    expect((await getTrips())[Object.keys(await getTrips())[0]].version).toBe(1)
    await r.undo!()
    expect(await tomorrow()).toEqual(['8h Randonnée aux trois villages', '12h Déjeuner de la randonnée chez l\'habitant', '14h Les cascades de Oued Zem'])
  })

  it('retirer un moment n’emporte pas l’événement créé dans la même demande, même s’ils se ressemblent', async () => {
    fakeAi((all) => ({ actions: [
      { type: 'event', title: 'Bus et randonnée douce', start: '2027-04-07T08:30', end: '2027-04-07T09:30' },
      { type: 'eventDelete', event: code(all, 'E', 'Randonnée aux') },
    ], confidence: 0.9 }))
    await runJarvis(SAID, { now: NOW })
    expect((await getDrafts()).filter((d) => d.title === 'Bus et randonnée douce' && !['remove', 'removed'].includes(d.status))).toHaveLength(1)
  })

  it('sans réseau, rien n’est retiré au hasard : la demande attend', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const before = await tomorrow()
    const r = await runJarvis(SAID, { now: NOW, fallback: 'ask' })
    expect(r.queued).toBe(true)
    expect(await tomorrow()).toEqual(before)
    expect((await getJarvisQueue()).map((q) => q.said)).toEqual([SAID])
  })

  it('une action impossible est dite, pas passée sous silence', async () => {
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'ios1', title: 'Massage', start: new Date(2027, 3, 8, 18).toISOString(), end: new Date(2027, 3, 8, 19).toISOString() }] })
    fakeAi((all) => ({ actions: [{ type: 'eventDelete', event: code(all, 'E', 'Randonnée aux') }, { type: 'eventEdit', event: code(all, 'E', 'Massage'), start: '2027-04-08T20:00' }], confidence: 0.9 }))
    const r = await runJarvis('enlève la randonnée, et mets le massage à 20h', { now: NOW })
    expect(r.message).toMatch(/Pas fait : .*Cockpit Sync/s)
  })

  it('un ordre simple reste immédiat, sans IA', async () => {
    const sent = fakeAi(() => ({ actions: [], confidence: 0 }))
    expect((await runJarvis('supprime les cascades', { now: NOW })).message).toContain('Les cascades de Oued Zem')
    expect(sent).toHaveLength(0)
    expect(programEvents(Object.values(await getTrips())).some((e) => /cascades/.test(e.title))).toBe(false)
  })

  it('un rendez-vous nommé par sa date, au-delà de deux semaines, est connu de l’IA', async () => {
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'far', title: 'Dentiste', start: new Date(2027, 4, 20, 9).toISOString(), end: new Date(2027, 4, 20, 10).toISOString() }] })
    const sent = fakeAi(() => ({ actions: [], say: 'ok', confidence: 0.9 }))
    await runJarvis('le 20 mai je préfère passer l’après-midi, change le rendez-vous et préviens-moi si ça coince', { now: NOW })
    expect(sent[0].messages.at(-1)!.content).toContain('=Dentiste')
  })

  it('une ou plusieurs demandes ?', () => {
    for (const one of ['supprime la randonnée', 'le bus est à 9h. Merci', 'décale le massage à 20h', 'on ne passe plus du tout par Oulu']) expect(oneRequest(one), one).toBe(true)
    for (const many of [SAID, 'supprime la randonnée, on part à 9h', 'enlève le musée et ajoute un café à 10h', 'supprime tout ce qui concerne la randonnée']) expect(oneRequest(many), many).toBe(false)
    expect(tierOf(SAID)).toBe('heavy')
    expect(tierOf('ajoute du lait')).toBe('fast')
  })
})

describe('V0.91 : une tâche faite n’est plus proposée', () => {
  const at = (h: number) => new Date(2027, 3, 6, h).toISOString()
  const timed = async (title: string, h: number) => { const id = await A.createTask({ title, dueAt: at(h) }); await db.tasks.update(id, { timed: true, durationMin: 30 }); return id }

  it('« Je décale ? » se ferme quand la tâche est validée', async () => {
    const id = await timed('Réserver le van', 10)
    await watchConflicts(NOW)
    expect((await getJournal()).at(-1)!.reply).toContain('Réserver le van')
    await A.completeTask(id, NOW)
    await refreshAsks(NOW)
    expect((await getJournal()).at(-1)!.clarify!.answered).toBe('Déjà réglé')
  })

  it('il en reste une : seule celle-là est encore proposée, sans nouvelle question', async () => {
    const id = await timed('Réserver le van', 10)
    await timed('Appeler la banque', 11)
    await watchConflicts(NOW)
    await A.completeTask(id, NOW)
    await refreshAsks(NOW)
    const e = (await getJournal()).at(-1)!
    expect(e.reply).not.toContain('van')
    expect(e.reply).toContain('Appeler la banque')
    expect(e.clarify!.answered).toBeUndefined()
    expect(await watchConflicts(NOW)).toBeNull()
  })

  it('le bilan du soir ne propose plus de reporter ce qui est fait', async () => {
    const id = await A.createTask({ title: 'Réserver le van', dueAt: at(18) })
    await runDigest(NOW, 'evening')
    expect((await getJournal()).at(-1)!.clarify!.options).toContain('Tout reporter à demain')
    await A.completeTask(id, NOW)
    await refreshAsks(NOW)
    const e = (await getJournal()).at(-1)!
    expect(e.clarify!.options).toEqual(['Organiser demain'])
    expect(e.reply).toContain('Fait aujourd’hui : 1 tâche')
    expect(e.reply).not.toContain('reporter')
  })

  it('l’IA ne peut pas reporter une tâche déjà faite', async () => {
    const id = await A.createTask({ title: 'Réserver le van', dueAt: at(18) })
    fakeAi((all) => ({ actions: [{ type: 'snooze', task: code(all, 'T', 'Réserver le van'), to: 'tomorrow' }], confidence: 0.6, alt: { actions: [] } }))
    const r = await runJarvis('le van on verra ça plus tard si on a le temps', { now: NOW, fallback: 'ask' })
    expect(r.pending).toHaveLength(1)
    await A.completeTask(id, NOW)
    await refreshAsks(NOW)
    expect((await getJournal()).at(-1)!.clarify!.answered).toBe('Déjà réglé')
    await r.apply!()
    expect((await db.tasks.get(id))!.dueAt).toBe(at(18))
  })
})

describe('V0.91 : ranger plusieurs objets dans un autre projet', () => {
  it('« associe tous les objets dessin du projet loisir au projet dessin » : tâches, notes et listes d’un coup, annulable', async () => {
    const from = await A.createProject({ name: 'Loisirs' })
    const to = await A.createProject({ name: 'Dessin' })
    const t = await A.createTask({ title: 'Dessiner un chat', projectId: from })
    const other = await A.createTask({ title: 'Réserver le tennis', projectId: from })
    const n = await A.saveNote({ id: 'n1', title: 'Méthode Loomis', body: 'x', projectId: from })
    const l = await A.createList('Recommandations dessin', from)
    for (let i = 0; i < 60; i++) await A.saveNote({ id: `z${i}`, title: `Autre note ${i}`, body: 'x' })
    const sent = fakeAi((all) => ({ actions: [{ type: 'move', items: [code(all, 'T', 'Dessiner un chat'), code(all, 'N', 'Méthode Loomis'), code(all, 'L', 'Recommandations dessin')], project: code(all, 'P', 'Dessin') }], confidence: 0.9 }))
    const r = await runJarvis('Je veux dissocier le loisir du dessin. Associé tous les objets dessin actuellement dans le projet loisir au projet dessin.', { now: NOW })
    const context = sent[0].messages.at(-1)!.content
    // L'IA voit où chaque objet est rangé aujourd'hui
    const p = code(context, 'P', 'Loisirs')
    expect(context).toMatch(new RegExp(`=Méthode Loomis \\(${p}\\)`))
    expect(context).toMatch(new RegExp(`=Recommandations dessin \\(${p}\\)`))
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/Rangé dans Dessin : 1 tâche, 1 note, 1 liste/)
    const where = async () => [(await db.tasks.get(t))!.projectId, (await db.notes.get(n.id))!.projectId, (await db.lists.get(l))!.projectId, (await db.tasks.get(other))!.projectId]
    expect(await where()).toEqual([to, to, to, from])
    await r.undo!()
    expect(await where()).toEqual([from, from, from, from])
  })
})
