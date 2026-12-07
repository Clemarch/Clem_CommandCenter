import { describe, expect, it } from 'vitest'
import type { Note, Project, Resolution, ResolutionEntry, Task } from '../../db/types'
import { buildGraph, keyOf, neighbors, orphans, related, retrieve, themes } from './graph'

const NOW = new Date(2026, 11, 7, 10, 0)
const at = (d: number, h = 9) => new Date(2026, 11, d, h).toISOString()
let seq = 0
const task = (p: Partial<Task> = {}): Task => ({
  id: `t${++seq}`, kind: 'task', title: 'Test', status: 'active', importance: 1, importanceSource: 'rule',
  urgency: 1, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1), updatedAt: at(5), ...p,
})
const note = (p: Partial<Note> = {}): Note => ({ id: `n${++seq}`, title: 'Note', body: '', tags: [], attachmentIds: [], keywords: [], createdAt: at(1), updatedAt: at(6), ...p })
const project = (p: Partial<Project> = {}): Project => ({ id: 'p1', name: 'Roadtrip Asie', status: 'active', description: 'Voyage en Thaïlande et au Vietnam', order: 0, createdAt: at(1), updatedAt: at(1), ...p })
const res = (p: Partial<Resolution> = {}): Resolution => ({ id: 'r1', name: 'Sport', slug: 'sport', description: 'escalade, course', order: 0, createdAt: at(1), updatedAt: at(1), ...p })

function sample() {
  const visa = task({ id: 'visa', title: 'Demander le visa Vietnam', projectId: 'p1', importance: 3, urgency: 2 })
  const hotel = task({ id: 'hotel', title: 'Réserver hôtel Bangkok', tags: ['voyage'] })
  const climb = task({ id: 'climb', title: 'Séance escalade en salle', status: 'done', completedAt: at(6, 18) })
  const plombier = task({ id: 'plombier', title: 'Appeler le plombier' })
  const n1 = note({ id: 'nv', title: 'Idées Vietnam', body: 'Hanoï, baie d’Halong, visa électronique à demander 3 semaines avant', tags: ['voyage'] })
  const n2 = note({ id: 'nb', title: 'Bangkok', body: 'Quartier pour l’hôtel : Sukhumvit. Marché flottant.', tags: ['voyage'] })
  const entries: ResolutionEntry[] = [{ id: 'e1', resolutionId: 'r1', at: at(6, 19), delta: 1 }]
  return { tasks: [visa, hotel, climb, plombier], notes: [n1, n2], projects: [project()], resolutions: [res()], entries }
}

describe('réseau pondéré', () => {
  it('relie par projet, tags, texte et activité, avec des raisons lisibles', () => {
    const g = buildGraph(sample(), NOW)
    const visa = neighbors(g, keyOf('task', 'visa'))
    expect(visa.map((n) => n.node.id)).toContain('p1')
    expect(visa.map((n) => n.node.id)).toContain('nv')
    const toNote = visa.find((n) => n.node.id === 'nv')!
    expect(toNote.reasons.join(' ')).toMatch(/visa|vietnam/)
    const hotel = neighbors(g, keyOf('task', 'hotel'))
    expect(hotel.find((n) => n.node.id === 'nb')?.reasons.join(' ')).toMatch(/#voyage|hotel|bangkok/)
    // Escalade faite le jour d'un +1 sport, et mot commun avec la description du suivi
    expect(neighbors(g, keyOf('task', 'climb')).map((n) => n.node.id)).toContain('r1')
  })

  it('combine les raisons sans dépasser 1', () => {
    const g = buildGraph(sample(), NOW)
    for (const m of g.adj.values()) for (const e of m.values()) { expect(e.w).toBeGreaterThan(0); expect(e.w).toBeLessThanOrEqual(1) }
  })

  it('diffusion : la note Bangkok remonte depuis le projet via les tags voyage', () => {
    const g = buildGraph(sample(), NOW)
    const r = related(g, keyOf('project', 'p1'), 6).map((x) => x.node.id)
    expect(r).toContain('visa')
    expect(r).toContain('nv')
    expect(r).not.toContain('plombier')
  })

  it('question → objets pertinents', () => {
    const g = buildGraph(sample(), NOW)
    const r = retrieve(g, 'qu’est-ce qu’il reste à faire pour le Vietnam ?', 4).map((x) => x.node.id)
    expect(r[0] === 'visa' || r[0] === 'nv').toBe(true)
    expect(r).not.toContain('plombier')
    expect(retrieve(g, '???')).toEqual([])
  })

  it('thèmes et objets isolés', () => {
    const g = buildGraph(sample(), NOW)
    const th = themes(g, 3)
    expect(th.length).toBeGreaterThan(0)
    expect(th.some((t) => t.keys.includes(keyOf('note', 'nv')) && t.keys.includes(keyOf('note', 'nb')))).toBe(true)
    expect(orphans(g).map((n) => n.id)).toContain('plombier')
  })

  it('ignore la corbeille et les tâches finies depuis longtemps', () => {
    const d = sample()
    d.tasks.push(task({ id: 'old', title: 'Vietnam vieux', status: 'done', completedAt: new Date(2026, 5, 1).toISOString() }))
    d.notes.push(note({ id: 'del', title: 'Vietnam supprimé', deletedAt: at(6) }))
    const g = buildGraph(d, NOW)
    expect(g.nodes.has(keyOf('task', 'old'))).toBe(false)
    expect(g.nodes.has(keyOf('note', 'del'))).toBe(false)
  })
})
