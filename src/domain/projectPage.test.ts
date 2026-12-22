import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Note, Project, Task } from '../db/types'
import { db } from '../db/schema'
import * as A from './actions'
import { filledRubrics } from './notes/notebook'
import { addToProject, guessDest } from './projectAdd'
import { autoLook, blocksOf, dayRows, dueLine, emptyAdds, headline, heat, lookOf, missing, nowLine, rhythm, stepsOf, type PageData } from './projectPage'

const NOW = new Date(2026, 11, 22, 13, 3)
const iso = (d: number, h = 9, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const project = (over: Partial<Project> = {}): Project => ({ id: 'p', name: 'Maison', status: 'active', description: '', order: 0, createdAt: iso(1), updatedAt: iso(1), ...over })
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, kind: 'task', title: id, status: 'active', importance: 1, urgency: 1, importanceSource: 'user', urgencySource: 'user', snoozeCount: 0, tags: [], projectId: 'p', createdAt: iso(1), updatedAt: iso(1), ...over })
const note = (id: string, over: Partial<Note> = {}): Note => ({ id, title: id, body: '', tags: [], attachmentIds: [], keywords: [], projectId: 'p', createdAt: iso(1), updatedAt: iso(20), ...over })
const page = (over: Partial<PageData> = {}): PageData => ({ project: project(), tasks: [], allTasks: over.tasks ?? [], notes: [], lists: [], items: [], events: [], sessions: [], docs: [], images: [], ...over })
const trip = { key: 't', title: 'Lisbonne', projectId: 'p', start: '2026-12-20', end: '2026-12-24', notes: {}, tasks: {}, importedAt: iso(1), days: [
  { date: '2026-12-20', label: 'dim. 20', title: 'Arrivée', place: 'Lisbonne' }, { date: '2026-12-21', label: 'lun. 21', title: 'Alfama', place: 'Lisbonne' },
  { date: '2026-12-22', label: 'mar. 22', title: 'Train pour Porto', place: 'Porto', sleep: 'Porto (nuit 1 sur 2)' }, { date: '2026-12-23', label: 'mer. 23', title: 'Caves', place: 'Porto' },
] }

describe('V0.53 : la présentation suit le contenu', () => {
  it('voyage en cours → la journée ; même projet avant le départ → les préparatifs', () => {
    expect(autoLook(page({ trip }), NOW).look).toBe('day')
    expect(autoLook(page({ trip }), new Date(2026, 11, 10)).look).toBe('ready')
  })
  it('rendez-vous du projet aujourd’hui, projet daté → la journée', () => {
    const d = page({ project: project({ startDate: iso(1), targetDate: iso(30) }), events: [{ id: 'e', title: 'Visite Maison', start: iso(22, 16), end: iso(22, 17) }] })
    expect(autoLook(d, NOW).look).toBe('day')
  })
  it('fin proche → préparatifs, tâches → chantier, fil → fil continu, vide ou idée → idée', () => {
    expect(autoLook(page({ project: project({ targetDate: iso(29) }), tasks: [task('a')] }), NOW).look).toBe('ready')
    expect(autoLook(page({ tasks: [task('a')] }), NOW).look).toBe('build')
    expect(autoLook(page({ tasks: [task('f', { kind: 'thread' })] }), NOW).look).toBe('thread')
    expect(autoLook(page(), NOW).look).toBe('idea')
    expect(autoLook(page({ project: project({ status: 'idea' }), tasks: [task('a')] }), NOW).look).toBe('idea')
  })
  it('ton choix passe devant l’automatique', () => {
    expect(lookOf(page({ project: project({ look: 'thread' }), tasks: [task('a')] }), NOW)).toBe('thread')
  })
})

describe('V0.53 : la journée', () => {
  const events = [{ id: 'm', title: 'Musée', start: iso(22, 9), end: iso(22, 11) }, { id: 'c', title: 'Cours', start: iso(22, 16), end: iso(22, 18) }]
  it('place maintenant entre le passé et la suite, et une tâche qui tient dans le créneau libre', () => {
    const tasks = [task('Longue', { importance: 3, durationMin: 300 }), task('Courte', { durationMin: 20 })]
    const rows = dayRows(page({ tasks, events }), NOW)
    expect(rows.map((r) => (r.kind === 'item' ? r.title : r.kind))).toEqual(['Musée', 'now', 'free', 'Cours', 'free'])
    const free = rows[2]
    expect(free.kind === 'free' && [free.start.getHours(), free.start.getMinutes(), free.end.getHours(), free.task?.title]).toEqual([13, 15, 16, 'Courte'])
  })
  it('une tâche en attente de quelqu’un n’est jamais proposée', () => {
    const rows = dayRows(page({ tasks: [task('Devis', { waitingOn: { who: 'Paul', since: iso(20), kind: 'reply' } })] }), NOW)
    expect(rows.every((r) => r.kind !== 'free' || !r.task)).toBe(true)
  })
  it('sans étape, le trajet vient des lieux du voyage', () => {
    expect(stepsOf(page({ trip }), NOW).map((s) => [s.name, s.state])).toEqual([['Lisbonne', 'done'], ['Porto', 'now']])
    expect(headline(page({ trip }), 'day', NOW)).toBe('Jour 3 sur 5, Porto')
  })
})

describe('V0.53 : blocs et phrases', () => {
  it('un bloc vide n’apparaît pas ; épinglé passe devant, masqué disparaît', () => {
    const base = { tasks: [task('a'), task('b')], notes: [note('n')], docs: [{ id: 'x', title: 'Devis' }] }
    expect(blocksOf(page(base), 'build', NOW)).toEqual(['todo', 'notes', 'docs'])
    expect(blocksOf(page({ ...base, project: project({ pinnedBlocks: ['docs'], hiddenBlocks: ['notes'] }) }), 'build', NOW)).toEqual(['docs', 'todo'])
    expect(emptyAdds(page(base))).toEqual(['stage', 'list', 'date'])
  })
  it('étapes sans dates : la première inachevée est en cours', () => {
    const d = page({ project: project({ stages: [{ id: '1', name: 'Socle' }, { id: '2', name: 'Murs' }, { id: '3', name: 'Toit' }] }), tasks: [task('a', { stageId: '1', status: 'done' }), task('b', { stageId: '2' })] })
    expect(stepsOf(d, NOW).map((s) => s.state)).toEqual(['done', 'now', 'next'])
    expect(nowLine(d, 'build', NOW).title).toBe('À suivre : b')
  })
  it('les dates limites d’abord, et une date passée reste neutre', () => {
    const late = task('Tard', { dueAt: iso(19) })
    const d = page({ tasks: [task('Sans date', { importance: 3 }), task('Vendredi', { hardDeadline: iso(25) }), late] })
    expect(missing(d).map((t) => t.title)).toEqual(['Tard', 'Vendredi', 'Sans date'])
    expect(dueLine(late, NOW)).toBe('prévu le 19 déc.')
    expect(dueLine(d.tasks[1], NOW)).toBe('au plus tard vendredi')
  })
  it('rythme par semaine, et le voyage du jour en tête de l’accueil', () => {
    expect(rhythm(page({ sessions: [{ id: '1', taskId: 'f', at: iso(21) }, { id: '2', taskId: 'f', at: iso(22) }, { id: '3', taskId: 'f', at: iso(15) }] }), NOW)).toEqual([0, 0, 0, 0, 1, 2])
    expect(heat(page({ trip }), 'day', NOW)).toBeGreaterThan(heat(page({ tasks: [task('a')] }), 'build', NOW))
  })
  it('rubriques remplies d’un carnet', () => {
    expect(filledRubrics('> intro\n\n## 🍜 Où manger\n\n### A\ntexte\n\n### B\n\n## 📍 À voir et à faire\n')).toEqual([{ key: 'eat', title: '🍜 Où manger', label: 'Où manger', count: 2 }])
  })
})

describe('V0.53 : ajouter au projet', () => {
  beforeEach(async () => { A.useDb(db); await db.delete(); await db.open() })
  const lists = [{ id: 'l', name: 'Bagages' }]
  it('devine la destination', () => {
    expect(guessDest('Appeler le plombier', lists)).toEqual({ to: 'task' })
    expect(guessDest('https://exemple.fr/hotel', lists)).toEqual({ to: 'note' })
    expect(guessDest('bagages : maillot', lists)).toEqual({ to: 'list', listId: 'l' })
  })
  it('range dans le projet, lit la date, et s’annule', async () => {
    const id = await A.createProject({ name: 'Maison' })
    const r = await addToProject(id, 'Appeler le plombier demain', { to: 'task' })
    const t = (await db.tasks.get(r.id))!
    expect([t.title, t.projectId, !!t.dueAt]).toEqual(['Appeler le plombier', id, true])
    await r.undo()
    expect((await db.tasks.get(r.id))?.deletedAt).toBeTruthy()
    const n = await addToProject(id, 'Idée de cuisine ouverte', { to: 'note' })
    expect((await db.notes.get(n.id))?.projectId).toBe(id)
    const lid = await A.createList('Bagages', id)
    const li = await addToProject(id, 'Bagages : maillot', { to: 'list', listId: lid })
    expect((await db.listItems.get(li.id))?.text).toBe('maillot')
  })
})
