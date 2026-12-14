import { describe, expect, it } from 'vitest'
import type { Note, Project, Task } from '../db/types'
import { describeSituation, eventInProject, situationOf } from './situation'

const NOW = new Date('2026-12-13T10:00:00')
const project = (over: Partial<Project> = {}): Project => ({ id: 'p', name: 'Voyage Lille', status: 'active', description: '', order: 0, createdAt: '2026-11-01T00:00:00Z', updatedAt: '', ...over }) as Project
const task = (id: string, over: Partial<Task>): Task => ({ id, kind: 'task', title: id, status: 'active', importance: 1, urgency: 1, importanceSource: 'user', urgencySource: 'user', snoozeCount: 0, tags: [], projectId: 'p', createdAt: '2026-12-01T00:00:00Z', updatedAt: '', ...over }) as Task
const note = (id: string, over: Partial<Note>): Note => ({ id, title: id, body: '', tags: [], attachmentIds: [], keywords: [], projectId: 'p', createdAt: '', updatedAt: '2026-12-12T09:00:00Z', ...over }) as Note

describe('V0.33 : situations suivies (« où en est X ? »)', () => {
  const tasks = [
    task('Réserver l’hôtel', { status: 'done', completedAt: '2026-12-10T09:00:00Z' }),
    task('Payer la caution', { dueAt: '2026-12-11T09:00:00Z' }),
    task('Imprimer le billet', { dueAt: '2026-12-19T18:00:00Z' }),
    task('Attendre le remboursement SNCF', {}),
    task('Autre projet', { projectId: 'x' }),
  ]
  const notes = [note('📎 Billet de bus', { attachmentIds: ['a1'] })]
  const events = [{ id: 'e1', title: 'Bus Paris → Lille', start: '2026-12-20T08:00:00' }, { id: 'e2', title: 'Dentiste', start: '2026-12-15T08:00:00' }]

  it('rassemble avancement, retard, suite (tâches et rendez-vous liés), attente et documents', () => {
    const s = situationOf(project(), { tasks, notes, events }, NOW)
    expect(s.progress).toEqual({ done: 1, total: 4 })
    expect(s.late.map((t) => t.title)).toEqual(['Payer la caution'])
    expect(s.next.map((x) => x.title)).toEqual(['Imprimer le billet', 'Bus Paris → Lille'])
    expect(s.waiting.map((t) => t.title)).toEqual(['Attendre le remboursement SNCF'])
    expect(s.docs).toHaveLength(1)
    expect(s.recent[0].title).toBe('📎 Billet de bus')
    expect(s.alerts).toEqual(['1 échéance dépassée'])
    const text = describeSituation(project(), s, NOW)
    expect(text).toContain('1/4 tâches faites')
    expect(text).toContain('En retard : « Payer la caution »')
    expect(text).toContain('Ensuite : « Imprimer le billet »')
    expect(text).toContain('En attente : « Attendre le remboursement SNCF »')
    expect(text).toContain('1 document rangé')
  })

  it('V0.34 : fin passée sans heure inventée, 3 prochains points, reste à faire, dernier mouvement, listes, un seul point', () => {
    const p = project({ name: 'Thaïlande', emoji: '🇹🇭', targetDate: '2026-12-06T09:00:00', stages: [{ id: 's1', name: 'Chiang Mai' }, { id: 's2', name: 'Bangkok' }] })
    const t = [
      task('Réserver l’hôtel', { status: 'done', completedAt: '2026-12-10T09:00:00' }),
      task('Acheter un adaptateur', { importance: 3 }),
      task('Changer des bahts', {}),
    ]
    const ev = [
      { id: 'e1', title: '📍 Chiang Mai', start: '2026-12-20T00:00:00', allDay: true },
      { id: 'e2', title: 'Vol Bangkok', start: '2026-12-22T14:00:00' },
    ]
    const lists = [{ id: 'l1', projectId: 'p', name: 'Recommandations Thaïlande' }] as never
    const listItems = [{ id: 'i1', listId: 'l1', done: false }, { id: 'i2', listId: 'l1', done: true }] as never
    const s = situationOf(p, { tasks: t, notes: [], events: ev, lists, listItems }, NOW)
    expect(s.ended).toBe(true)
    expect(s.alerts).toContain('La date de fin (6 déc.) est passée mais des rendez-vous suivent jusqu’au 22 déc. : repousse la fin')
    expect(s.suggestEnd).toBe('2026-12-22T14:00:00')
    const text = describeSituation(p, s, NOW)
    expect(text).toContain('date de fin passée (dim. 6 déc.)')
    expect(text).not.toContain('9h')
    expect(text).toContain('Ensuite : « 📍 Chiang Mai » dim. 20 déc., 📅 « Vol Bangkok » mar. 22 déc. 14h.')
    expect(text).toContain('Reste à faire : « Acheter un adaptateur », « Changer des bahts »')
    expect(text).toContain('Dernier mouvement : « Réserver l’hôtel », faite le 10 déc.')
    expect(text).toContain('Liste : Recommandations Thaïlande (1 sur 2 à voir).')
    expect(text).not.toMatch(/\.\./)
  })

  it('V0.34.1 : un rendez-vous en double compte une fois, un long titre est coupé au mot', () => {
    const p = project({ name: 'Thaïlande', stages: [{ id: 's1', name: 'Chiang Mai' }] })
    const ev = [
      { id: 'e1', title: '📍 Chiang Mai', start: '2026-12-20T00:00:00', allDay: true },
      { id: 'd1', title: '📍 Chiang Mai', start: '2026-12-20T09:00:00' },
    ]
    const long = 'Réserver le lac pour sam. 12 déc. dans une agence du village — Khao Sok, ven. 11 déc.'
    const s = situationOf(p, { tasks: [task(long, { status: 'done', completedAt: '2026-12-11T09:00:00' })], notes: [], events: ev }, NOW)
    expect(s.next).toHaveLength(1)
    const text = describeSituation(p, s, NOW)
    expect(text).toContain('« Réserver le lac pour sam. 12 déc. dans une… »')
  })

  it('un événement compte s’il est lié à une tâche du projet ou s’il en reprend un mot clé', () => {
    const p = project({ stages: [{ id: 's', name: 'Bangkok' }] })
    expect(eventInProject({ id: '1', title: 'Vol pour Bangkok', start: '' }, p, new Set())).toBe(true)
    expect(eventInProject({ id: '2', title: 'Dentiste', start: '', taskIds: ['t1'] }, p, new Set(['t1']))).toBe(true)
    expect(eventInProject({ id: '3', title: 'Dentiste', start: '' }, p, new Set())).toBe(false)
  })

  it('signale un projet qui ne bouge plus, ou une fin proche encore chargée', () => {
    const stale = situationOf(project(), { tasks: [task('A', { createdAt: '2026-10-01T00:00:00Z' })], notes: [], events: [] }, NOW)
    expect(stale.alerts).toEqual(['Rien n’a encore bougé'])
    const soon = situationOf(project({ targetDate: '2026-12-16T09:00:00Z', createdAt: '2026-12-12T00:00:00Z' }), { tasks: [task('A', {}), task('B', {}), task('C', {})], notes: [], events: [] }, NOW)
    expect(soon.alerts[0]).toMatch(/^Fin dans 3 jours et encore 3 tâches ouvertes/)
  })
})
