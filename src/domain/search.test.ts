import { describe, expect, it } from 'vitest'
import type { InboxItem, List, ListItem, Note, Project, Task } from '../db/types'
import { searchAll, snippetOf, isEmptyGroups, type SearchData } from './search'

const at = '2026-12-01T10:00:00.000Z'
const base = { createdAt: at, updatedAt: at }
const task = (id: string, title: string, extra: Partial<Task> = {}): Task => ({ ...base, id, kind: 'task', title, status: 'active', importance: 2, importanceSource: 'auto', urgency: 2, urgencySource: 'auto', snoozeCount: 0, tags: [], ...extra } as Task)
const list: List = { ...base, id: 'l1', name: 'Recommandations Finlande', slug: 'reco', order: 0, builtIn: false, mirrorToReminders: false }
const item = (id: string, text: string, extra: Partial<ListItem> = {}): ListItem => ({ ...base, id, listId: 'l1', text, done: false, order: 0, ...extra })
const note: Note = { ...base, id: 'n1', title: 'Assurance', body: 'Contrat habitation signé en mars, franchise 150 €.', attachmentIds: ['a1'], tags: ['maison'], keywords: [] }
const project: Project = { ...base, id: 'p1', name: 'Déménagement', status: 'active', description: 'Cartons et électricité', order: 0 } as Project
const inbox: InboxItem = { ...base, id: 'i1', kind: 'text', text: 'Rappeler le plombier pour la fuite', source: 'app', status: 'new' } as InboxItem

const data = (extra: Partial<SearchData> = {}): SearchData => ({
  tasks: [task('t1', 'Payer la facture d’électricité', { tags: ['Maison'] }), task('t2', 'Écrire au notaire', { details: 'Demander l’acte de vente', status: 'done' })],
  items: [item('li1', 'Lohi Keitto Mummo Aino', { summary: 'Meilleur lohi keitto de Vanha Rauma, ouvert le midi', info: { address: 'Aleksi Rd, Vanha Rauma' } }), item('li2', 'Old item', { deletedAt: at })],
  lists: [list],
  notes: [note],
  projects: [project],
  inbox: [inbox],
  docs: [{ id: 'a1', name: 'contrat.pdf', mime: 'application/pdf', text: 'Article 4 : la garantie dégâts des eaux couvre les fuites.' }, { id: 'orphan', name: 'perdu.pdf', mime: 'application/pdf', text: 'fuites' }],
  aliases: { home: 'maison' },
  ...extra,
})

describe('recherche universelle', () => {
  it('ignore les requêtes trop courtes', () => {
    expect(searchAll(data(), 'a')).toBeNull()
  })
  it('trouve tous les mots dans le désordre, sans accents', () => {
    const g = searchAll(data(), 'electricite facture')!
    expect(g.tasks.map((h) => h.key)).toEqual(['t1'])
  })
  it('cherche dans le résumé et les infos des items de liste, avec un extrait', () => {
    const g = searchAll(data(), 'aleksi')!
    expect(g.lists.map((h) => h.key)).toEqual(['li1'])
    expect(g.lists[0].snippet).toContain('Aleksi')
    expect(g.lists[0].sub).toBe('Recommandations Finlande')
  })
  it('trouve la liste par son nom et ignore les items supprimés', () => {
    const g = searchAll(data(), 'finlande')!
    expect(g.lists[0]).toMatchObject({ key: 'l1', sub: 'liste' })
    expect(searchAll(data(), 'old item')!.lists).toHaveLength(0)
  })
  it('cherche dans le texte des PDF rangés et renvoie vers leur fiche', () => {
    const g = searchAll(data(), 'degats des eaux')!
    expect(g.docs).toHaveLength(1)
    expect(g.docs[0]).toMatchObject({ label: 'contrat.pdf', screen: { kind: 'doc', id: 'a1' } })
    expect(g.docs[0].snippet).toContain('dégâts des eaux')
  })
  it('cherche dans l’Inbox à ranger', () => {
    const g = searchAll(data(), 'plombier')!
    expect(g.inbox.map((h) => h.key)).toEqual(['i1'])
    expect(searchAll(data({ inbox: [{ ...inbox, status: 'triaged' }] }), 'plombier')!.inbox).toHaveLength(0)
  })
  it('#tag exact, alias compris, sans recherche texte', () => {
    const g = searchAll(data(), '#home')!
    expect(g.tasks.map((h) => h.key)).toEqual(['t1'])
    expect(g.notes.map((h) => h.key)).toEqual(['n1'])
    expect(g.docs).toHaveLength(0)
  })
  it('met les tâches faites après les actives et extrait le détail', () => {
    const g = searchAll(data(), 'acte vente')!
    expect(g.tasks[0]).toMatchObject({ key: 't2', sub: 'faite' })
    expect(g.tasks[0].snippet).toContain('acte de vente')
  })
  it('isEmptyGroups', () => {
    expect(isEmptyGroups(searchAll(data(), 'zzzz introuvable')!)).toBe(true)
    expect(isEmptyGroups(searchAll(data(), 'projet demenagement cartons'.split(' ').slice(1).join(' '))!)).toBe(false)
  })
})

describe('snippetOf', () => {
  it('coupe autour du mot et garde les accents', () => {
    const s = snippetOf('Une très longue introduction qui ne sert à rien du tout avant le mot clé : électricité, puis encore du texte derrière pour remplir la ligne.', ['electricite'])!
    expect(s.startsWith('…')).toBe(true)
    expect(s).toContain('électricité')
  })
  it('rien si absent', () => {
    expect(snippetOf('bonjour', ['zz'])).toBeUndefined()
  })
})
