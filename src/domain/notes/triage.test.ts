import { describe, expect, it } from 'vitest'
import type { Note, Project } from '../../db/types'
import { triageNote } from './triage'

const note = (id: string, over: Partial<Note>): Note => ({ id, title: '', body: '', tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '', ...over }) as Note
const thai = { id: 'th', name: 'Thaïlande', status: 'active', description: '', order: 0, createdAt: '', updatedAt: '', stages: [{ id: 's', name: 'Chiang Mai' }] } as Project

describe('V0.35 : suggestions après une note', () => {
  it('propose le projet et les notes du même sujet à réunir', () => {
    const fresh = note('a', { title: 'Massages', body: 'Massage thaï à Chiang Mai : Fah Lanna Spa, Let’s Relax, réserver la veille, compter 600 bahts, demander huile de coco' })
    const twin = note('b', { title: 'Spa', body: 'Fah Lanna Spa à Chiang Mai, Let’s Relax aussi ; réserver la veille, environ 600 bahts, huile de coco' })
    const other = note('c', { title: 'Courses', body: 'Lait, pain, beurre' })
    const t = triageNote(fresh, [fresh, twin, other], { projects: [thai], notes: [fresh, twin, other] })
    expect(t.project?.id).toBe('th')
    expect(t.twins.map((x) => x.note.id)).toEqual(['b'])
  })
  it('rien à proposer : déjà rangée, sujet unique', () => {
    const n = note('a', { title: 'Courses', body: 'Lait, pain, beurre', projectId: 'th' })
    expect(triageNote(n, [n], { projects: [thai], notes: [n] })).toEqual({ twins: [] })
  })
})
