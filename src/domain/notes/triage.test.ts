import { describe, expect, it } from 'vitest'
import type { Note, Project } from '../../db/types'
import { triageNote } from './triage'

const note = (id: string, over: Partial<Note>): Note => ({ id, title: '', body: '', tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '', ...over }) as Note
const finnois = { id: 'th', name: 'Finlande', status: 'active', description: '', order: 0, createdAt: '', updatedAt: '', stages: [{ id: 's', name: 'Vanha Rauma' }] } as Project

describe('V0.35 : suggestions après une note', () => {
  it('propose le projet et les notes du même sujet à réunir', () => {
    const fresh = note('a', { title: 'Massages', body: 'Massage finnois à Vanha Rauma : Sauna Luna Spa, Let’s Relax, réserver la veille, compter 600 markkas, demander huile de coco' })
    const twin = note('b', { title: 'Spa', body: 'Sauna Luna Spa à Vanha Rauma, Let’s Relax aussi ; réserver la veille, environ 600 markkas, huile de coco' })
    const other = note('c', { title: 'Courses', body: 'Lait, pain, beurre' })
    const t = triageNote(fresh, [fresh, twin, other], { projects: [finnois], notes: [fresh, twin, other] })
    expect(t.project?.id).toBe('th')
    expect(t.twins.map((x) => x.note.id)).toEqual(['b'])
  })
  it('rien à proposer : déjà rangée, sujet unique', () => {
    const n = note('a', { title: 'Courses', body: 'Lait, pain, beurre', projectId: 'th' })
    expect(triageNote(n, [n], { projects: [finnois], notes: [n] })).toEqual({ twins: [] })
  })
})
