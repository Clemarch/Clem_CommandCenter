import { describe, expect, it } from 'vitest'
import type { Project, Resolution, ResolutionEntry, Task } from '../../db/types'
import { activeProjects, agendaOfDay, dayPart, dayReview, focusOfDay, introLines, leftForToday, radar, streakCards } from './dashboard'
import { planDay } from './plan'

const NOW = new Date(2026, 11, 7, 10, 0) // lundi 7 déc. 2026 10:00
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
let seq = 0
function task(p: Partial<Task> = {}): Task {
  return {
    id: `t${++seq}`, kind: 'task', title: 'Test', status: 'active', importance: 0, importanceSource: 'rule',
    urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [],
    createdAt: at(1, 9), updatedAt: at(1, 9), ...p,
  }
}
const project = (p: Partial<Project> = {}): Project => ({ id: 'p1', name: 'Roadtrip Asie', status: 'active', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9), ...p })
const res = (p: Partial<Resolution> = {}): Resolution => ({ id: 'r1', name: 'Sport', slug: 'sport', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9), ...p })

describe('moment de la journée', () => {
  it('matin, journée, soir', () => {
    expect(dayPart(new Date(2026, 11, 7, 7))).toBe('morning')
    expect(dayPart(new Date(2026, 11, 7, 14))).toBe('day')
    expect(dayPart(new Date(2026, 11, 7, 21))).toBe('evening')
    expect(dayPart(new Date(2026, 11, 7, 1))).toBe('evening')
  })
})

describe('focus du jour', () => {
  it('trois tâches au plus, les plus pressantes, un seul fil, rien de futur', () => {
    const tasks = [
      task({ title: 'Impôts', importance: 3, urgency: 3, hardDeadline: at(8, 18) }),
      task({ title: 'Plombier', importance: 2, dueAt: at(7, 9) }),
      task({ title: 'Petit truc', importance: 1, dueAt: at(7, 9) }),
      task({ title: 'Plus tard', importance: 3, dueAt: at(20, 9) }),
      task({ title: 'Photos', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 }),
      task({ title: 'Album', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 }),
      task({ title: 'Fait', status: 'done', importance: 3 }),
    ]
    const f = focusOfDay(tasks, NOW)
    expect(f).toHaveLength(3)
    expect(f[0].title).toBe('Impôts')
    expect(f.map((t) => t.title)).not.toContain('Plus tard')
    expect(f.filter((t) => t.kind === 'thread').length).toBeLessThanOrEqual(1)
  })
})

describe('échéance lointaine', () => {
  it('ni dans les tâches du jour, ni dans le plan de la journée', () => {
    const far = task({ id: 'far', importance: 2, urgency: 1, hardDeadline: new Date(2027, 0, 31, 12).toISOString() })
    const near = task({ id: 'near', importance: 2, urgency: 1, hardDeadline: new Date(2026, 11, 12, 12).toISOString() })
    expect(focusOfDay([far, near], NOW, 10).map((t) => t.id)).toEqual(['near'])
    expect(planDay([far, near], NOW).blocks.map((b) => b.taskId)).toEqual(['near'])
  })
})

describe('agenda du jour', () => {
  it('heures précises seulement, créneaux libres d’au moins 1 h jusqu’à 20 h', () => {
    const tasks = [
      task({ title: 'RDV dentiste', dueAt: at(7, 11, 30) }),
      task({ title: 'Sans heure', dueAt: at(7, 9) }),
      task({ title: 'Appel', dueAt: at(7, 16) }),
      task({ title: 'Deadline', hardDeadline: at(7, 18) }),
      task({ title: 'Demain', dueAt: at(8, 10) }),
    ]
    const a = agendaOfDay(tasks, NOW)
    expect(a.items.map((i) => i.title)).toEqual(['RDV dentiste', 'Appel', 'Deadline'])
    // 10:00 → 11:30 libre (90 min), 12:00 → 16:00, 16:30 → 17:30, 18:00 → 20:00
    expect(a.free.map((f) => [new Date(f.start).getHours(), f.minutes])).toEqual([[10, 90], [12, 240], [16, 60], [18, 120]])
  })
  it('le soir, plus de créneau', () => {
    expect(agendaOfDay([], new Date(2026, 11, 7, 19, 30)).free).toEqual([])
  })
})

describe('radar', () => {
  it('deadline proche en alerte, fil oublié, projet figé, série en danger, Inbox ancienne', () => {
    const tasks = [
      task({ id: 'imp', title: 'Impôts', hardDeadline: at(8, 9) }),
      task({ id: 'photos', title: 'Photos', kind: 'thread', lastSessionAt: at(1, 9), nudgeEveryDays: 3 }),
      task({ id: 'old', title: 'Vieille', projectId: 'p1', updatedAt: at(1, 9) }),
    ]
    const entries: ResolutionEntry[] = [5, 6].map((d) => ({ id: `e${d}`, resolutionId: 'r1', at: at(d, 18), delta: 1 }))
    const r = radar({
      tasks, projects: [project({ updatedAt: new Date(2026, 10, 1).toISOString() })],
      resolutions: [res({ streak: { every: 1, unit: 'day' } })], entries, inboxOldest: at(2, 9), now: NOW,
    })
    expect(r[0]).toMatchObject({ key: 'dl:imp', tone: 'alert' })
    expect(r.map((x) => x.key)).toEqual(expect.arrayContaining(['thr:photos', 'stk:r1', 'inbox']))
    expect(r.find((x) => x.key === 'thr:photos')!.detail).toBe('en retard, 6 j sans séance')
    expect(r.some((x) => x.key === 'prj:p1')).toBe(false) // une tâche touchée il y a 6 jours
  })
  it('projet figé depuis 14 jours', () => {
    const r = radar({ tasks: [], projects: [project({ updatedAt: new Date(2026, 10, 1).toISOString() })], resolutions: [], entries: [], now: NOW })
    expect(r[0].detail).toBe('projet figé depuis 36 j')
  })
})

describe('projets, suivis, bilan', () => {
  it('progression et prochaine action', () => {
    const tasks = [
      task({ projectId: 'p1', status: 'done' }),
      task({ projectId: 'p1', title: 'Réserver le vol', importance: 2 }),
      task({ projectId: 'p1', title: 'Valise' }),
    ]
    const [c] = activeProjects([project({ stages: [{ id: 's', name: 'Thaïlande', start: at(5, 0), end: at(10, 0) }] })], tasks, NOW)
    expect(c).toMatchObject({ total: 3, done: 1, stage: 'Thaïlande' })
    expect(c.next?.title).toBe('Réserver le vol')
  })
  it('séries et +1 du jour', () => {
    const entries: ResolutionEntry[] = [{ id: 'a', resolutionId: 'r1', at: at(6, 9), delta: 1 }, { id: 'b', resolutionId: 'r1', at: at(7, 8), delta: 1 }]
    const [c] = streakCards([res({ streak: { every: 1, unit: 'day' } })], entries, NOW)
    expect(c.state?.current).toBe(2)
    expect(c.today).toBe(1)
  })
  it('bilan du soir et « tout reporter à demain »', () => {
    const evening = new Date(2026, 11, 7, 20)
    const tasks = [
      task({ title: 'Faite', status: 'done', completedAt: at(7, 15) }),
      task({ title: 'Reste', dueAt: at(7, 9) }),
      task({ title: 'En retard', dueAt: at(5, 9) }),
      task({ title: 'Deadline ce soir', dueAt: at(7, 9), hardDeadline: at(7, 23) }),
      task({ title: 'Demain', dueAt: at(8, 9) }),
      task({ title: 'Fil', kind: 'thread', dueAt: at(7, 9) }),
    ]
    expect(leftForToday(tasks, evening).map((t) => t.title)).toEqual(['Reste', 'En retard'])
    const review = dayReview(tasks, [res()], [{ id: 'e', resolutionId: 'r1', at: at(7, 12), delta: 1 }], evening)
    expect(review.done).toHaveLength(1)
    expect(review.progressed).toEqual(['Sport'])
    expect(introLines({ part: 'evening', focus: [], agenda: agendaOfDay([], evening), review, now: evening }).map((l) => `${l.when} : ${l.text}`))
      .toEqual(['Fait : 1 tâche, Sport', 'Reste : 2 tâches'])
  })
  it('V0.61 introduction : le moment, la suite, puis deux tâches au plus, chacune avec son échéance', () => {
    const now = new Date(2026, 11, 23, 15, 48)
    const iso = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString()
    const events = [
      { id: 'e1', title: 'Le Doi Inthanon, toit de la Thaïlande', start: iso(23, 7), end: iso(23, 18), program: 'fixed' as const },
      { id: 'e2', title: 'Massage', start: iso(23, 19, 30), end: iso(23, 22, 30) },
    ]
    const focus = [
      task({ id: 'bus', title: 'Réserver le bus Green Bus du 24', hardDeadline: iso(22, 12) }),
      task({ id: 'car', title: 'Réserver la voiture', hardDeadline: iso(23, 20) }),
      task({ id: 'x', title: 'Troisième' }),
    ]
    const lines = introLines({ part: 'day', focus, agenda: agendaOfDay(focus, now, { events }), review: dayReview(focus, [], [], now), now })
    expect(lines.map((l) => [l.when, l.text, !!l.late, l.taskId])).toEqual([
      ['Jusqu’à 18h', 'Le Doi Inthanon', false, undefined],
      ['À 19h30', 'Massage', false, undefined],
      ['En retard', 'Réserver le bus Green Bus du 24', true, 'bus'],
      ['Avant 20h', 'Réserver la voiture', false, 'car'],
    ])
  })
  it('V0.61 introduction : une tâche déjà à l’agenda n’est pas répétée, une journée vide ne donne rien', () => {
    const t = task({ id: 'a', title: 'Appeler', dueAt: at(7, 15) })
    const review = dayReview([], [], [], NOW)
    expect(introLines({ part: 'morning', focus: [t], agenda: agendaOfDay([t], NOW), review, now: NOW }).map((l) => l.when)).toEqual(['À 15h'])
    expect(introLines({ part: 'morning', focus: [], agenda: agendaOfDay([], NOW), review, now: NOW })).toEqual([])
  })
  it('après minuit, « tout reporter » ne touche pas aux tâches du matin qui vient', () => {
    const night = new Date(2026, 11, 7, 1, 30)
    const tasks = [task({ title: 'Lentilles', dueAt: at(7, 8, 30) }), task({ title: 'Hier soir', dueAt: at(6, 20) })]
    expect(leftForToday(tasks, night).map((t) => t.title)).toEqual(['Hier soir'])
  })
})

describe('tâche critique (V0.18)', () => {
  it('importance et urgence au max : affichée même reportée à plus tard ou à la dérive', () => {
    const later = task({ title: 'Critique reportée', importance: 3, urgency: 3, urgencySource: 'user', importanceSource: 'user', dueAt: at(20, 9) })
    const drift = task({ title: 'Critique à la dérive', importance: 3, urgency: 3, status: 'drift' })
    const immediate = task({ title: 'Immédiat choisi', importance: 1, urgency: 3, urgencySource: 'user', dueAt: at(9, 9) })
    const f = focusOfDay([task({ title: 'Banal', importance: 2, dueAt: at(7, 9) }), later, drift, immediate], NOW, 10)
    expect(f.map((t) => t.title)).toEqual(expect.arrayContaining(['Critique reportée', 'Critique à la dérive', 'Immédiat choisi']))
    expect(f[f.length - 1].title).toBe('Banal')
  })
})
