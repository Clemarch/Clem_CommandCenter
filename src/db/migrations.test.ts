import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { CockpitDB } from './schema'

describe('migration v1 → v2', () => {
  it('convertit Important/Urgent en niveaux et garde le choix utilisateur', async () => {
    const name = `mig-${Math.random()}`
    const v1 = new Dexie(name)
    v1.version(1).stores({ tasks: 'id, status, dueAt, seriesId, listItemId, updatedAt', notes: 'id, updatedAt' })
    await v1.open()
    await v1.table('tasks').bulkAdd([
      { id: 'a', title: 'Impôts', status: 'active', important: true, importantSource: 'user', urgent: true, urgentSource: 'rule', snoozeCount: 0 },
      { id: 'b', title: 'Rien', status: 'active', important: false, importantSource: 'rule', urgent: false, urgentSource: 'rule', snoozeCount: 2 },
    ])
    await v1.table('notes').add({ id: 'n', title: 'x', body: 'y' })
    v1.close()
    const db = new CockpitDB(name)
    await db.open()
    const a = await db.tasks.get('a')
    expect(a).toMatchObject({ importance: 2, importanceSource: 'user', urgency: 2, urgencySource: 'rule', kind: 'task', tags: [] })
    expect(a).not.toHaveProperty('important')
    expect(await db.tasks.get('b')).toMatchObject({ importance: 0, urgency: 0, snoozeCount: 2 })
    expect((await db.notes.get('n'))?.tags).toEqual([])
  })
})
