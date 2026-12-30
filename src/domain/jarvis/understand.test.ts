import { describe, expect, it } from 'vitest'
import { parseCommand, parseEvery, stripCorrection, type Ctx, type LastAction } from './parse'

const now = new Date('2026-12-07T10:00:00') // lundi
const base: Ctx = {
  lists: [{ id: 'L1', name: 'Courses', slug: 'courses' }, { id: 'L2', name: 'Cadeaux Camille', slug: 'cadeaux-camille' }],
  listItems: [{ id: 'I1', listId: 'L1', text: 'Lait' }, { id: 'I2', listId: 'L1', text: 'Pain complet' }],
  resolutions: [{ id: 'R1', name: 'Sport', slug: 'sport', description: 'Course, natation…' }],
  projects: [{ id: 'P1', name: 'Roadtrip Europe 26-27' }],
  tasks: [
    { id: 'T1', title: 'Appeler le plombier', kind: 'task' },
    { id: 'T2', title: 'Réserver le vol pour Helsinki', kind: 'task' },
    { id: 'T3', title: 'Trier les photos', kind: 'thread' },
    { id: 'T4', title: 'Déclarer les impôts', kind: 'task' },
    { id: 'T5', title: 'Apprendre le finnois', kind: 'task' },
  ],
  notes: [{ id: 'N1', title: 'Code du portail' }, { id: 'N2', title: 'Hôtel à Cuzco' }],
}
const last: LastAction = { at: now.toISOString(), text: 'il faut apprendre le finnois', type: 'task', id: 'T5', created: true, title: 'Apprendre le finnois' }
const withLast = { ...base, last }
const p = (t: string, ctx: Ctx = base) => parseCommand(t, ctx, now)

describe('Jarvis se corrige', () => {
  it('« non, tu t’es trompé… je voulais un fil continu avec rappel tous les 2 jours »', () => {
    expect(p('non tu t’es trompé corrige je voulais en fil continu avec rappel tous les 2 jours', withLast)).toEqual({
      kind: 'edit', taskId: 'T5',
      patch: { thread: true, nudgeEveryDays: 2, learn: { word: 'apprendre', thread: true, nudgeEveryDays: 2, at: now.toISOString() } },
    })
    expect(p('Jarvis non, c’est un fil', withLast)).toMatchObject({ kind: 'edit', taskId: 'T5', patch: { thread: true } })
  })
  it('date, projet, liste, note, titre, niveaux', () => {
    const d = p('non, plutôt jeudi 18h', withLast) as { kind: 'edit'; patch: { dueAt: string } }
    expect(d.kind).toBe('edit')
    expect(new Date(d.patch.dueAt).getDay()).toBe(4)
    expect(new Date(d.patch.dueAt).getHours()).toBe(18)
    expect(p('non, dans le projet roadtrip', withLast)).toEqual({ kind: 'edit', taskId: 'T5', patch: { projectId: 'P1' } })
    expect(p('non, mets-le dans les courses', withLast)).toEqual({ kind: 'toList', taskId: 'T5', listId: 'L1' })
    expect(p('non c’est une note', withLast)).toEqual({ kind: 'toNote', taskId: 'T5' })
    expect(p('non, je voulais dire Apprendre le péruvien', withLast)).toEqual({ kind: 'edit', taskId: 'T5', patch: { title: 'Apprendre le péruvien' } })
    expect(p('non, c’est important', withLast)).toEqual({ kind: 'edit', taskId: 'T5', patch: { importance: 2 } })
    expect(p('non, tous les lundis… enfin chaque semaine', withLast)).toMatchObject({ kind: 'edit', patch: { recurrence: { every: 1, unit: 'week' } } })
  })
  it('annuler', () => {
    expect(p('annule')).toEqual({ kind: 'cancelLast' })
    expect(p('annule ça')).toEqual({ kind: 'cancelLast' })
    expect(p('non, annule', withLast)).toEqual({ kind: 'cancelLast' })
    expect(p('non, laisse tomber', withLast)).toEqual({ kind: 'cancelLast' })
  })
  it('une nouvelle demande précédée de « non » ou « je voulais » reste une nouvelle demande', () => {
    expect(p('je voulais ajouter du lait aux courses', withLast)).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Lait'] })
    expect(p('non, ajoute du pain aux courses')).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Pain'] })
    expect(p('corrige les rappels')).toEqual({ kind: 'tidy' })
  })
  it('corrige un élément de liste ou une note', () => {
    const item: LastAction = { ...last, type: 'listItem', id: 'I1', title: 'Lait' }
    expect(p('non, dans cadeaux camille', { ...base, last: item })).toEqual({ kind: 'moveItem', itemId: 'I1', listId: 'L2' })
    const note: LastAction = { ...last, type: 'note', id: 'N2', title: 'Hôtel à Cuzco' }
    expect(p('non, dans le projet roadtrip', { ...base, last: note })).toEqual({ kind: 'moveNote', noteId: 'N2', projectId: 'P1' })
    expect(p('non c’est une tâche pour demain', { ...base, last: note })).toMatchObject({ kind: 'batch', commands: [{ kind: 'delete', target: { type: 'note', id: 'N2' } }, { kind: 'task', title: 'Hôtel à Cuzco' }] })
  })
  it('repère les mots de correction', () => {
    expect(stripCorrection('Non non, tu t’es trompé, je voulais un fil'.replace('’', "'"))).toEqual({ found: true, strong: true, rest: 'un fil' })
    expect(stripCorrection('je voulais dire demain')).toEqual({ found: true, strong: false, rest: 'demain' })
    expect(stripCorrection('appeler maman').found).toBe(false)
    expect(parseEvery('tous les 2 jours').every).toEqual({ n: 2, unit: 'day' })
    expect(parseEvery('avec rappel toutes les deux semaines').every).toEqual({ n: 2, unit: 'week' })
    expect(parseEvery('une fois par mois').every).toEqual({ n: 1, unit: 'month' })
  })
})

describe('Jarvis apprend ton langage', () => {
  it('règle dictée : liste, fil, projet', () => {
    expect(p('retiens que quand je dis bouffe c’est la liste courses')).toMatchObject({ kind: 'learn', rule: { word: 'bouffe', listId: 'L1' } })
    expect(p('Jarvis, retiens que quand je dis apprendre, c’est un fil tous les 3 jours')).toMatchObject({ kind: 'learn', rule: { word: 'apprendre', thread: true, nudgeEveryDays: 3 } })
    expect(p('souviens-toi que si je dis japon, c’est le projet roadtrip')).toMatchObject({ kind: 'learn', rule: { word: 'japon', projectId: 'P1' } })
    // Sans « quand je dis » : c'est une note
    expect(p('retiens que le code du portail est 1234')).toMatchObject({ kind: 'note', body: 'Le code du portail est 1234' })
  })
  it('les règles s’appliquent ensuite', () => {
    const ctx: Ctx = { ...base, rules: [
      { word: 'apprendre', thread: true, nudgeEveryDays: 2, at: '' },
      { word: 'bouffe', listId: 'L1', at: '' },
      { word: 'japon', projectId: 'P1', at: '' },
    ] }
    expect(p('il faut apprendre le piano', ctx)).toMatchObject({ kind: 'task', title: 'Apprendre le piano', thread: true, nudgeEveryDays: 2 })
    expect(p('ajoute du riz à la bouffe', ctx)).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Riz'] })
    expect(p('il faut réserver le bus pour le projet japon', ctx)).toMatchObject({ kind: 'task', projectId: 'P1' })
  })
})

describe('Jarvis réorganise en langage libre', () => {
  it('supprimer', () => {
    expect(p('supprime la tâche plombier')).toEqual({ kind: 'delete', target: { type: 'task', id: 'T1' } })
    expect(p('efface le lait et le pain complet des courses')).toEqual({ kind: 'batch', commands: [
      { kind: 'delete', target: { type: 'listItem', id: 'I1' } }, { kind: 'delete', target: { type: 'listItem', id: 'I2' } }] })
    expect(p('vire la note code du portail')).toEqual({ kind: 'delete', target: { type: 'note', id: 'N1' } })
    expect(p('supprime le plombier et les impôts')).toEqual({ kind: 'batch', commands: [
      { kind: 'delete', target: { type: 'task', id: 'T1' } }, { kind: 'delete', target: { type: 'task', id: 'T4' } }] })
    expect(p('supprime les doublons')).toEqual({ kind: 'tidy' })
    expect(p('enlève la relance de plombier')).toMatchObject({ kind: 'edit', patch: { followUpMin: null } })
  })
  it('transformer', () => {
    expect(p('transforme déclarer les impôts en fil continu tous les 2 jours')).toEqual({ kind: 'edit', taskId: 'T4', patch: { thread: true, nudgeEveryDays: 2 } })
    expect(p('passe trier les photos en tâche')).toEqual({ kind: 'edit', taskId: 'T3', patch: { thread: false } })
    expect(p('transforme appeler le plombier en note')).toEqual({ kind: 'toNote', taskId: 'T1' })
    expect(p('relance-moi pour trier les photos tous les 3 jours')).toEqual({ kind: 'edit', taskId: 'T3', patch: { nudgeEveryDays: 3 } })
  })
  it('déplacer', () => {
    expect(p('mets réserver le vol dans le projet roadtrip')).toEqual({ kind: 'edit', taskId: 'T2', patch: { projectId: 'P1' } })
    expect(p('range la note hôtel dans le projet roadtrip')).toEqual({ kind: 'moveNote', noteId: 'N2', projectId: 'P1' })
    expect(p('sors le plombier du projet')).toEqual({ kind: 'edit', taskId: 'T1', patch: { projectId: null } })
    expect(p('déplace le lait dans cadeaux camille')).toEqual({ kind: 'moveItem', itemId: 'I1', listId: 'L2' })
    expect(p('range appeler le plombier dans les courses')).toEqual({ kind: 'toList', taskId: 'T1', listId: 'L1' })
    // « déplace X à jeudi » reste un report
    expect(p('déplace les impôts à jeudi')).toMatchObject({ kind: 'snooze', taskId: 'T4' })
  })
})

describe('Jarvis : synonymes', () => {
  it('courses, notes, cocher, reporter, fils', () => {
    expect(p('il manque du café')).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Café'] })
    expect(p("on n'a plus de beurre ni d'œufs".replace(' ni ', ' et '))).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Beurre', 'Œufs'] })
    expect(p('mémo : le code wifi est azerty')).toMatchObject({ kind: 'note', body: 'Le code wifi est azerty' })
    expect(p('idée : une appli de recettes')).toMatchObject({ kind: 'note' })
    expect(p('Idée normale')).toBeNull()
    expect(p('j’ai bouclé déclarer les impôts')).toEqual({ kind: 'complete', taskId: 'T4' })
    expect(p('recule les impôts à lundi')).toMatchObject({ kind: 'snooze', taskId: 'T4' })
    expect(p('nouveau sujet : apprendre le finnois tous les 2 jours')).toMatchObject({ kind: 'task', title: 'Apprendre le finnois', thread: true, nudgeEveryDays: 2 })
    expect(p('il faudrait que je rappelle le garage demain')).toMatchObject({ kind: 'task', title: 'Rappelle le garage' })
    expect(p('je vais devoir renouveler mon passeport')).toMatchObject({ kind: 'task', title: 'Renouveler mon passeport' })
  })
})

describe('Jarvis : mode focus', () => {
  it('démarrer', () => {
    expect(p('focus 30 min sur les impôts')).toEqual({ kind: 'focusStart', minutes: 30, taskId: 'T4' })
    expect(p('lance une session de travail d’une heure sur le plombier')).toEqual({ kind: 'focusStart', minutes: 60, taskId: 'T1' })
    expect(p('pomodoro')).toEqual({ kind: 'focusStart', minutes: 25 })
    expect(p('mode focus 1h30')).toEqual({ kind: 'focusStart', minutes: 90 })
    expect(p('concentre-moi trois quarts d’heure sur la présentation client')).toEqual({ kind: 'focusStart', minutes: 45, title: 'La présentation client' })
    expect(p('deep work 45 minutes')).toEqual({ kind: 'focusStart', minutes: 45 })
  })
  it('arrêter et régler les apps autorisées', () => {
    expect(p('arrête le focus')).toEqual({ kind: 'focusStop' })
    expect(p('stop session')).toEqual({ kind: 'focusStop' })
    expect(p('pendant le focus, autorise WhatsApp et Spotify')).toEqual({ kind: 'focusAllow', add: ['WhatsApp', 'Spotify'], remove: [] })
    expect(p('autorise Messages pendant le focus')).toEqual({ kind: 'focusAllow', add: ['Messages'], remove: [] })
    expect(p('interdis YouTube')).toEqual({ kind: 'focusAllow', add: [], remove: ['YouTube'] })
    expect(p('pendant le focus bloque Instagram')).toEqual({ kind: 'focusAllow', add: [], remove: ['Instagram'] })
    expect(p('pendant le focus, n’autorise que Messages et Plans')).toEqual({ kind: 'focusAllow', add: ['Messages', 'Plans'], remove: [], only: true })
    // « bloque 1h demain » n'est pas une interdiction d'app
    expect(p('bloque 1h demain pour le dossier')?.kind).not.toBe('focusAllow')
  })
})
