import { describe, expect, it } from 'vitest'
import type { InboxItem, Note, Project, Task } from '../../db/types'
import { aiFixableTaskIds, checkData, checkSummary, healthScore, nextCheckDue } from './checkups'
import { fixRequest } from '../jarvis/checkup'

const now = new Date(2026, 11, 8, 10, 0)
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
let n = 0
const task = (p: Partial<Task>): Task => ({ id: `t${++n}`, kind: 'task', title: `Tâche ${n}`, status: 'active', importance: 2, importanceSource: 'user', urgency: 1, urgencySource: 'user', snoozeCount: 0, tags: [], projectId: 'p1', createdAt: at(6, 9), updatedAt: at(6, 9), ...p })
const project = (p: Partial<Project>): Project => ({ id: 'p1', name: 'Voyage', status: 'active', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(7, 9), ...p })
const note = (p: Partial<Note>): Note => ({ id: `n${++n}`, title: 'Idée', body: 'du texte', tags: [], attachmentIds: [], keywords: [], projectId: 'p1', createdAt: at(5, 9), updatedAt: at(5, 9), ...p })
const ids = (f: ReturnType<typeof checkData>) => f.map((x) => x.id)

describe('contrôles de données', () => {
  it('des données propres ne remontent rien', () => {
    const f = checkData({ tasks: [task({})], notes: [note({})], projects: [project({})] }, now)
    expect(f).toEqual([])
    expect(checkSummary(f)).toMatch(/propres/)
  })
  it('repère les objets sans projet et les niveaux par défaut', () => {
    const f = checkData({
      tasks: [task({ projectId: undefined }), task({ importanceSource: 'rule' }), task({ projectId: 'gone' })],
      notes: [note({ projectId: undefined })],
      projects: [project({})],
    }, now)
    expect(ids(f)).toEqual(expect.arrayContaining(['taskNoProject', 'noteNoProject', 'taskNoLevels']))
    expect(f.find((x) => x.id === 'taskNoProject')!.items).toHaveLength(2)
    // Les corrections « fix » passent avant les avertissements
    expect(f[0].level).toBe('fix')
  })
  it('sans aucun projet, ne réclame pas de projet', () => {
    const f = checkData({ tasks: [task({ projectId: undefined })], notes: [], projects: [] }, now)
    expect(ids(f)).not.toContain('taskNoProject')
  })
  it('consigne dans le titre, retard, reports, date limite dépassée', () => {
    const f = checkData({
      tasks: [
        task({ title: 'Rappelle-moi de payer le loyer' }),
        task({ title: 'Vieux truc', dueAt: new Date(2026, 10, 28).toISOString() }),
        task({ title: 'Ranger le garage', snoozeCount: 4 }),
        task({ title: 'Dossier', hardDeadline: at(7, 18) }),
      ],
      notes: [], projects: [project({})],
    }, now)
    expect(ids(f)).toEqual(expect.arrayContaining(['instructionTitle', 'stale', 'snoozedOften', 'deadlinePassed']))
  })
  it('doublons, projet terminé avec tâches ouvertes', () => {
    const f = checkData({
      tasks: [task({ title: 'Réserver le bateau', projectId: 'p2' }), task({ title: 'Reserver le bateau', projectId: 'p2' })],
      notes: [], projects: [project({}), project({ id: 'p2', name: 'Ancien', status: 'done' })],
    }, now)
    expect(ids(f)).toEqual(expect.arrayContaining(['duplicates', 'doneProjectOpenTasks']))
    // V0.81 : « p1 » est en cours sans tâche : c'est normal
    expect(JSON.stringify(f)).not.toContain('prochaine action')
  })
  it('chevauchement avec un rendez-vous et journée surchargée', () => {
    const f = checkData({
      tasks: [
        task({ title: 'Bloc', dueAt: at(8, 14), timed: true, durationMin: 120 }),
        ...Array.from({ length: 6 }, (_, i) => task({ title: `Gros dossier ${i}`, dueAt: at(8, 9), durationMin: 120 })),
      ],
      notes: [], projects: [project({})],
      events: [{ id: 'e1', title: 'Dentiste', start: at(8, 15), end: at(8, 16) }],
    }, now)
    expect(f.find((x) => x.id === 'overlap')!.items.map((i) => i.label)).toEqual(['Bloc'])
    expect(f.find((x) => x.id === 'overload')!.title).toMatch(/Journée trop chargée/)
  })
  it('inbox ancienne, note vide', () => {
    const inbox: InboxItem[] = [{ id: 'i1', kind: 'text', text: 'idée', source: 'app', status: 'new', createdAt: at(1, 9), updatedAt: at(1, 9) }]
    const f = checkData({ tasks: [], notes: [note({ body: '<p><br></p>' })], projects: [project({})], inbox }, now)
    expect(ids(f)).toEqual(expect.arrayContaining(['inboxOld', 'emptyNote']))
  })
  it('score, ids corrigeables par l’IA, consigne de correction', () => {
    const tasks = [task({ projectId: undefined }), task({ importanceSource: 'rule' })]
    const f = checkData({ tasks, notes: [], projects: [project({})] }, now)
    expect(healthScore(f, 10)).toBeLessThan(100)
    expect(aiFixableTaskIds(f)).toHaveLength(2)
    const req = fixRequest(f)!
    expect(req.focus).toHaveLength(2)
    expect(req.text).toMatch(/projet/)
    expect(req.text).toMatch(/importance/)
    expect(nextCheckDue(undefined, now)).toBe(true)
    expect(nextCheckDue(at(8, 8), now)).toBe(false)
    expect(nextCheckDue(at(7, 8), now)).toBe(true)
  })
})

describe('charge de la semaine', () => {
  it('compte le retard aujourd’hui, retire les rendez-vous du temps libre', async () => {
    const { weekLoad } = await import('./checkups')
    const l = weekLoad([
      task({ dueAt: at(7, 9), durationMin: 60 }),
      task({ dueAt: at(8, 15), durationMin: 30 }),
      task({ dueAt: at(9, 9), durationMin: 90 }),
    ], [{ id: 'e', title: 'Rdv', start: at(9, 10), end: at(9, 12) }], now)
    expect(l).toHaveLength(7)
    expect(l[0]).toMatchObject({ need: 90, tasks: 2, free: 600 })
    expect(l[1]).toMatchObject({ need: 90, tasks: 1, free: 600 })
  })
})
