import { describe, expect, it } from 'vitest'
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { guessProject, keywords } from './projectGuess'
import { bulletItems } from './jarvis/run'

const project = (id: string, name: string, over: Partial<Project> = {}) => ({ id, name, status: 'active', description: '', order: 0, createdAt: '', updatedAt: '', ...over }) as Project
const note = (projectId: string, body: string) => ({ id: `n${body.length}${projectId}`, title: '', body, projectId, tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '' }) as unknown as Note
const thai = project('th', 'Thaïlande', { stages: [{ id: 's1', name: 'Bangkok' }, { id: 's2', name: 'Chiang Mai' }] })
const admin = project('ad', 'Admin')
const data = {
  projects: [thai, admin],
  notes: [note('th', 'Boxe thaï : combat au stade Rajadamnern, cours chez Jareonthong ou Kru Dam. Prévoir des bahts.'), note('ad', 'Impôts : déclaration, avis de taxe foncière, banque.')],
  tasks: [{ id: 't', title: 'Payer la taxe foncière', projectId: 'ad', status: 'active' } as Task],
  lists: [] as List[], listItems: [] as ListItem[],
}

describe('V0.35 : le projet d’une tâche ou d’une note, sans IA', () => {
  it('reconnaît le projet par son vocabulaire (notes, tâches, étapes)', () => {
    const text = 'Les billets à Rajadamnern : prenez la place Club, environ 1 725 bahts sur Klook'
    expect(guessProject(text, data)?.project.id).toBe('th')
    expect(guessProject('Écrire à Jareonthong ou Kru Dam pour l’horaire du cours de boxe', data)?.project.id).toBe('th')
    expect(guessProject('Train de nuit pour Chiang Mai', data)?.project.id).toBe('th')
    expect(guessProject('Payer la taxe foncière avant le 15', data)?.project.id).toBe('ad')
  })
  it('ne propose rien en cas de doute', () => {
    expect(guessProject('Acheter du pain', data)).toBeUndefined()
    expect(guessProject('Appeler maman', data)).toBeUndefined()
    expect(keywords('Les bahts, la Thaïlande !')).toEqual(['baht', 'thailande'])
  })
  it('une liste à puces devient une tâche par puce', () => {
    expect(bulletItems('• Les billets à Rajadamnern : prenez la place Club. • Le cours de boxe de vendredi 10h : écrivez à Kru Dam')).toEqual(['Les billets à Rajadamnern : prenez la place Club', 'Le cours de boxe de vendredi 10h : écrivez à Kru Dam'])
    expect(bulletItems('- lait\n- pain')).toEqual(['lait', 'pain'])
    expect(bulletItems('Payer la facture • urgent')).toEqual([])
    expect(bulletItems('Payer la facture')).toEqual([])
  })
})
