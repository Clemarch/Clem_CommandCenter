import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runJarvis, runPendingJarvisInbox } from './run'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`jarvis-${Math.random()}`)
  A.useDb(db)
  await seed(db)
})

describe('Jarvis : exécution', () => {
  it('ajoute aux courses, puis Annuler retire', async () => {
    const r = await runJarvis('Jarvis, ajoute du lait et des œufs aux courses')
    expect(r.ok).toBe(true)
    const courses = (await db.lists.where('slug').equals('courses').first())!
    expect((await db.listItems.where('listId').equals(courses.id).toArray()).map((i) => i.text).sort()).toEqual(['Lait', 'Œufs'])
    await r.undo!()
    expect(await db.listItems.count()).toBe(0)
  })
  it('crée puis coche une tâche, +1 sport, note', async () => {
    const r1 = await runJarvis('rappelle-moi d’appeler le plombier demain à 18h')
    expect(r1.message).toMatch(/^Tâche créée : Appeler le plombier · demain 18:00/)
    const r2 = await runJarvis("c'est fait : appeler le plombier")
    expect(r2.command?.kind).toBe('complete')
    expect((await db.tasks.toArray())[0].status).toBe('done')
    const r3 = await runJarvis('+1 escalade')
    expect(r3.message).toBe('Sport +1 · Escalade')
    const r4 = await runJarvis('note : le code du portail est 1234')
    expect(r4.command?.kind).toBe('note')
    expect(await db.notes.count()).toBe(1)
  })
  it('incompris → Inbox', async () => {
    const r = await runJarvis('blablabla')
    expect(r.ok).toBe(false)
    expect((await db.inbox.toArray())[0].text).toBe('blablabla')
  })
  it('commandes Siri arrivées par Rappels : exécutées à l’ouverture', async () => {
    await A.captureInbox({ kind: 'text', text: 'Jarvis ajoute du pain aux courses', source: 'reminders' })
    await A.captureInbox({ kind: 'text', text: 'Jarvis truc incompréhensible', source: 'reminders' })
    await A.captureInbox({ kind: 'text', text: 'Idée normale', source: 'reminders' })
    const out = await runPendingJarvisInbox()
    expect(out.map((o) => o.ok)).toEqual([true, false])
    expect(await db.listItems.count()).toBe(1)
    const inbox = await db.inbox.where('status').equals('new').toArray()
    expect(inbox.map((i) => i.text).sort()).toEqual(['Idée normale', 'truc incompréhensible'])
    expect(await runPendingJarvisInbox()).toEqual([])
  })
})
