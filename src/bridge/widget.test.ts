import { describe, expect, it } from 'vitest'
import type { Task } from '../db/types'
import { taskPressure, widgetSnapshot } from './widget'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const task = (p: Partial<Task>): Task => ({ id: Math.random().toString(36), kind: 'task', title: 'x', status: 'active', importance: 1, importanceSource: 'rule', urgency: 1, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p })

describe('résumé pour le widget', () => {
  it('focus, prochains rendez-vous (tâches et calendrier), retards, Inbox', () => {
    const now = new Date(2026, 11, 7, 9, 0)
    const s = widgetSnapshot({
      tasks: [task({ title: 'Lentilles', dueAt: at(7, 8, 30) }), task({ title: 'Impôts', importance: 3, urgency: 3, hardDeadline: at(7, 18) }), task({ title: 'Vieux', dueAt: at(5, 10) })],
      events: [{ id: 'e', title: 'Réunion', start: at(7, 14), end: at(7, 15) }],
      inbox: 2, resolutions: [], entries: [], projects: [],
    }, now)
    expect(s.focus.map((f) => f.t)).toContain('Impôts')
    // V0.44 : `at` (début ISO) sert au compte à rebours de l'écran verrouillé
    expect(s.next.map(({ at: _at, ...x }) => x)).toEqual([{ h: '14:00', t: 'Réunion', ev: 1, p: 0 }, { h: '18:00', t: 'Impôts', p: 1 }])
    expect(s.late).toBe(1)
    expect(s.inbox).toBe(2)
    expect(JSON.stringify(s).length).toBeLessThan(4000)
  })

  it('V0.37 : en attente, fils continus (à reprendre d’abord) et projets qui finissent', () => {
    const now = new Date(2026, 11, 15, 9, 0)
    const s = widgetSnapshot({
      tasks: [
        task({ title: 'Attendre le devis du plombier', updatedAt: at(12, 10) }),
        task({ title: 'Relancer la banque', tags: [], updatedAt: at(14, 10) }),
        task({ title: 'Valise', projectId: 'p' }),
        task({ title: 'Sport', kind: 'thread', lastSessionAt: at(14, 18), nudgeEveryDays: 7 }),
        task({ title: 'Écriture', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 7 }),
      ],
      events: [], inbox: 0, resolutions: [], entries: [],
      projects: [{ id: 'p', name: 'Hua Hin', emoji: '🏖️', status: 'active', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9), targetDate: at(18, 0) }],
    }, now)
    expect(s.wait).toEqual([{ t: 'Attendre le devis du plombier', d: 3, p: 0 }, { t: 'Relancer la banque', d: 1, p: 0 }])
    // « Écriture », à reprendre, est déjà au focus : il n'est pas répété (V0.45)
    expect(s.focus.map((f) => f.t)).toContain('Écriture')
    expect(s.threads).toEqual([{ n: 'Sport', d: 1, due: 0, p: 0 }])
    expect(s.ends).toEqual([{ n: '🏖️ Hua Hin', d: 3, open: 1, p: 0 }])
  })

  it('V0.45 : un fil continu au focus n’est pas répété dans les fils (widget « Vlog Singapour » en double)', () => {
    const now = new Date(2026, 11, 15, 9, 0)
    const s = widgetSnapshot({
      tasks: [task({ title: 'Vlog Singapour', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 }), task({ title: 'Lecture', kind: 'thread', lastSessionAt: at(14, 9), nudgeEveryDays: 7 })],
      events: [], inbox: 0, resolutions: [], entries: [], projects: [],
    }, now)
    expect(s.focus.map((f) => f.t)).toContain('Vlog Singapour')
    expect(s.threads?.map((t) => t.n)).toEqual(['Lecture'])
    const all = [...s.focus.map((f) => f.t), ...(s.threads ?? []).map((t) => t.n)]
    expect(all.filter((t) => t === 'Vlog Singapour')).toHaveLength(1)
  })

  it('V0.39.1 : pastille selon le retard et l’importance', () => {
    const now = new Date(2026, 11, 15, 9, 0)
    expect(taskPressure(task({ dueAt: at(15, 8) }), now)).toBe(0)
    expect(taskPressure(task({ dueAt: at(14, 10) }), now)).toBe(1)
    expect(taskPressure(task({ dueAt: at(14, 10), importance: 3 }), now)).toBe(2)
    expect(taskPressure(task({ dueAt: at(11, 10) }), now)).toBe(2)
    expect(taskPressure(task({ hardDeadline: at(15, 8) }), now)).toBe(2)
    expect(taskPressure(task({ snoozeCount: 3 }), now)).toBe(1)
    expect(taskPressure(task({ snoozeCount: 3, urgency: 2 }), now)).toBe(2)
  })
})
