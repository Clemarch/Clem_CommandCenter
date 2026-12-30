import { describe, expect, it } from 'vitest'
import type { List, ListItem, Project } from '../../db/types'
import { buildCards, groupCards, guessTheme, queryWords, searchLists } from './browse'

const at = (day: number) => new Date(Date.UTC(2026, 5, day, 12)).toISOString()
const NOW = new Date(2026, 5, 20, 18)
const list = (id: string, name: string, more: Partial<List> = {}) => ({ id, name, slug: id, order: 0, builtIn: false, mirrorToReminders: true, createdAt: at(1), updatedAt: at(1), ...more }) as List
let n = 0
const item = (listId: string, text: string, more: Partial<ListItem> = {}) => ({ id: `i${++n}`, listId, text, done: false, order: n, createdAt: at(2), updatedAt: at(2), ...more }) as ListItem
const project = (id: string, name: string) => ({ id, name, status: 'active', order: 0, createdAt: at(1), updatedAt: at(1) }) as unknown as Project
const names = (q: string, cards: ReturnType<typeof buildCards>) => searchLists(cards, q).map((h) => h.card.list.name)

describe('V1.00 : thème d’une liste', () => {
  it('le nom d’abord, puis le contenu, puis le projet', () => {
    const t = (name: string, p?: string, kinds: ListItem['kind'][] = []) => guessTheme({ name }, p ? { name: p } : undefined, kinds.map((kind) => ({ kind })))
    expect(t('Cadeaux Camille')).toBe('gifts')
    expect(t('Cadeaux voyage au Japon')).toBe('gifts')
    expect(t('Recommandations Portugal')).toBe('travel')
    expect(t('Course à pied')).toBe('sport')
    expect(t('Courses')).toBe('shopping')
    expect(t('Musique à écouter')).toBe('culture')
    expect(t('Idées déco')).toBe('home')
    expect(t('Outils IA à tester')).toBe('tools')
    expect(t('À garder', undefined, ['book', 'book', 'link'])).toBe('culture')
    expect(t('À garder', 'Voyage à Porto')).toBe('travel')
    expect(t('À garder')).toBe('other')
  })
  it('le thème choisi à la main passe devant', () => {
    expect(buildCards([list('a', 'Cadeaux', { theme: 'home' })], [], [])[0].theme).toBe('home')
  })
})

describe('V1.00 : chercher une liste', () => {
  const cards = buildCards(
    [list('a', 'Cadeaux Camille'), list('b', 'Idée cadeau Sacha'), list('c', 'À garder', { projectId: 'p' }), list('d', 'Restos à tester'), list('z', 'Partie', { deletedAt: at(3) })],
    [item('a', 'BD : Le Grand Large', { kind: 'book', summary: 'Un récit de mer' }), item('a', 'Tasse bleue', { done: true }), item('a', 'Écharpe'), item('d', 'Chez Camille', { info: { where: 'Lyon' } })],
    [project('p', 'Déménagement')],
  )
  it('accents, pluriels, ordre des mots et petits mots ne comptent pas', () => {
    expect(names('la liste de cadeaux pour camille', cards)).toEqual(['Cadeaux Camille'])
    expect(names('CADEAUX', cards)).toEqual(['Cadeaux Camille', 'Idée cadeau Sacha'])
    expect(names('camille cad', cards)).toEqual(['Cadeaux Camille'])
    expect(names('demenagement', cards)).toEqual(['À garder'])
    expect(names('kdo sacha', cards)).toEqual(['Idée cadeau Sacha'])
  })
  it('le contenu aussi : l’élément est donné, après les listes trouvées par leur nom', () => {
    const [hit] = searchLists(cards, 'cadeau camille bd')
    expect(hit.card.list.name).toBe('Cadeaux Camille')
    expect(hit.items.map((i) => i.text)).toEqual(['BD : Le Grand Large'])
    expect(names('camille', cards)).toEqual(['Cadeaux Camille', 'Restos à tester'])
    expect(names('lyon', cards)).toEqual(['Restos à tester'])
  })
  it('ni coché, ni supprimé, ni au milieu d’un mot', () => {
    expect(names('tasse', cards)).toEqual([])
    expect(names('partie', cards)).toEqual([])
    expect(names('charpe', cards)).toEqual([])
  })
  it('un petit mot en cours de frappe compte encore', () => {
    expect(queryWords('le')).toEqual(['le'])
    expect(queryWords('cadeaux de ')).toEqual(['cadeau'])
  })
})

describe('V1.00 : ranger les listes', () => {
  const cards = buildCards(
    [list('a', 'Cadeaux Sacha'), list('b', 'Cadeaux Camille'), list('c', 'Cadeaux Alix'), list('d', 'Été à vélo', { projectId: 'p' }), list('e', '2027')],
    [item('a', 'Livre', { createdAt: at(5) }), item('b', 'Jeu', { createdAt: at(19) }), item('d', 'Casque', { createdAt: at(20) })],
    [project('p', 'Bouger')],
  )
  const shape = (o: Parameters<typeof groupCards>[1]) => groupCards(cards, o, NOW).map((g) => [g.title, ...g.cards.map((c) => c.list.name)])
  it('par thème : les cadeaux en tête, dernier ajout d’abord, listes vides à la fin', () => {
    expect(shape('theme')).toEqual([['Cadeaux', 'Cadeaux Camille', 'Cadeaux Sacha', 'Cadeaux Alix'], ['Sport et santé', 'Été à vélo'], ['Autres', '2027']])
  })
  it('par derniers ajouts, par lettre, par projet', () => {
    expect(shape('recent').map(([t]) => t)).toEqual(['Aujourd’hui', 'Ces 7 derniers jours', 'Ces 30 derniers jours'])
    expect(shape('alpha')).toEqual([['C', 'Cadeaux Alix', 'Cadeaux Camille', 'Cadeaux Sacha'], ['E', 'Été à vélo'], ['#', '2027']])
    expect(shape('project')[0]).toEqual(['Bouger', 'Été à vélo'])
    expect(shape('project').at(-1)![0]).toBe('Sans projet')
  })
})
