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
  it('V0.48 : un élément de l’Inbox rangé dans une note ET une liste, annulé en un geste', async () => {
    const id = await A.captureInbox({ kind: 'text', text: 'Sri Lanka : Cafe Chill à Ella, prévoir du liquide' })
    const list = (await db.lists.toArray())[0]
    const r = await A.triageInboxMany(id, [{ target: 'note' }, { target: 'list', refId: list.id }])
    expect(r.created.map((c) => c.type)).toEqual(['note', 'list'])
    expect(await db.notes.get(r.created[0].id)).toBeDefined()
    expect((await db.listItems.get(r.created[1].id))?.listId).toBe(list.id)
    expect((await db.inbox.get(id))?.status).toBe('triaged')
    await r.undo()
    expect(await db.notes.get(r.created[0].id)).toBeUndefined()
    expect(await db.listItems.get(r.created[1].id)).toBeUndefined()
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
  it('une tâche liée à un suivi donne +1 quand elle est faite (et l’annulation le retire)', async () => {
    const sport = (await db.resolutions.where('slug').equals('sport').first())!
    const id = await A.createTask({ title: 'Escalade jeudi' })
    await A.updateTask(id, { resolutionId: sport.id })
    const r = await A.completeTask(id)
    expect(await db.resolutionEntries.where('resolutionId').equals(sport.id).count()).toBe(1)
    await r.undo()
    expect(await db.resolutionEntries.where('resolutionId').equals(sport.id).count()).toBe(0)
  })
  it('purge : corbeille > 30 jours et pièces jointes orphelines', async () => {
    const keep = await A.createTask({ title: 'Récente' })
    const old = await A.createTask({ title: 'Vieille' })
    await db.tasks.update(old, { deletedAt: new Date(2020, 0, 1).toISOString() })
    await db.attachments.add({ id: 'orphan', blob: new Blob(['x']), mime: 'text/plain', bytes: 1, createdAt: new Date().toISOString() })
    await A.purgeTrash()
    expect(await db.tasks.get(old)).toBeUndefined()
    expect(await db.tasks.get(keep)).toBeDefined()
    expect(await db.attachments.get('orphan')).toBeUndefined()
  })
  it('suppression d’une liste perso, pas d’une liste de départ', async () => {
    const id = await A.createList('Bricolage')
    const undo = await A.deleteList(id)
    expect((await db.lists.get(id))?.deletedAt).toBeDefined()
    await undo()
    expect((await db.lists.get(id))?.deletedAt).toBeUndefined()
    const courses = (await db.lists.where('slug').equals('courses').first())!
    await expect(A.deleteList(courses.id)).rejects.toThrow()
  })
  it('fil continu : séance en 1 tap, +1 au suivi lié, annulable', async () => {
    const lecture = (await db.resolutions.where('slug').equals('lecture').first())!
    const id = await A.createTask({ title: 'Lire Proust', kind: 'thread', nudgeEveryDays: 3 })
    await A.updateTask(id, { resolutionId: lecture.id })
    const undo = await A.logThreadSession(id, '30 pages')
    expect(await db.threadSessions.where('taskId').equals(id).count()).toBe(1)
    expect(await db.resolutionEntries.where('resolutionId').equals(lecture.id).count()).toBe(1)
    await undo()
    expect(await db.threadSessions.count()).toBe(0)
    expect(await db.resolutionEntries.count()).toBe(0)
  })
  it('projets : regroupement, suppression douce qui détache sans rien perdre', async () => {
    const p = await A.createProject({ name: 'Voyage Thaïlande', emoji: '🌴' })
    const t = await A.createTask({ title: 'Réserver les vols', projectId: p, tags: ['#Voyage', 'voyage', 'Budget'] })
    expect((await db.tasks.get(t))?.tags).toEqual(['budget', 'voyage'])
    const n = await A.saveNote({ title: 'Idées', body: 'Chiang Mai, Koh Lanta #voyage', projectId: p })
    expect(n.tags).toEqual(['voyage'])
    expect(await db.tasks.where('projectId').equals(p).count()).toBe(1)
    const undo = await A.deleteProject(p)
    expect((await db.tasks.get(t))?.projectId).toBeUndefined()
    await undo()
    expect((await db.tasks.get(t))?.projectId).toBe(p)
  })
  it('le sweep ne retire jamais Important posé par l’utilisateur', async () => {
    const id = await A.createTask({ title: 'Dossier', importance: 3 })
    await A.sweepTasks(new Date(2030, 0, 1))
    expect((await db.tasks.get(id))?.importance).toBe(3)
  })
  it('notes : liaison automatique', async () => {
    await A.saveNote({ title: 'Escalade', body: 'Voies à Fontainebleau, bloc et grimpe.' })
    const n = await A.saveNote({ title: 'Week-end', body: 'Aller grimper à Fontainebleau samedi, faire du bloc.' })
    const links = await db.noteLinks.where('fromId').equals(n.id).toArray()
    expect(links.length).toBeGreaterThan(0)
  })
  it('pont Rappels : aller-retour sans doublon', async () => {
    const t = await A.createTask({ title: 'Impôts', importance: 2, urgency: 2 })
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

describe('titre depuis une capture avec lien', () => {
  it('retire l’URL du titre et la garde dans les détails', async () => {
    const db2 = new CockpitDB(`t-${Math.random()}`)
    A.useDb(db2)
    await seed(db2)
    const id = await A.captureInbox({ kind: 'text', text: 'Escalade jeudi https://arkose.com' })
    const r = await A.triageInbox(id, 'task')
    const t = await db2.tasks.get(r.id)
    expect(t?.title).toBe('Escalade jeudi')
    expect(t?.details).toBe('https://arkose.com')
  })
})

describe('v0.2.1', () => {
  it('retirer une séance retire le +1 lié et recalcule la dernière séance', async () => {
    const res = (await db.resolutions.where('slug').equals('sport').first())!
    const id = await A.createTask({ title: 'Trier les photos', kind: 'thread' })
    await A.updateTask(id, { resolutionId: res.id, lastSessionAt: undefined })
    await A.logThreadSession(id, 'album 2019', new Date('2026-12-01T10:00:00Z'))
    await A.logThreadSession(id, 'oups', new Date('2026-12-05T10:00:00Z'))
    expect(await db.resolutionEntries.where('resolutionId').equals(res.id).count()).toBe(2)
    const wrong = (await db.threadSessions.toArray()).find((s) => s.note === 'oups')!
    const undo = await A.deleteThreadSession(wrong.id)
    expect(await db.threadSessions.count()).toBe(1)
    expect(await db.resolutionEntries.where('resolutionId').equals(res.id).count()).toBe(1)
    expect((await db.tasks.get(id))!.lastSessionAt).toBe('2026-12-01T10:00:00.000Z')
    await undo()
    expect(await db.threadSessions.count()).toBe(2)
    expect((await db.tasks.get(id))!.lastSessionAt).toBe('2026-12-05T10:00:00.000Z')
  })
  it('tags : #Sante rejoint #santé, #health fusionné devient un alias', async () => {
    const a = await A.createTask({ title: 'Dentiste', tags: ['santé'] })
    const b = await A.createTask({ title: 'Check-up', tags: ['Sante'] })
    expect((await db.tasks.get(b))!.tags).toEqual(['santé'])
    const n = await A.saveNote({ title: 'Sommeil', body: 'Dormir plus #health' })
    expect(n.tags).toEqual(['health'])
    const undo = await A.mergeTag('health', 'santé')
    expect((await db.notes.get(n.id))!.tags).toEqual(['santé'])
    const c = await A.createTask({ title: 'Yoga', tags: ['#Health'] })
    expect((await db.tasks.get(c))!.tags).toEqual(['santé'])
    expect((await A.listTags()).find((t) => t.tag === 'santé')!.count).toBe(4)
    await undo()
    expect((await db.notes.get(n.id))!.tags).toEqual(['health'])
    expect(a).toBeTruthy()
  })
  it('Le Fil du Cockpit a une série quotidienne par défaut, modifiable', async () => {
    const fil = (await db.resolutions.where('slug').equals('fil-du-cockpit').first())!
    expect(fil.streak).toEqual({ every: 1, unit: 'day' })
    await A.setResolutionStreak(fil.id, undefined)
    await seed(db)
    expect((await db.resolutions.get(fil.id))!.streak).toBeUndefined()
  })
  it('couverture de projet : gardée par la purge', async () => {
    const p = await A.createProject({ name: 'Roadtrip Asie 26-27', startDate: '2026-11-01T09:00:00.000Z' })
    await A.setProjectCover(p, { blob: new Blob(['x'], { type: 'image/jpeg' }), credit: { label: 'Wikimedia Commons', url: 'https://commons.wikimedia.org/' } })
    await A.purgeTrash()
    const proj = (await db.projects.get(p))!
    expect(await db.attachments.get(proj.coverAttachmentId!)).toBeTruthy()
  })
})

describe('v0.3 notes palier 1', () => {
  it('« Créer la tâche ? » depuis une note, puis la note apparaît sur la tâche', async () => {
    const n = await A.saveNote({ title: 'Copro', body: 'Il faut appeler le syndic pour la fuite.\nPenser à acheter des ampoules.' })
    let acts = await A.pendingNoteActions(n.id)
    expect(acts.map((a) => a.title)).toEqual(['Appeler le syndic pour la fuite', 'Acheter des ampoules'])
    const r = await A.createTaskFromNote(n.id, acts[0])
    await A.dismissNoteAction(n.id, acts[1].key)
    acts = await A.pendingNoteActions(n.id)
    expect(acts).toEqual([])
    const rel = await A.relatedNotesForTask(r.id)
    expect(rel[0].note.id).toBe(n.id)
    expect(rel[0].reason).toBe('note d’origine')
  })
  it('liens dans le sens tâche → note, même créée après la note', async () => {
    const n = await A.saveNote({ title: 'Voiture', body: 'Contrôle technique de la voiture à prévoir, garage Martin rue des Lilas.' })
    const t = await A.createTask({ title: 'Prendre rendez-vous contrôle technique voiture' })
    const rel = await A.relatedNotesForTask(t)
    expect(rel.map((x) => x.note.id)).toContain(n.id)
  })
})
