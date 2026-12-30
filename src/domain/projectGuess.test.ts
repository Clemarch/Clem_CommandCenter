import { describe, expect, it } from 'vitest'
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { guessProject, keywords } from './projectGuess'
import { bulletItems } from './jarvis/run'

const project = (id: string, name: string, over: Partial<Project> = {}) => ({ id, name, status: 'active', description: '', order: 0, createdAt: '', updatedAt: '', ...over }) as Project
const note = (projectId: string, body: string) => ({ id: `n${body.length}${projectId}`, title: '', body, projectId, tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '' }) as unknown as Note
const finnois = project('th', 'Finlande', { stages: [{ id: 's1', name: 'Helsinki' }, { id: 's2', name: 'Vanha Rauma' }] })
const admin = project('ad', 'Admin')
const data = {
  projects: [finnois, admin],
  notes: [note('th', 'danse finnoise : combat au stade Olympiastadion, cours chez Korhonen ou Coach Ville. Prévoir des markkas.'), note('ad', 'Impôts : déclaration, avis de taxe foncière, banque.')],
  tasks: [{ id: 't', title: 'Payer la taxe foncière', projectId: 'ad', status: 'active' } as Task],
  lists: [] as List[], listItems: [] as ListItem[],
}

describe('V0.35 : le projet d’une tâche ou d’une note, sans IA', () => {
  it('reconnaît le projet par son vocabulaire (notes, tâches, étapes)', () => {
    const text = 'Les billets à Olympiastadion : prenez la place Club, environ 1 725 markkas sur Klook'
    expect(guessProject(text, data)?.project.id).toBe('th')
    expect(guessProject('Écrire à Korhonen ou Coach Ville pour l’horaire du cours de danse', data)?.project.id).toBe('th')
    expect(guessProject('Train de nuit pour Vanha Rauma', data)?.project.id).toBe('th')
    expect(guessProject('Payer la taxe foncière avant le 15', data)?.project.id).toBe('ad')
  })
  it('V0.47.2 : un lieu du projet écrit en minuscules (« vanha rauma ») suffit', () => {
    const plain = project('th2', 'Finlande')
    const d = { ...data, projects: [plain, admin], notes: [note('th2', 'Jour 4 : on dort à Vanha Rauma, marché du dimanche.'), note('th2', 'Train de nuit pour Vanha Rauma.'), note('ad', 'Impôts : déclaration.')] }
    expect(guessProject('Libraire française à vanha rauma', d)?.project.id).toBe('th2')
    // Un nom propre cité une seule fois dans le projet (« Google Drive ») ne compte pas comme un lieu
    const d3 = { ...data, projects: [plain, admin], notes: [note('th2', 'Billets rangés dans Google Drive.'), note('ad', 'Impôts.')] }
    expect(guessProject('mettre ça sur google drive', d3)?.words).toEqual(['google', 'drive'])
    // Un mot qui revient dans 3 éléments du projet pèse plus, mais seul il ne suffit pas
    const d2 = { ...data, projects: [plain, admin], notes: ['Massage à Oulu', 'Bus pour Oulu', 'Cascade près de Oulu et songthaew'].map((b) => note('th2', b)), tasks: [1, 2, 3].map((i) => ({ id: `s${i}`, title: `Réserver le songthaew ${i}`, projectId: 'th2', status: 'active' }) as Task) }
    expect(guessProject('Prix du songthaew', d2)).toBeUndefined()
    expect(guessProject('Songthaew pour la cascade', d2)?.project.id).toBe('th2')
  })
  it('ne propose rien en cas de doute', () => {
    expect(guessProject('Acheter du pain', data)).toBeUndefined()
    expect(guessProject('Appeler maman', data)).toBeUndefined()
    expect(keywords('Les markkas, la Finlande !')).toEqual(['markka', 'finlande'])
  })
  it('une liste à puces devient une tâche par puce', () => {
    expect(bulletItems('• Les billets à Olympiastadion : prenez la place Club. • Le cours de danse de vendredi 10h : écrivez à Coach Ville')).toEqual(['Les billets à Olympiastadion : prenez la place Club', 'Le cours de danse de vendredi 10h : écrivez à Coach Ville'])
    expect(bulletItems('- lait\n- pain')).toEqual(['lait', 'pain'])
    expect(bulletItems('Payer la facture • urgent')).toEqual([])
    expect(bulletItems('Payer la facture')).toEqual([])
  })
})
