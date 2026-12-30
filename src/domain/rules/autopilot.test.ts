import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import type { CalEvent } from './dashboard'
import { agendaOfDay } from './dashboard'
import { energyWindow, inEnergy, learnPace, nowPick, paceLabel, paced } from './autopilot'
import { planDay, replanConflicts } from './plan'

const NOW = new Date(2026, 11, 16, 9, 0) // mercredi 16 déc. 2026 9:00
const at = (h: number, m = 0, d = 16) => new Date(2026, 11, d, h, m)
let seq = 0
function task(p: Partial<Task> = {}): Task {
  return {
    id: `t${++seq}`, kind: 'task', title: 'Test', status: 'active', importance: 0, importanceSource: 'rule',
    urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [],
    createdAt: at(8, 0, 10).toISOString(), updatedAt: at(8, 0, 10).toISOString(), ...p,
  }
}
const ev = (title: string, h1: number, m1: number, h2: number, m2: number): CalEvent => ({ id: title, title, start: at(h1, m1).toISOString(), end: at(h2, m2).toISOString() } as CalEvent)

describe('V0.42 : durées apprises', () => {
  it('médiane réel / prévu, bornée, neutre sous 3 tâches', () => {
    expect(learnPace([{ estimate: 30, actual: 60 }, { estimate: 60, actual: 90 }])).toEqual({ factor: 1, samples: 2 })
    expect(learnPace([{ estimate: 30, actual: 45 }, { estimate: 60, actual: 90 }, { estimate: 20, actual: 40 }, { estimate: 30, actual: 33 }]).factor).toBe(1.5)
    expect(learnPace([{ estimate: 10, actual: 60 }, { estimate: 10, actual: 70 }, { estimate: 10, actual: 80 }]).factor).toBe(2)
    // Une séance de moins de 10 min ne dit rien
    expect(learnPace([{ estimate: 30, actual: 5 }, { estimate: 30, actual: 6 }, { estimate: 30, actual: 4 }]).samples).toBe(0)
  })
  it('corrige une durée aux 5 minutes et le dit en clair', () => {
    expect(paced(30, { factor: 1.5, samples: 4 })).toBe(45)
    expect(paced(20, { factor: 1.3, samples: 4 })).toBe(25)
    expect(paced(30)).toBe(30)
    expect(paceLabel(1.3)).toBe('+30 % par rapport à tes estimations')
    expect(paceLabel(0.9)).toBe('−10 % par rapport à tes estimations')
  })
})

describe('V0.42 : meilleures heures', () => {
  it('la fenêtre de 3 h la plus chargée, rien sous 8 points', () => {
    const pts = (h: number, n: number) => Array.from({ length: n }, () => ({ at: at(h, 15), weight: 1 }))
    expect(energyWindow(pts(10, 5))).toBeNull()
    const e = energyWindow([...pts(9, 3), ...pts(10, 4), ...pts(11, 3), ...pts(16, 2), ...pts(23, 9)])
    expect(e).toEqual({ start: 9, end: 12, samples: 12 })
    expect(inEnergy(at(10, 30), e)).toBe(true)
    expect(inEnergy(at(12, 0), e)).toBe(false)
  })
})

describe('V0.42 : marge autour des rendez-vous', () => {
  it('les créneaux libres gardent 10 min avant et après, l’agenda affiché ne change pas', () => {
    const events = [ev('Banque', 10, 0, 11, 0)]
    const a = agendaOfDay([], NOW, { events, slotMin: 15, bufferMin: 10 })
    expect(a.free[0].end).toEqual(at(9, 50))
    expect(a.free[1].start).toEqual(at(11, 10))
    expect(a.items[0].start).toEqual(at(10, 0))
  })
  it('le plan du jour place la tâche importante à tes meilleures heures et avec ta durée réelle', () => {
    const big = task({ title: 'Dossier banque', importance: 2, dueAt: at(9, 0).toISOString() })
    const plan = planDay([big], NOW, { events: [ev('Réunion', 9, 30, 10, 30)], buffer: 10, minutesOf: () => 90, prime: (d) => d.getHours() >= 14 && d.getHours() < 17 })
    expect(plan.blocks).toHaveLength(1)
    expect(plan.blocks[0].start).toEqual(at(14, 0))
    expect(plan.blocks[0].minutes).toBe(90)
    expect(plan.blocks[0].why).toBe('tes meilleures heures')
  })
  it('une tâche décalée par un rendez-vous garde la marge', () => {
    const t = task({ title: 'Appeler la banque', dueAt: at(10, 0).toISOString(), timed: true, durationMin: 30 })
    const moves = replanConflicts([t], [ev('Dentiste', 10, 0, 11, 0)], NOW, { buffer: 10 })
    expect(moves).toHaveLength(1)
    expect(moves[0].to).toEqual(at(11, 15))
  })
})

describe('V0.42 : que faire maintenant', () => {
  it('la tâche la plus pressante qui tient avant le prochain rendez-vous (marge comprise)', () => {
    const long = task({ title: 'Rapport', importance: 3, urgency: 3, dueAt: at(9, 0).toISOString(), durationMin: 120 })
    const short = task({ title: 'Payer la facture', importance: 1, dueAt: at(9, 0).toISOString() })
    const p = nowPick([long, short], [ev('Point équipe', 10, 0, 10, 30)], NOW)
    expect(p?.task.title).toBe('Payer la facture')
    expect(p?.free).toBe(50)
    expect(p?.before).toBe('Point équipe')
  })
  it('rien pendant un rendez-vous ni avec moins de 10 min devant soi', () => {
    const t = task({ title: 'Payer', dueAt: at(9, 0).toISOString() })
    expect(nowPick([t], [ev('Réunion', 8, 30, 9, 30)], NOW)).toBeNull()
    expect(nowPick([t], [ev('Réunion', 9, 15, 10, 0)], NOW)).toBeNull()
  })
})
