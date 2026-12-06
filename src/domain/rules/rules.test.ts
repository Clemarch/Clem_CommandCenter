import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { applyMatrixRules, quadrant, sectionOf, toggleImportant } from './matrix'
import { applySnooze, shouldGhost, snoozeTarget } from './snooze'
import { nextOccurrence, buildNextOccurrence } from './recurrence'
import { computeLinks } from './linking'
import { suggestTriage } from './inboxRules'

const NOW = new Date(2026, 11, 6, 10, 0) // 6 déc. 2026 10:00 locale

function task(p: Partial<Task> = {}): Task {
  return {
    id: 't1', title: 'Test', status: 'active', important: false, importantSource: 'rule',
    urgent: false, urgentSource: 'rule', snoozeCount: 0,
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), ...p,
  }
}

describe('matrice Important × Urgent', () => {
  it('pré-coche Important quand une deadline obligatoire existe', () => {
    const t = applyMatrixRules(task({ hardDeadline: new Date(2026, 11, 20).toISOString() }), NOW)
    expect(t.important).toBe(true)
    expect(t.urgent).toBe(false)
  })
  it('pré-coche Urgent si la deadline est dans les 48 h', () => {
    const t = applyMatrixRules(task({ hardDeadline: new Date(2026, 11, 7, 18).toISOString() }), NOW)
    expect(quadrant(t)).toBe('IU')
  })
  it('ne retire JAMAIS Important posé par l’utilisateur', () => {
    const t = toggleImportant(task())
    expect(t.important).toBe(true)
    expect(t.importantSource).toBe('user')
    const after = applyMatrixRules(t, NOW)
    expect(after.important).toBe(true)
  })
  it('ne touche pas Urgent posé par l’utilisateur', () => {
    const t = task({ urgent: true, urgentSource: 'user' })
    expect(applyMatrixRules(t, NOW).urgent).toBe(true)
  })
  it('range les tâches dans les bonnes sections', () => {
    expect(sectionOf(task({ important: true, urgent: true }), NOW)).toBe('now')
    expect(sectionOf(task({ important: true }), NOW)).toBe('today')
    expect(sectionOf(task(), NOW)).toBe('soon')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 6, 15).toISOString() }), NOW)).toBe('today')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 8).toISOString() }), NOW)).toBe('soon')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 30).toISOString() }), NOW)).toBe('planned')
    expect(sectionOf(task({ status: 'drift' }), NOW)).toBe('drift')
    expect(sectionOf(task({ status: 'ghost' }), NOW)).toBe('hidden')
  })
})

describe('reports', () => {
  it('calcule +1h, Demain 9 h, Plus tard (J+3 9 h)', () => {
    expect(snoozeTarget('+1h', NOW).getHours()).toBe(11)
    const tom = snoozeTarget('tomorrow', NOW)
    expect([tom.getDate(), tom.getHours()]).toEqual([7, 9])
    const later = snoozeTarget('later', NOW)
    expect([later.getDate(), later.getHours()]).toEqual([9, 9])
  })
  it('compte les reports et fait dériver une tâche ni importante ni urgente au 3e', () => {
    let t = task()
    for (let i = 0; i < 2; i++) t = applySnooze(t, 'tomorrow', NOW).task
    expect(t.status).toBe('active')
    const r = applySnooze(t, 'tomorrow', NOW)
    expect(r.task.snoozeCount).toBe(3)
    expect(r.drifted).toBe(true)
    expect(r.task.status).toBe('drift')
  })
  it('une tâche importante ne dérive jamais, et propose de la découper au 5e report', () => {
    let t = task({ important: true, importantSource: 'user' })
    let ask = false
    for (let i = 0; i < 5; i++) { const r = applySnooze(t, '+1h', NOW); t = r.task; ask = r.askSplit }
    expect(t.status).toBe('active')
    expect(ask).toBe(true)
  })
  it('archive en douceur une tâche seulement urgente dont la fenêtre est passée', () => {
    const t = task({ urgent: true, windowEnd: new Date(2026, 11, 5).toISOString() })
    expect(shouldGhost(t, NOW)).toBe(true)
    expect(shouldGhost({ ...t, important: true }, NOW)).toBe(false)
  })
})

describe('récurrences', () => {
  it('fixe : saute les occurrences manquées sans les empiler', () => {
    const scheduled = new Date(2026, 11, 1, 9)
    const next = nextOccurrence({ mode: 'fixed', every: 1, unit: 'day' }, scheduled, NOW)
    expect([next.getDate(), next.getHours()]).toEqual([7, 9])
  })
  it('fixe mensuel : le 31 tombe au dernier jour du mois sans dériver', () => {
    const jan31 = new Date(2027, 0, 31, 9)
    const feb = nextOccurrence({ mode: 'fixed', every: 1, unit: 'month' }, jan31, new Date(2027, 0, 31, 12))
    expect([feb.getMonth(), feb.getDate()]).toEqual([1, 28])
    const mar = nextOccurrence({ mode: 'fixed', every: 1, unit: 'month' }, jan31, new Date(2027, 1, 28, 12))
    expect([mar.getMonth(), mar.getDate()]).toEqual([2, 31])
  })
  it('après validation : date réelle + délai, à l’heure d’origine', () => {
    const next = nextOccurrence({ mode: 'afterCompletion', every: 2, unit: 'week' }, new Date(2026, 10, 1, 18, 30), NOW)
    expect([next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()]).toEqual([11, 20, 18, 30])
  })
  it('construit l’occurrence suivante avec le même seriesId et un compteur remis à zéro', () => {
    const t = task({ recurrence: { mode: 'afterCompletion', every: 3, unit: 'day' }, seriesId: 's1', snoozeCount: 4, dueAt: new Date(2026, 11, 5, 9).toISOString() })
    const n = buildNextOccurrence(t, NOW, 'n1')
    expect(n.seriesId).toBe('s1')
    expect(n.snoozeCount).toBe(0)
    expect(new Date(n.dueAt!).getDate()).toBe(9)
  })
})

describe('auto-liaison des notes', () => {
  it('relie par mention exacte et par similarité', () => {
    const links = computeLinks(
      { type: 'note', id: 'n1', name: 'Idées vacances', text: 'Partir en Bretagne, randonnée côtière et escalade près de Crozon.' },
      [
        { type: 'note', id: 'n2', name: 'Escalade', text: 'Les falaises de Crozon pour grimper en escalade.' },
        { type: 'note', id: 'n3', name: 'Recette', text: 'Tarte aux pommes et cannelle.' },
        { type: 'resolution', id: 'r1', name: 'Sport', text: 'Course, escalade' },
      ],
    )
    const ids = links.map((l) => l.toId)
    expect(ids).toContain('n2')
    expect(ids).not.toContain('n3')
  })
})

describe('suggestions d’Inbox', () => {
  const ctx = {
    lists: [{ id: 'L1', slug: 'courses', name: 'Courses' }, { id: 'L2', slug: 'cadeaux', name: 'Cadeaux' }, { id: 'L3', slug: 'inoushka', name: 'Inoushka' }],
    resolutions: [{ id: 'R1', slug: 'sport', name: 'Sport' }, { id: 'R2', slug: 'lecture', name: 'Lecture' }, { id: 'R3', slug: 'culture', name: 'Culture' }, { id: 'R4', slug: 'liens-proches', name: 'Liens & Proches' }],
  }
  it.each([
    ['Acheter du lait', 'list', 'L1'],
    ['idée cadeau pour maman', 'list', 'L2'],
    ['Croquettes Inoushka', 'list', 'L3'],
    ['Escalade ce soir 2h', 'resolution', 'R1'],
    ['Vu Anora au cinéma', 'resolution', 'R3'],
    ['Appeler le garagiste', 'task', undefined],
    ['Appelé Julie hier soir', 'resolution', 'R4'],
  ])('« %s » → %s', (text, target, ref) => {
    const s = suggestTriage({ kind: 'text', text }, ctx)
    expect(s.target).toBe(target)
    expect(s.refId).toBe(ref)
  })
  it('un lien seul → note', () => {
    expect(suggestTriage({ kind: 'link', text: 'https://exemple.fr/article', url: 'https://exemple.fr/article' }, ctx).target).toBe('note')
  })
})
