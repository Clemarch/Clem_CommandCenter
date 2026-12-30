import { describe, expect, it } from 'vitest'
import type { Task } from '../db/types'
import { taskPressure, widgetSnapshot } from './widget'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const task = (p: Partial<Task>): Task => ({ id: Math.random().toString(36), kind: 'task', title: 'x', status: 'active', importance: 1, importanceSource: 'rule', urgency: 1, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p })

describe('résumé pour le widget', () => {
  it('focus, prochains rendez-vous (tâches et calendrier), retards, Inbox', () => {
    const now = new Date(2026, 11, 7, 9, 0)
    const s = widgetSnapshot({
      tasks: [task({ title: 'Gants', dueAt: at(7, 8, 30) }), task({ title: 'Impôts', importance: 3, urgency: 3, hardDeadline: at(7, 18) }), task({ title: 'Vieux', dueAt: at(5, 10) })],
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
      projects: [{ id: 'p', name: 'Savon Linna', emoji: '🏖️', status: 'active', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9), targetDate: at(18, 0) }],
    }, now)
    expect(s.wait).toEqual([{ t: 'Attendre le devis du plombier', d: 3, p: 0 }, { t: 'Relancer la banque', d: 1, p: 0 }])
    // « Écriture », à reprendre, est déjà au focus : il n'est pas répété (V0.45)
    expect(s.focus.map((f) => f.t)).toContain('Écriture')
    expect(s.threads).toEqual([{ n: 'Sport', d: 1, due: 0, p: 0 }])
    expect(s.ends).toEqual([{ n: '🏖️ Savon Linna', d: 3, open: 1, p: 0 }])
  })

  it('V0.45 : un fil continu au focus n’est pas répété dans les fils (widget « Diaporama Oslo » en double)', () => {
    const now = new Date(2026, 11, 15, 9, 0)
    const s = widgetSnapshot({
      tasks: [task({ title: 'Diaporama Oslo', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 }), task({ title: 'Lecture', kind: 'thread', lastSessionAt: at(14, 9), nudgeEveryDays: 7 })],
      events: [], inbox: 0, resolutions: [], entries: [], projects: [],
    }, now)
    expect(s.focus.map((f) => f.t)).toContain('Diaporama Oslo')
    expect(s.threads?.map((t) => t.n)).toEqual(['Lecture'])
    const all = [...s.focus.map((f) => f.t), ...(s.threads ?? []).map((t) => t.n)]
    expect(all.filter((t) => t === 'Diaporama Oslo')).toHaveLength(1)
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

  it('V0.91 : dit ce qui est un fil continu, garde les titres entiers, et oublie une tâche faite', () => {
    const now = new Date(2026, 11, 15, 9, 0)
    const long = 'Réserver le van de Beni Mellal à Sidi Ifni pour quatre, avec les bagages'
    const input = { events: [], inbox: 0, resolutions: [], entries: [], projects: [] }
    const van = task({ title: long, dueAt: at(15, 14), timed: true })
    const diaporama = task({ title: 'Diaporama', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 })
    const s = widgetSnapshot({ ...input, tasks: [van, diaporama] }, now)
    expect(s.focus.find((f) => f.t === 'Diaporama')?.k).toBe(1)
    expect(s.focus.find((f) => f.t === long)).toBeDefined()
    expect(s.focus.find((f) => f.t === long)?.k).toBeUndefined()
    const done = widgetSnapshot({ ...input, tasks: [{ ...van, status: 'done' }, diaporama] }, now)
    expect(JSON.stringify(done)).not.toContain('Sidi Ifni')
  })
})
