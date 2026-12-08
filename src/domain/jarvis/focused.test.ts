import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectIntents, guessTarget, parseFocused, soundsLikeCommand, type Target } from './focused'
import { sanitizePlan } from './ai'
import type { Ctx } from './parse'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { getJarvisQueue, getLessons, runJarvis } from './run'
import { canUndoLater, getJournal, mergeUndo, undoJournal } from './journal'
import { durationOf } from './focused'

const now = new Date('2026-12-07T10:00:00') // lundi
const ctx: Ctx = {
  lists: [{ id: 'L1', name: 'Courses', slug: 'courses' }],
  listItems: [],
  resolutions: [],
  projects: [{ id: 'P1', name: 'Roadtrip Asie' }],
  tasks: [
    { id: 'T1', title: 'Réserver le longtail à Koh Lanta', kind: 'task' },
    { id: 'T2', title: 'Appeler le plombier', kind: 'task' },
  ],
  notes: [{ id: 'N1', title: 'Code du portail' }],
}
const longtail: Target = { type: 'task', id: 'T1', label: 'Réserver le longtail à Koh Lanta' }
const f = (text: string, targets: Target[] = [longtail]) => parseFocused(text, targets, ctx, now)

describe('Jarvis comprend ce qu’on demande sur une tâche citée', () => {
  it('le cas du longtail : « …, tu peux supprimer » supprime, ne crée rien', () => {
    expect(f('On ne sait pas encore ce qu\'on fera là-bas, tu peux supprimer.')).toEqual({ kind: 'delete', target: { type: 'task', id: 'T1' } })
    expect(f('pas nécessaire, supprime')).toMatchObject({ kind: 'delete' })
    expect(f('plus besoin')).toMatchObject({ kind: 'delete' })
    expect(f('laisse tomber')).toMatchObject({ kind: 'delete' })
    expect(f('on oublie')).toMatchObject({ kind: 'delete' })
  })
  it('« pas nécessaire pour l’instant » sans verbe de suppression : plus tard, sans culpabilité', () => {
    expect(f('pas nécessaire pour l’instant')).toEqual({ kind: 'snooze', taskId: 'T1', to: 'later' })
    expect(f('pas maintenant')).toEqual({ kind: 'snooze', taskId: 'T1', to: 'later' })
  })
  it('« ne la supprime pas » ne supprime pas', () => {
    expect(f('ne la supprime pas, mets-la en urgent')).toEqual({ kind: 'edit', taskId: 'T1', patch: { urgency: 2 } })
  })
  it('fait, reporté, niveaux, renommé, détails, projet, note, focus', () => {
    expect(f('c’est bon j’ai réservé')).toEqual({ kind: 'complete', taskId: 'T1' })
    expect(f('fait')).toEqual({ kind: 'complete', taskId: 'T1' })
    expect(f('décale à lundi prochain')).toMatchObject({ kind: 'snooze', taskId: 'T1' })
    expect(f('demain 18h')).toMatchObject({ kind: 'snooze', taskId: 'T1', to: new Date('2026-12-08T18:00:00').toISOString() })
    expect(f('décale à demain et mets-la en urgent')).toEqual({ kind: 'batch', commands: [{ kind: 'edit', taskId: 'T1', patch: { urgency: 2 } }, { kind: 'snooze', taskId: 'T1', to: new Date('2026-12-08T09:00:00').toISOString() }] })
    expect(f('c’est critique')).toEqual({ kind: 'edit', taskId: 'T1', patch: { importance: 3 } })
    expect(f('priorité absolue')).toEqual({ kind: 'edit', taskId: 'T1', patch: { importance: 3, urgency: 3 } })
    expect(f('pas pressé')).toEqual({ kind: 'edit', taskId: 'T1', patch: { urgency: 0 } })
    expect(f('renomme en Réserver le bateau')).toEqual({ kind: 'edit', taskId: 'T1', patch: { title: 'Réserver le bateau' } })
    expect(f('ajoute aux détails : départ 9h du port')).toEqual({ kind: 'edit', taskId: 'T1', patch: { addDetails: 'départ 9h du port' } })
    expect(f('mets-la dans le projet Roadtrip')).toEqual({ kind: 'edit', taskId: 'T1', patch: { projectId: 'P1' } })
    expect(f('avant vendredi')).toMatchObject({ kind: 'edit', taskId: 'T1', patch: { hardDeadline: expect.any(String) } })
    expect(f('passe-la en note')).toEqual({ kind: 'toNote', taskId: 'T1' })
    expect(f('focus 25 min')).toEqual({ kind: 'focusStart', taskId: 'T1', minutes: 25 })
    expect(f('enlève la relance')).toEqual({ kind: 'edit', taskId: 'T1', patch: { followUpMin: null } })
  })
  it('plusieurs tâches citées : la même action sur chacune', () => {
    const plombier: Target = { type: 'task', id: 'T2', label: 'Appeler le plombier' }
    expect(f('supprime les deux', [longtail, plombier])).toEqual({ kind: 'batch', commands: [{ kind: 'delete', target: { type: 'task', id: 'T1' } }, { kind: 'delete', target: { type: 'task', id: 'T2' } }] })
  })
  it('une note citée', () => {
    expect(f('supprime', [{ type: 'note', id: 'N1', label: 'Code du portail' }])).toEqual({ kind: 'delete', target: { type: 'note', id: 'N1' } })
    expect(f('mets-la en forme', [{ type: 'note', id: 'N1', label: 'Code du portail' }])).toEqual({ kind: 'formatNotes', noteIds: ['N1'] })
  })
  it('rien de clair : null (et jamais une tâche)', () => {
    expect(f('hmm je sais pas trop')).toBeNull()
    expect(detectIntents('qu’est-ce que tu en penses', ctx, now)).toEqual([])
  })
})

describe('Consignes sans @', () => {
  it('reconnaît une consigne, pas une tâche à l’infinitif', () => {
    expect(soundsLikeCommand('On ne sait pas encore ce qu’on fera là-bas, tu peux supprimer')).toBe(true)
    expect(soundsLikeCommand('supprime-la')).toBe(true)
    expect(soundsLikeCommand('pas nécessaire')).toBe(true)
    expect(soundsLikeCommand('supprimer')).toBe(true)
    expect(soundsLikeCommand('Supprimer mon compte Facebook')).toBe(false)
    expect(soundsLikeCommand('Acheter du pain')).toBe(false)
  })
  it('retrouve la tâche par ses mots', () => {
    expect(guessTarget('le longtail tu peux le supprimer', ctx)?.id).toBe('T1')
    expect(guessTarget('tu peux supprimer', ctx)).toBeUndefined()
  })
})

describe('Garde-fou IA', () => {
  it('écarte une tâche qui reprend la consigne', () => {
    const plan = { commands: [{ kind: 'task' as const, title: 'On ne sait pas encore ce qu’on fera là-bas, tu peux supprimer', tags: [] }], confidence: 0.9, summary: '', dropped: 0 }
    const out = sanitizePlan(plan, 'On ne sait pas encore ce qu’on fera là-bas, tu peux supprimer', { ...ctx, focus: [longtail] })
    expect(out.commands).toEqual([])
    expect(out.confidence).toBe(0)
  })
  it('garde une vraie nouvelle tâche', () => {
    const plan = { commands: [{ kind: 'task' as const, title: 'Acheter du pain', tags: [] }], confidence: 0.9, summary: '', dropped: 0 }
    expect(sanitizePlan(plan, 'faut acheter du pain', ctx).commands).toHaveLength(1)
  })
})

describe('Jarvis bout à bout (base locale, sans IA)', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`focused-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
  })
  afterEach(() => vi.useRealTimers())

  it('@tâche + « tu peux supprimer » : la tâche est supprimée, aucune tâche créée', async () => {
    const id = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const before = await db.tasks.count()
    const r = await runJarvis('On ne sait pas encore ce qu\'on fera là-bas, tu peux supprimer.', { fallback: 'task', focus: [{ type: 'task', id, label: 'Réserver le longtail' }] })
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/^Supprimée : Réserver le longtail/)
    expect(await db.tasks.count()).toBe(before)
    expect((await db.tasks.get(id))!.deletedAt).toBeTruthy()
  })
  it('@tâche + phrase floue sans IA : rien n’est créé, la phrase reste dans la barre', async () => {
    const id = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const r = await runJarvis('hmm on verra bien ce que ça donne là-bas peut-être', { fallback: 'task', focus: [{ type: 'task', id, label: 'Réserver le longtail' }] })
    expect(await db.tasks.count()).toBe(1)
    expect(r.keepText || r.ok).toBe(true)
  })
  it('sans @ : « le longtail, tu peux le supprimer » retrouve la tâche', async () => {
    await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const r = await runJarvis('le longtail tu peux le supprimer', { fallback: 'task' })
    expect(r.command?.kind).toBe('delete')
  })
  it('sans @ ni tâche reconnaissable : la consigne ne devient pas une tâche', async () => {
    expect((await runJarvis('tu peux supprimer', { fallback: 'task' })).keepText).toBe(true)
    const r = await runJarvis('tu peux supprimer, c’est plus nécessaire', { fallback: 'task' })
    expect(r.ok).toBe(false)
    expect(r.keepText).toBe(true)
    expect(await db.tasks.count()).toBe(0)
  })
  it('apprend d’un Annuler suivi d’une autre demande', async () => {
    const r1 = await runJarvis('rappelle-moi d’appeler maman demain', { fallback: 'task' })
    await r1.undo!()
    await runJarvis('ajoute du lait aux courses', { fallback: 'task' })
    const lessons = await getLessons()
    expect(lessons[0]).toMatchObject({ said: expect.stringMatching(/appeler maman/), right: expect.stringMatching(/Courses/) })
  })
  it('page ouverte (citée d’office) : une action claire s’applique, une autre phrase reste une nouvelle tâche', async () => {
    const id = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const page = [{ type: 'task' as const, id, label: 'Réserver le longtail', auto: true }]
    const r1 = await runJarvis('appeler le garage demain 9h', { fallback: 'task', focus: page })
    expect(r1.command?.kind).toBe('task')
    expect((await db.tasks.get(id))!.dueAt).toBeUndefined()
    const r2 = await runJarvis('reporte à lundi', { fallback: 'task', focus: page })
    expect(r2.command).toMatchObject({ kind: 'snooze', taskId: id })
  })
  it('nettoie la tâche née de « tu peux supprimer » et la tâche du longtail, avec Annuler', async () => {
    const bogus = await A.createTask({ title: 'On ne sait pas encore ce qu\'on fera la bas, tu peux supprimer. Réserver', tags: [] })
    const lt = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const keep = await A.createTask({ title: 'Supprimer mon compte Facebook', tags: [] })
    const r = await A.cleanupJarvisMistakes()
    expect(r.titles).toHaveLength(2)
    expect((await db.tasks.get(bogus))!.deletedAt).toBeTruthy()
    expect((await db.tasks.get(lt))!.deletedAt).toBeTruthy()
    expect((await db.tasks.get(keep))!.deletedAt).toBeFalsy()
    await r.undo()
    expect((await db.tasks.get(lt))!.deletedAt).toBeFalsy()
  })
  it('historique : chaque échange est gardé, et une action se défait plus tard depuis l’historique', async () => {
    const id = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    await runJarvis('rappelle-moi d’appeler maman demain', { fallback: 'task' })
    await runJarvis('tu peux supprimer', { fallback: 'task', focus: [{ type: 'task', id, label: 'Réserver le longtail' }] })
    const j = await getJournal()
    expect(j.map((e) => e.said)).toEqual(['rappelle-moi d’appeler maman demain', 'tu peux supprimer'])
    expect(canUndoLater(j[0])).toBe(true)
    // On défait la suppression (la plus récente), puis la création (plus ancienne)
    expect((await undoJournal(j[1].id)).ok).toBe(true)
    expect((await db.tasks.get(id))!.deletedAt).toBeFalsy()
    await undoJournal(j[0].id)
    expect((await db.tasks.toArray()).map((t) => t.title)).toEqual(['Réserver le longtail'])
    expect((await getJournal())[0].undoneAt).toBeTruthy()
  })
  it('annulation fine : ta retouche faite depuis est gardée', async () => {
    const id = await A.createTask({ title: 'Réserver le longtail', tags: [] })
    const focus = [{ type: 'task' as const, id, label: 'Réserver le longtail' }]
    await runJarvis('reporte à lundi', { fallback: 'task', focus })
    const due = (await db.tasks.get(id))!.dueAt
    expect(due).toBeTruthy()
    await A.updateTask(id, { title: 'Réserver le longtail à Biarritz' })
    const j = await getJournal()
    const r = await undoJournal(j[j.length - 1].id)
    expect(r.ok).toBe(true)
    const t = (await db.tasks.get(id))!
    expect(t.title).toBe('Réserver le longtail à Biarritz')
    expect(t.dueAt).toBeUndefined()
  })
  it('annulation fine : un champ changé par Jarvis puis par toi n’est pas écrasé', () => {
    const r = mergeUndo({ dueAt: 'a', title: 'x' }, { dueAt: 'b', title: 'x' }, { dueAt: 'c', title: 'x' })
    expect(r.value.dueAt).toBe('c')
    expect(r.kept).toEqual(['dueAt'])
  })
  it('durée : « ça prend 1h30 » sur la tâche citée', async () => {
    expect(durationOf('ca prend 1h30')).toBe(90)
    expect(durationOf('duree 45 min')).toBe(45)
    expect(durationOf('prevois une heure')).toBe(60)
    expect(durationOf('ca prend une demi-heure')).toBe(30)
    expect(durationOf('appeler le garage a 14h')).toBeUndefined()
    const id = await A.createTask({ title: 'Préparer la présentation', tags: [] })
    const r = await runJarvis('ça prend 1h30', { fallback: 'task', focus: [{ type: 'task', id, label: 'Préparer la présentation' }] })
    expect(r.ok).toBe(true)
    expect((await db.tasks.get(id))!.durationMin).toBe(90)
  })
  it('hors ligne : une consigne pour l’IA attend le réseau au lieu de devenir une tâche', async () => {
    await A.setMeta('syncUrl', 'https://exemple.invalid')
    await A.setMeta('syncToken', 'x')
    vi.stubGlobal('navigator', { onLine: false })
    try {
      const r = await runJarvis('tu peux virer les trucs de vacances', { fallback: 'task' })
      expect(r.queued).toBe(true)
      expect(await getJarvisQueue()).toHaveLength(1)
      expect(await db.tasks.count()).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })
})
