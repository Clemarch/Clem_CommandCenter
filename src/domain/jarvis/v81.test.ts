import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { buildSnapshot } from '../lists/share'
import { labelSubject, parseTrip } from '../trip'
import { getTrips, importTrip } from '../tripImport'
import { setPlace } from '../tripPlace'
import { checkedTitle, clearTitles, unclearTitle } from './clearTitles'
import { runPendingJarvisInbox } from './inbox'
import { foldNotes, pageUrl, repairLostLinks, withSource } from './keepLink'
import { parseCommand, type Command, type Ctx } from './parse'
import { replyToInbox } from './reply'

const NOW = new Date(2026, 11, 27, 9, 0)
/** Voyage inventé, dans la mise en page du carnet qui donnait des titres illisibles. */
const maroc = (v: number, train = 'application ONX Ticket, gare, ou bureau de la vieille ville') => `MAROC TEST
Du samedi 26 décembre 2026 au lundi 4 janvier 2027
Version ${v} du 27 décembre 2026

À RÉSERVER OU VÉRIFIER, ET POUR QUAND
• Train pour Ait Baha, le 2 janvier : ${train}.
• Dîner du 31, avant lundi 28 : c'est le réveillon dans un petit village. Les adresses sont peu nombreuses, réserver par téléphone.
• Avant le 29 : réserver la randonnée.

DIMANCHE 27 DÉCEMBRE — Beni Mellal
• 9h · Aujourd'hui, à faire : réserver le dîner du 31 et la randonnée du 29.
On dort : Beni Mellal (nuit 2 sur 5)

LUNDI 28 DÉCEMBRE — Les cascades
• 9h · Cascade de Oued Zem.
On dort : Beni Mellal (nuit 3 sur 5)
`
const REEL = 'https://www.instagram.com/p/Dcolor1/'
const PAGE = `[Publication Instagram : ${REEL}]\nTitre : Publication de @atelier.test\nDeux livres de coloriage à offrir : Colorier les Alpes et Colorier la mer.`
type Rich = Extract<Command, { kind: 'listAdd' }>

let db: CockpitDB
let answer: (body: string) => unknown
let calls: string[]
beforeEach(async () => {
  db = new CockpitDB(`v81-${Math.random()}`)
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
const refOf = (body: string, name: string) => body.match(new RegExp(`(L\\d+)[^\\n]{0,8}${name}`))?.[1]

describe('V0.81 : titres tirés d’un carnet', () => {
  it('l’étiquette dit quoi ; une date seule ne compte pas', () => {
    for (const l of ['Avant le 8', 'Aujourd\'hui (dim. 27)', 'Lundi 28 au plus tard', 'Maintenant', 'D’ici le 3 janvier']) expect(labelSubject(l), l).toBeUndefined()
    expect(labelSubject('Dîner du 31 (réveillon)')).toBe('Dîner du 31')
    const t = parseTrip(maroc(1))!
    expect(t.todos.map((x) => x.title)).toEqual(['Réserver : Train pour Ait Baha, le 2 janvier', 'Réserver : Dîner du 31, avant lundi 28', 'Réserver la randonnée'])
    expect(t.todos[0].details).toContain('ONX Ticket')
  })
})

describe('V0.81 : Jarvis réécrit seul les titres illisibles', () => {
  it('reconnaît ceux de la capture, laisse les titres clairs', () => {
    for (const t of ['C\'est le réveillon dans un petit village. Les adresses', 'Application ONX Ticket, gare, ou bureau de la vieille ville', 'Riad Ziz, +212 30 00 00 000, ou Booking', 'Réception de l\'hôtel ou agence, avec prise en charge à l\'hôtel', 'Réserver le dîner du 31 et la randonnée du 29 — Beni Mellal, dim. 27 déc.']) expect(unclearTitle(t), t).toBe(true)
    for (const t of ['Appeler maman', 'Dentiste', 'Cadeau pour Léa', 'S\'inscrire à l\'atelier compost', 'Réserver le train pour Ait Baha']) expect(unclearTitle(t), t).toBe(false)
  })
  it('un titre inventé, trop long ou sans verbe est refusé', () => {
    const t = { title: 'Application ONX', details: 'Train du 2 : application ONX' }
    expect(checkedTitle('réserver le train du 2.', t)).toBe('Réserver le train du 2')
    expect(checkedTitle('Réserver le train du 5', t)).toBeNull()
    expect(checkedTitle('Le train du 2', t)).toBeNull()
    expect(checkedTitle(`Réserver ${'le train '.repeat(9)}`, t)).toBeNull()
  })
  it('réécrit une fois, garde l’original, respecte Annuler et tes propres titres', async () => {
    const id = await A.createTask({ title: 'Application ONX Ticket, gare, ou bureau de la vieille ville', details: 'Pour le train' })
    await A.createTask({ title: 'Appeler maman' })
    answer = () => ({ titles: [{ n: 1, title: 'Réserver le train' }] })
    const r = (await clearTitles({ now: NOW }))!
    expect(r.message).toContain('Réserver le train')
    expect(calls[0]).not.toContain('Appeler maman')
    expect(await db.tasks.get(id)).toMatchObject({ title: 'Réserver le train', details: 'Pour le train\nTitre d’origine : Application ONX Ticket, gare, ou bureau de la vieille ville' })
    await r.undo!()
    expect((await db.tasks.get(id))!.title).toMatch(/^Application ONX/)
    expect(await clearTitles({ now: NOW })).toBeNull()
    await A.updateTask(id, { title: 'Un titre à moi, assez long, qui ne commence pas par un verbe du tout' })
    expect(await clearTitles({ now: NOW })).toBeNull()
    expect(calls).toHaveLength(1)
  })
  it('un titre refusé est retenté, trois fois au plus', async () => {
    await A.createTask({ title: 'Réception de l\'hôtel ou agence, avec prise en charge' })
    answer = () => ({ titles: [{ n: 1, title: 'Réserver le bus de 14h' }] })
    for (let i = 0; i < 5; i++) expect(await clearTitles({ now: NOW })).toBeNull()
    expect(calls).toHaveLength(3)
  })
  it('la version suivante du PDF garde le titre clair, et met la tâche à jour ; une phrase changée est relue', async () => {
    await importTrip(parseTrip(maroc(1))!, NOW)
    const day = (await db.tasks.filter((t) => /randonnée du 29/.test(t.title)).first())!
    expect(day.title).toContain('Beni Mellal')
    answer = (b) => ({ tasks: [{ n: Number(b.match(/(\d+)\. titre : Réserver le dîner du 31 et la randonnée/)![1]), into: [{ title: 'Réserver le dîner du 31 et la randonnée du 29' }] }] })
    await clearTitles({ now: NOW })
    expect((await db.tasks.get(day.id))!).toMatchObject({ title: 'Réserver le dîner du 31 et la randonnée du 29', details: day.details })
    const count = await db.tasks.count()
    await importTrip(parseTrip(maroc(2))!, NOW)
    expect(await db.tasks.count()).toBe(count)
    expect((await db.tasks.get(day.id))!).toMatchObject({ title: 'Réserver le dîner du 31 et la randonnée du 29', status: 'active' })
    expect(Object.values(Object.values(await getTrips())[0].clear!)).toHaveLength(1)
    // Le lieu a quitté le titre, pas la mémoire du carnet
    const r = await setPlace({ kind: 'tripPlace', places: ['Beni Mellal'] }, NOW)
    expect(r.ok).toBe(true)
    expect((await db.tasks.get(day.id))!.deletedAt).toBeTruthy()
  })
  it('l’IA en panne : rien ne change', async () => {
    const id = await A.createTask({ title: 'En ligne ou par une agence. Demander le report' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('panne', { status: 500 })))
    expect(await clearTitles({ now: NOW })).toBeNull()
    expect((await db.tasks.get(id))!.title).toMatch(/^En ligne/)
  })
})

describe('V0.81 : un lien gardé reste sur son élément', () => {
  const add = (kind: string, more = {}): Command => ({ kind: 'listAdd', listId: 'l', items: ['Colorier les Alpes'], rich: [{ kind, ...more }] }) as Command
  const note = (more = {}): Command => ({ kind: 'note', title: 'Deux livres de coloriage', body: 'En bref : deux livres.\n\nSource : @a · https://x.fr/a', tags: [], ...more }) as Command

  it('la note qui répète l’élément entre dedans ; recette, astuces et note demandée restent', () => {
    const [only, ...none] = foldNotes([add('item'), note()]) as Rich[]
    expect(none).toHaveLength(0)
    expect(only.rich![0].notes).toBe('En bref : deux livres.')
    expect(foldNotes([{ kind: 'project', name: 'Coloriage' }, add('book'), note({ newProject: true })])).toHaveLength(1)
    expect(foldNotes([add('place'), note({ projectId: 'p' })])).toHaveLength(2)
    expect(foldNotes([add('recipe'), note()])).toHaveLength(2)
    expect(foldNotes([add('place'), note({ title: 'Népal : astuces et avis' })])).toHaveLength(2)
    expect(foldNotes([add('book'), note()], 'fais-en une note')).toHaveLength(2)
    expect(foldNotes([note()])).toHaveLength(1)
  })
  it('l’adresse est trouvée même après une phrase, et va sur chaque élément', () => {
    expect(pageUrl(`Regarde\n${PAGE}`)).toBe(REEL)
    const [c] = withSource([{ kind: 'listAdd', listId: 'l', items: ['A', 'B'], rich: [{ url: 'https://b.fr' }] }], { url: REEL }) as Rich[]
    expect(c.rich!.map((r) => r.url)).toEqual(['https://b.fr', REEL])
  })
  it('« c’est un cadeau » répondu sur la fiche : le lien ne se perd plus, et rien ne part en note', async () => {
    const list = await A.createList('Cadeaux Zoé')
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${PAGE}`, source: 'reminders' })
    answer = () => ({ confidence: 0.4, say: 'Deux livres.', actions: [{ type: 'note', title: 'Deux livres de coloriage', body: 'Deux livres.' }] })
    await runPendingJarvisInbox(id)
    expect((await db.inbox.get(id))!.status).toBe('new')
    answer = (b) => ({ confidence: 0.9, say: 'Rangé.', actions: [{ type: 'listAdd', list: refOf(b, 'Cadeaux Zoé'), items: [{ text: 'Colorier les Alpes et la mer', kind: 'item' }] }, { type: 'note', title: 'Deux livres de coloriage', body: 'Papier cartonné.\nSource : @atelier.test' }] })
    await replyToInbox(id, 'c’est un cadeau pour Zoé')
    expect((await db.inbox.get(id))!.aiPlan!.commands).toHaveLength(1)
    await replyToInbox(id, 'ok')
    expect((await db.listItems.where('listId').equals(list).toArray())[0]).toMatchObject({ url: REEL, notes: 'Papier cartonné.' })
  })
  it('réparation : l’élément et sa note, nés ensemble, se rejoignent ; Annuler remet tout', async () => {
    const list = await A.createList('Cadeaux')
    const item = await A.addListItem(list, 'Colorier les Alpes et la mer', { summary: 'Deux livres' })
    const n = await A.saveNote({ title: 'Deux livres de coloriage', body: `En bref : deux livres.\n\nSource : @atelier.test · ${REEL}` })
    vi.setSystemTime(new Date(NOW.getTime() + 60_000))
    const other = await A.addListItem(list, 'Écharpe')
    const broken = await A.addListItem(list, 'Puzzle', { url: `${REEL}]` })
    const r = await repairLostLinks()
    expect(r).toMatchObject({ count: 2 })
    expect((await db.listItems.get(broken))!.url).toBe(REEL)
    expect(await db.listItems.get(item)).toMatchObject({ url: REEL, notes: 'En bref : deux livres.', summary: 'Deux livres' })
    expect((await db.notes.get(n.id))!.deletedAt).toBeTruthy()
    expect((await db.listItems.get(other))!.url).toBeUndefined()
    await r.undo()
    expect((await db.notes.get(n.id))!.deletedAt).toBeUndefined()
    expect((await db.listItems.get(item))!.url).toBeUndefined()
  })
  it('tes détails ne partent pas dans une liste partagée', async () => {
    const list = await A.createList('Cadeaux')
    await A.addListItem(list, 'Livre', { notes: 'secret' })
    expect(JSON.stringify(buildSnapshot((await db.lists.get(list))!, await db.listItems.toArray()))).not.toContain('secret')
  })
})

describe('V0.81 : le projet dit en tête d’une note', () => {
  const ctx = { lists: [], listItems: [], resolutions: [], tasks: [], projects: [{ id: 'P', name: 'Potager du balcon' }, { id: 'Y', name: 'Week-end à Lyon' }] } as unknown as Ctx
  it.each([
    ['note pour le potager : arroser les tomates le matin', 'P', 'Arroser les tomates le matin'],
    ['note pour Lyon que le musée des Confluences ferme le lundi', 'Y', 'Le musée des Confluences ferme le lundi'],
    ['note pour maman : acheter du thé', undefined, 'Pour maman : acheter du thé'],
  ])('%s', (said, projectId, body) => { expect(parseCommand(said, ctx, NOW)).toMatchObject({ kind: 'note', projectId, body }) })
})
