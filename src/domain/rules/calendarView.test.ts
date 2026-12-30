import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { blockBox, blocksOfDay, dropAt, eventOnDay, firstFree, gridStartHour, layoutLanes, monthGrid, moveToDay, taskHasClock, toSchedule, weekDays } from './calendarView'

const NOW = new Date(2026, 11, 8, 10, 0) // mardi 8 déc. 2026
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
let seq = 0
const task = (p: Partial<Task> = {}): Task => ({
  id: `t${++seq}`, kind: 'task', title: 'Test', status: 'active', importance: 0, importanceSource: 'rule',
  urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p,
})

describe('vue calendrier', () => {
  it('heure précise : 9 h pile ou minuit = dans la journée, sauf si calée', () => {
    expect(taskHasClock({ dueAt: at(8, 9) })).toBe(false)
    expect(taskHasClock({ dueAt: at(8, 9), timed: true })).toBe(true)
    expect(taskHasClock({ dueAt: at(8, 0) })).toBe(false)
    expect(taskHasClock({ dueAt: at(8, 14, 30) })).toBe(true)
  })
  it('blocs du jour : tâches à l’heure, deadlines, événements ; le reste listé', () => {
    const tasks = [
      task({ title: 'Appeler', dueAt: at(8, 14) }),
      task({ title: 'Dans la journée', dueAt: at(8, 9) }),
      task({ title: 'Rendu', hardDeadline: at(8, 17) }),
      task({ title: 'Demain', dueAt: at(9, 14) }),
    ]
    const r = blocksOfDay(tasks, [{ id: 'e1', title: 'Dentiste', start: at(8, 14), end: at(8, 15) }, { id: 'e2', title: 'Férié', start: at(8, 0), end: at(9, 0), allDay: true }], NOW)
    expect(r.blocks.map((b) => b.title).sort()).toEqual(['Appeler', 'Dentiste', 'Rendu'])
    expect(r.dated.map((t) => t.title)).toEqual(['Dans la journée'])
    expect(r.allDay).toHaveLength(1)
    const appeler = r.blocks.find((b) => b.title === 'Appeler')!
    expect(appeler.lanes).toBe(2)
  })
  it('chevauchements côte à côte', () => {
    const b = (h: number, e: number) => ({ key: `${h}`, id: `${h}`, kind: 'event' as const, title: '', start: new Date(2026, 11, 8, h), end: new Date(2026, 11, 8, e) })
    const out = layoutLanes([b(9, 11), b(10, 12), b(13, 14)])
    expect(out.map((x) => [x.lane, x.lanes])).toEqual([[0, 2], [1, 2], [0, 1]])
  })
  it('grille : elle s’ouvre à 6 h, ou plus tôt si un événement commence la nuit', () => {
    const start = (...ev: Array<[string, string]>) => gridStartHour(blocksOfDay([], ev.map(([start, end], i) => ({ id: `n${i}`, title: 'x', start, end })), NOW).blocks)
    expect(start()).toBe(6)
    expect(start([at(8, 10), at(8, 11)])).toBe(6)
    expect(start([at(8, 1, 30), at(8, 2, 30)], [at(8, 2), at(8, 3)])).toBe(1)
    // Commencé la veille : montré depuis minuit s'il finit dans la nuit, coupé en haut de grille s'il finit le matin
    expect(start([at(7, 22), at(8, 2)])).toBe(0)
    expect(start([at(7, 22), at(8, 9)])).toBe(6)
  })
  it('un bloc ne sort jamais de la grille', () => {
    const box = (s: string, e: string, from = 6) => blockBox({ start: new Date(s), end: new Date(e) }, from, 1, 22)
    expect(box(at(8, 1, 30), at(8, 2, 30), 1)).toEqual({ top: 30, height: 60 })
    expect(box(at(8, 0), at(8, 9))).toEqual({ top: 0, height: 180 })
    expect(box(at(8, 23, 30), at(9, 0, 30))).toEqual({ top: 1050, height: 30 })
    expect(box(at(8, 23, 50), at(9, 0, 20))).toEqual({ top: 1058, height: 22 })
  })
  it('mois : un événement qui passe minuit compte sur ses deux jours', () => {
    const e = { start: at(8, 22), end: at(9, 2) }
    expect([7, 8, 9, 10].map((d) => eventOnDay(e, new Date(2026, 11, d)))).toEqual([false, true, true, false])
    expect(eventOnDay({ start: at(8, 22), end: at(9, 0) }, new Date(2026, 11, 9))).toBe(false)
  })
  it('semaine et mois', () => {
    expect(weekDays(NOW)[0].getDay()).toBe(1)
    const g = monthGrid(NOW)
    expect(g[0][0].getDay()).toBe(1)
    expect(g.flat().some((d) => d.getDate() === 31 && d.getMonth() === 11)).toBe(true)
  })
  it('dépôt arrondi au quart d’heure, changement de jour qui garde l’heure', () => {
    expect(dropAt(NOW, 14 * 60 + 7).getMinutes()).toBe(0)
    expect(dropAt(NOW, 14 * 60 + 8).getMinutes()).toBe(15)
    expect(moveToDay({ dueAt: at(8, 14, 30) }, new Date(2026, 11, 12))).toEqual({ dueAt: at(12, 14, 30), timed: true })
    expect(moveToDay({}, new Date(2026, 11, 12))).toEqual({ dueAt: at(12, 9) })
  })
  it('tâches à caler et premier créneau libre', () => {
    const crit = task({ title: 'Critique', importance: 3, urgency: 3, dueAt: at(20, 9) })
    const placed = task({ title: 'Déjà calée', dueAt: at(8, 15) })
    const list = toSchedule([crit, placed, task({ title: 'Sans date banale' }), task({ title: 'Importante', importance: 2 })], NOW, NOW)
    expect(list.map((t) => t.title)).toEqual(['Critique', 'Importante'])
    const r = blocksOfDay([placed], [{ id: 'e', title: 'Réunion', start: at(8, 10), end: at(8, 12) }], NOW)
    expect(firstFree(r.blocks, NOW, NOW, 60)?.getHours()).toBe(12)
  })
})
