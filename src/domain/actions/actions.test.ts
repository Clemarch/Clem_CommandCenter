import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from './index'
import { exportForReminders, importFromReminders } from '../../bridge/bridgeService'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`test-${Math.random()}`)
  A.useDb(db)
  await seed(db)
})

describe('actions', () => {
  it('seed idempotent : 2 listes, 5 résolutions', async () => {
    await seed(db)
    expect(await db.lists.count()).toBe(2)
    expect(await db.resolutions.count()).toBe(5)
  })
  it('migration : fusionne les anciennes listes Cadeaux et Inoushka sans perdre d’éléments', async () => {
    const old = new CockpitDB(`old-${Math.random()}`)
    A.useDb(old)
    const now = new Date().toISOString()
    const base = { order: 0, builtIn: true, mirrorToReminders: true, createdAt: now, updatedAt: now }
    await old.lists.bulkAdd([
      { id: 'c', name: 'Cadeaux', slug: 'cadeaux', ...base },
      { id: 'i', name: 'Inoushka', slug: 'inoushka', ...base },
    ])
    await A.addListItem('c', 'Livre')
    await A.addListItem('i', 'Écharpe')
    await seed(old)
    await seed(old)
    const live = (await old.lists.toArray()).filter((l) => !l.deletedAt)
    expect(live.map((l) => l.name).sort()).toEqual(['Cadeaux Inoushka', 'Courses'])
    const items = await old.listItems.where('listId').equals('c').toArray()
    expect(items.map((x) => x.text).sort()).toEqual(['Livre', 'Écharpe'])
  })
  it('capture → suggestion → tri vers Courses, puis annulation', async () => {
    const id = await A.captureInbox({ kind: 'text', text: 'Acheter du lait' })
    const item = await db.inbox.get(id)
    expect(item?.suggestion?.label).toBe('→ Courses')
    const r = await A.triageInbox(id, 'list', item!.suggestion!.refId)
    expect((await db.listItems.get(r.id))?.text).toBe('Acheter du lait')
    expect((await db.inbox.get(id))?.status).toBe('triaged')
    await r.undo()
    expect(await db.listItems.get(r.id)).toBeUndefined()
    expect((await db.inbox.get(id))?.status).toBe('new')
  })
  it('valider une tâche récurrente crée la suivante ; annuler la retire', async () => {
    const id = await A.createTask({ title: 'Arroser', recurrence: { mode: 'afterCompletion', every: 3, unit: 'day' } })
    const r = await A.completeTask(id)
    expect(r.nextId).toBeDefined()
    const next = await db.tasks.get(r.nextId!)
    expect(next?.seriesId).toBe(id)
    await r.undo()
    expect(await db.tasks.get(r.nextId!)).toBeUndefined()
    expect((await db.tasks.get(id))?.status).toBe('active')
  })
  it('promotion d’un item en tâche ; faire la tâche coche l’item', async () => {
    const list = (await db.lists.where('slug').equals('cadeaux-inoushka').first())!
    const itemId = await A.addListItem(list.id, 'Livre pour Léa')
    const { taskId } = await A.promoteListItem(itemId)
    await A.completeTask(taskId)
    expect((await db.listItems.get(itemId))?.done).toBe(true)
  })
  it('Fil du Cockpit : +1 une seule fois par jour', async () => {
    const d = new Date(2026, 11, 6, 8)
    expect(await A.trackAppUsage(d)).toBe(true)
    expect(await A.trackAppUsage(new Date(2026, 11, 6, 22))).toBe(false)
    expect(await A.trackAppUsage(new Date(2026, 11, 7, 7))).toBe(true)
    expect(await db.resolutionEntries.count()).toBe(2)
  })
  it('le sweep ne retire jamais Important posé par l’utilisateur', async () => {
    const id = await A.createTask({ title: 'Dossier', important: true })
    await A.sweepTasks(new Date(2030, 0, 1))
    expect((await db.tasks.get(id))?.important).toBe(true)
  })
  it('notes : liaison automatique', async () => {
    await A.saveNote({ title: 'Escalade', body: 'Voies à Fontainebleau, bloc et grimpe.' })
    const n = await A.saveNote({ title: 'Week-end', body: 'Aller grimper à Fontainebleau samedi, faire du bloc.' })
    const links = await db.noteLinks.where('fromId').equals(n.id).toArray()
    expect(links.length).toBeGreaterThan(0)
  })
  it('pont Rappels : aller-retour sans doublon', async () => {
    const t = await A.createTask({ title: 'Impôts', important: true, urgent: true })
    const { text, count } = await exportForReminders()
    expect(count).toBe(1)
    expect(text).toContain(`ccid:${t}`)
    const packet = `COCKPIT/1 TO_COCKPIT\nCockpit · Inbox|Non|ccin:42|Rappeler Paul\nCockpit · Tâches|Oui|ccid:${t}|Impôts`
    const r1 = await importFromReminders(packet)
    expect(r1.captured).toBe(1)
    expect((await db.tasks.get(t))?.status).toBe('done')
    const r2 = await importFromReminders(packet)
    expect(r2.captured).toBe(0)
    expect(await db.inbox.count()).toBe(1)
  })
})
