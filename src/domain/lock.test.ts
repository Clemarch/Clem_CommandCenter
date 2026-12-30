import { describe, expect, it } from 'vitest'
import type { Task } from '../db/types'
import { cardTitle, lockItems } from './lock'

const at = (d: number, h = 0) => new Date(2026, 11, d, h).toISOString()
const NOW = new Date(2026, 11, 27, 15)
const task = (title: string, p: Partial<Task> = {}): Task => ({ id: title, kind: 'task', title, status: 'active', importance: 1, importanceSource: 'rule', urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p })
const now = (tasks: Task[]) => lockItems(tasks, NOW).filter((x) => !x.f).map((x) => x.t)

describe('V0.85 : écran verrouillé', () => {
  it('à faire maintenant ou en retard, les retards d’abord ; rien de ce qui est pour plus tard', () => {
    expect(now([
      task('Sans date', { importance: 2 }), task('Hier', { dueAt: at(26, 9) }), task('Ce matin', { dueAt: at(27, 9) }),
      task('Demain', { dueAt: at(28, 9) }), task('Critique reportée', { importance: 3, urgency: 3, dueAt: at(29, 9) }), task('Limite en février', { importance: 2, hardDeadline: new Date(2027, 1, 20).toISOString() }),
      task('Pas pressée', { importance: 0 }), task('Faite', { status: 'done', dueAt: at(26) }), task('Supprimée', { deletedAt: at(26), dueAt: at(26) }), task('Dérive', { status: 'drift' }),
    ])).toEqual(['Hier', 'Sans date', 'Ce matin'])
  })
  it('un fil en retard, pas un fil dans les délais ni reporté', () => {
    const th = (t: string, last: string, p: Partial<Task> = {}) => task(t, { kind: 'thread', nudgeEveryDays: 7, lastSessionAt: last, ...p })
    expect(now([th('En retard', at(15)), th('Dans les délais', at(25)), th('Reporté', at(15), { dueAt: at(29, 9) })])).toEqual(['En retard'])
  })
  it('ce qui arrive dans les 7 jours porte son heure, puis l’heure où c’est en retard', () => {
    const l = lockItems([task('Demain', { dueAt: at(28, 9) }), task('Dans un mois', { dueAt: new Date(2027, 0, 27).toISOString() }), task('Fil', { kind: 'thread', nudgeEveryDays: 7, lastSessionAt: at(23, 10) })], NOW)
    expect(l).toEqual([{ t: 'Demain', f: at(28, 9), d: at(29), i: 'Demain', c: '⚪️ Demain' }, { t: 'Fil', f: at(30), d: at(30), k: 1, i: 'Fil.s0', c: '🔁 Fil' }])
  })
})

describe('V0.88 : titres des cartes', () => {
  it('V0.96 : chaque carte commence par le signe de son type ; une alarme n’est pas une carte', () => {
    const l = lockItems([task('Payer', { importance: 2 }), task('Colis', { importance: 2, waitingOn: { who: 'Léa' } as Task['waitingOn'] }), task('Photos', { kind: 'thread', nudgeEveryDays: 7, lastSessionAt: at(15) }), task('Train', { alarm: true, dueAt: at(27, 9) })], NOW)
    expect(Object.fromEntries(l.map((x) => [x.t, x.c]))).toEqual({ Payer: '⚪️ Payer', Colis: '⏳ Colis', Photos: '🔁 Photos', Train: undefined })
  })

  it('un titre long perd ses petits mots, un titre court ne change pas', () => {
    expect(cardTitle('Réserver la rando vers les cascades de Oued Zem')).toBe('Réserver rando cascades Oued Zem')
    expect(cardTitle('Demander au Riad Ziz les 2 et 3 janvier')).toBe('Demander Riad Ziz 2 et 3 janv.')
    expect(cardTitle('Réserver la nuit du 31 décembre à Sidi Ifni')).toBe('Réserver nuit 31 déc. à Sidi Ifni')
    expect(cardTitle('Acheter du dentifrice')).toBe('Acheter du dentifrice')
  })
})
