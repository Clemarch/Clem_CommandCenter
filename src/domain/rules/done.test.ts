import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import type { Task } from '../../db/types'
import * as A from '../actions'
import { exportForReminders, importFromReminders } from '../../bridge/bridgeService'
import { doneByDay, filterDone, recentDone } from './done'

const NOW = new Date(2027, 0, 8, 12)
const at = (d: number, h: number) => new Date(2027, 0, d, h).toISOString()
const task = (id: string, x: Partial<Task> = {}): Task => ({ id, title: id, kind: 'task', status: 'done', importance: 1, importanceSource: 'user', urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...x })

describe('tâches faites', () => {
  const list = [task('Vieille', { completedAt: at(6, 11) }), task('Hier', { completedAt: at(7, 9), projectId: 'p' }), task('Élaguer', { completedAt: at(8, 10), tags: ['jardin'] }), task('Avant-hier', { completedAt: at(6, 13) }), task('Jetée', { completedAt: at(8, 9), deletedAt: at(8, 10) })]
  it('48 heures pile, la plus récente d’abord, sans la corbeille', () => {
    expect(recentDone(list, NOW).map((t) => t.id)).toEqual(['Élaguer', 'Hier', 'Avant-hier'])
  })
  it('un jour par groupe', () => {
    expect(doneByDay([...list.slice(0, 4), task('An dernier', { completedAt: new Date(2026, 11, 28, 9).toISOString() })], NOW).map((d) => [d.label, d.tasks.length])).toEqual([['Aujourd’hui', 1], ['Hier', 1], ['Mercredi 6 janvier', 2], ['Lundi 28 décembre 2026', 1]])
  })
  it('cherche sans accents, dans le titre et les tags, et par projet', () => {
    expect(filterDone(list, 'elaguer jardin').map((t) => t.id)).toEqual(['Élaguer'])
    expect(filterDone(list, '', 'p').map((t) => t.id)).toEqual(['Hier'])
    expect(filterDone(list, '', 'none')).toHaveLength(4)
  })
})

describe('remettre à faire', () => {
  let db: CockpitDB
  beforeEach(() => { db = new CockpitDB(`done-${Math.random()}`); A.useDb(db) })
  const tick = (ccid: string) => importFromReminders(`COCKPIT/1 TO_COCKPIT\nCockpit|1|ccid:${ccid}|x`)

  it('la tâche retrouve sa date ; la prochaine occurrence s’efface ; Annuler remet tout', async () => {
    const id = await A.createTask({ title: 'Arroser', dueAt: at(7, 9), recurrence: { mode: 'fixed', every: 1, unit: 'week' } })
    const { nextId } = await A.completeTask(id, NOW)
    const undo = await A.reopenTask(id)
    expect(await db.tasks.get(id)).toMatchObject({ status: 'active', dueAt: at(7, 9), recurrence: { every: 1 } })
    expect((await db.tasks.get(id))!.completedAt).toBeUndefined()
    expect((await db.tasks.get(nextId!))!.deletedAt).toBeTruthy()
    await undo()
    expect((await db.tasks.get(id))!.status).toBe('done')
    expect((await db.tasks.get(nextId!))!.deletedAt).toBeUndefined()
  })
  it('série déjà continuée : la tâche revient une fois, sans se répéter', async () => {
    const id = await A.createTask({ title: 'Arroser', dueAt: at(1, 9), recurrence: { mode: 'fixed', every: 1, unit: 'day' } })
    const { nextId } = await A.completeTask(id, new Date(2027, 0, 1, 10))
    const { nextId: third } = await A.completeTask(nextId!, new Date(2027, 0, 2, 10))
    await A.reopenTask(id)
    expect((await db.tasks.get(id))!.recurrence).toBeUndefined()
    expect(await db.tasks.get(third!)).toMatchObject({ status: 'active', recurrence: { every: 1 } })
  })
  it('l’ancien rappel coché ne la referme pas, le nouveau si', async () => {
    const id = await A.createTask({ title: 'Appeler', importance: 3, urgency: 2 })
    await exportForReminders()
    await A.completeTask(id)
    await A.reopenTask(id)
    const { text } = await exportForReminders()
    expect(text).toMatch(new RegExp(`ccid:${id}\\.r1\\|.*\\|0\\|Appeler`))
    expect(text).toMatch(new RegExp(`ccid:${id}\\|.*\\|1\\|Appeler`))
    await tick(id)
    expect((await db.tasks.get(id))!.status).toBe('active')
    await tick(`${id}.r1`)
    expect((await db.tasks.get(id))!.status).toBe('done')
  })
  it('un fil terminé a sa date, et repart sur un nouveau tour', async () => {
    const id = await A.createTask({ title: 'Guitare', kind: 'thread' })
    await A.setTaskStatus(id, 'done')
    expect((await db.tasks.get(id))!.completedAt).toBeTruthy()
    await A.reopenTask(id)
    await tick(`${id}.s0`)
    expect(await db.tasks.get(id)).toMatchObject({ status: 'active', threadRun: 1 })
    expect(await db.threadSessions.count()).toBe(0)
  })
  it('une tâche supprimée puis cochée dans Rappels ne recrée pas d’occurrence', async () => {
    const id = await A.createTask({ title: 'Arroser', recurrence: { mode: 'fixed', every: 1, unit: 'day' } })
    await A.deleteTask(id)
    await tick(id)
    expect(await db.tasks.count()).toBe(1)
  })
})
