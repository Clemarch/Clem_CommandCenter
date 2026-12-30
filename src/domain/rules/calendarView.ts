/**
 * Vue calendrier du Cockpit (V0.18) : règles pures, testées.
 * Jour et semaine : une grille horaire où se placent les tâches à heure précise, les deadlines et les
 * événements de l'iPhone ; mois : une grille de jours. On y glisse une tâche dans un créneau libre.
 */
import { addDays, endOfDay, isSameDay, startOfDay, startOfMonth, startOfWeek } from 'date-fns'
import type { Task } from '../../db/types'
import type { CalEvent } from './dashboard'
import { focusScore } from './dashboard'
import { estimateMinutes } from './plan'
import { isCritical } from './matrix'
import { taskHasClock } from './clock'

export const SNAP_MIN = 15

export { taskHasClock }

export interface CalBlock {
  key: string
  /** Tâche ou événement. */
  id: string
  kind: 'task' | 'deadline' | 'event'
  title: string
  start: Date
  end: Date
  /** Colonne dans la journée quand des blocs se chevauchent. */
  lane: number
  lanes: number
  task?: Task
  where?: string
  calendar?: string
  /** Événement commencé la veille : son début affiché (minuit) n'est pas son vrai début. */
  sinceBefore?: boolean
}

const live = (t: Task) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')

/** Blocs d'une journée : tâches à heure précise (durée estimée), deadlines du jour, événements. */
export function blocksOfDay(tasks: Task[], events: CalEvent[], day: Date): { blocks: CalBlock[]; allDay: CalEvent[]; dated: Task[] } {
  const d0 = startOfDay(day)
  const d1 = endOfDay(day)
  const raw: Omit<CalBlock, 'lane' | 'lanes'>[] = []
  const dated: Task[] = []
  for (const t of tasks) {
    if (!live(t) || t.kind !== 'task') continue
    if (t.dueAt && isSameDay(new Date(t.dueAt), day)) {
      if (taskHasClock(t)) {
        const start = new Date(t.dueAt)
        raw.push({ key: `t:${t.id}`, id: t.id, kind: 'task', title: t.title, start, end: new Date(start.getTime() + estimateMinutes(t) * 60_000), task: t })
      } else dated.push(t)
    } else if (t.hardDeadline && isSameDay(new Date(t.hardDeadline), day)) {
      const end = new Date(t.hardDeadline)
      // Deadline de fin de journée (23 h et plus) : pas de bloc, la tâche est listée dans la journée
      if (end.getHours() >= 23) { dated.push(t); continue }
      raw.push({ key: `d:${t.id}`, id: t.id, kind: 'deadline', title: t.title, start: new Date(end.getTime() - 30 * 60_000), end, task: t })
    }
  }
  const allDay: CalEvent[] = []
  for (const e of events) {
    const start = new Date(e.start)
    const end = new Date(e.end)
    if (end <= d0 || start > d1) continue
    if (e.allDay) { allDay.push(e); continue }
    raw.push({ key: `e:${e.id}:${e.start}`, id: e.id, kind: 'event', title: e.title, start: start < d0 ? d0 : start, end: end > d1 ? d1 : end, where: e.location || undefined, calendar: e.calendar, ...(start < d0 ? { sinceBefore: true } : {}) })
  }
  return { blocks: layoutLanes(raw), allDay, dated: dated.sort((a, b) => focusScore(b, day) - focusScore(a, day)) }
}

/** Range les blocs qui se chevauchent côte à côte (chaque groupe de chevauchement partage sa largeur). */
export function layoutLanes(raw: Omit<CalBlock, 'lane' | 'lanes'>[]): CalBlock[] {
  const sorted = [...raw].sort((a, b) => a.start.getTime() - b.start.getTime() || b.end.getTime() - a.end.getTime())
  const out: CalBlock[] = []
  let group: CalBlock[] = []
  let groupEnd = 0
  const flush = () => {
    const lanes = Math.max(1, ...group.map((b) => b.lane + 1))
    for (const b of group) b.lanes = lanes
    out.push(...group)
    group = []
  }
  for (const r of sorted) {
    if (group.length && r.start.getTime() >= groupEnd) flush()
    const used = new Set(group.filter((b) => b.end.getTime() > r.start.getTime()).map((b) => b.lane))
    let lane = 0
    while (used.has(lane)) lane++
    group.push({ ...r, lane, lanes: 1 })
    groupEnd = Math.max(groupEnd, r.end.getTime())
  }
  if (group.length) flush()
  return out
}

/** La grille s'ouvre à 6 h quand rien ne se passe la nuit. */
export const GRID_START_H = 6
export const GRID_END_H = 24

/**
 * Première heure de la grille : 6 h, ou plus tôt si un bloc commence avant (V0.57).
 * Un événement de la veille qui déborde sur la matinée (vol de nuit) est coupé en haut de la grille au lieu de l'allonger.
 */
export function gridStartHour(blocks: CalBlock[]): number {
  return Math.min(GRID_START_H, ...blocks
    .filter((b) => !(b.sinceBefore && b.end.getTime() > dropAt(b.start, GRID_START_H * 60).getTime()))
    .map((b) => b.start.getHours()))
}

/** Place d'un bloc dans la grille, en pixels : il ne sort jamais ni par le haut ni par le bas (V0.57). */
export function blockBox(b: Pick<CalBlock, 'start' | 'end'>, startHour: number, ppm: number, minHeight: number): { top: number; height: number } {
  const full = (GRID_END_H - startHour) * 60 * ppm
  const from = (b.start.getHours() * 60 + b.start.getMinutes() - startHour * 60) * ppm
  const to = Math.min(full, from + (b.end.getTime() - b.start.getTime()) / 60_000 * ppm)
  const top = Math.max(0, Math.min(from, full - minHeight))
  return { top, height: Math.max(minHeight, to - top) }
}

/** Un événement touche ce jour : il y commence, ou il a commencé avant et n'est pas fini. */
export function eventOnDay(e: Pick<CalEvent, 'start' | 'end'>, day: Date): boolean {
  const start = new Date(e.start)
  const d0 = startOfDay(day)
  return isSameDay(start, day) || (start < d0 && new Date(e.end) > d0)
}

/** Les 7 jours de la semaine (lundi d'abord). */
export function weekDays(day: Date): Date[] {
  const m = startOfWeek(day, { weekStartsOn: 1 })
  return Array.from({ length: 7 }, (_, i) => addDays(m, i))
}

/** Grille du mois : semaines complètes (lundi → dimanche), 5 ou 6 lignes. */
export function monthGrid(month: Date): Date[][] {
  const first = startOfMonth(month)
  let cur = startOfWeek(first, { weekStartsOn: 1 })
  const weeks: Date[][] = []
  do {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(cur, i)))
    cur = addDays(cur, 7)
  } while (cur.getMonth() === first.getMonth())
  return weeks
}

/** Tâches d'un jour (prévues ou deadline), les plus pressantes d'abord. */
export function tasksOnDay(tasks: Task[], day: Date): Task[] {
  return tasks.filter((t) => live(t) && t.kind === 'task' && ((t.dueAt && isSameDay(new Date(t.dueAt), day)) || (t.hardDeadline && isSameDay(new Date(t.hardDeadline), day))))
    .sort((a, b) => focusScore(b, day) - focusScore(a, day))
}

/**
 * Tâches à caler : sans heure précise, prévues d'ici la fin du jour affiché (ou en retard), sans date mais
 * qui comptent, et les critiques. Ce sont elles qu'on glisse dans un créneau.
 */
export function toSchedule(tasks: Task[], day: Date, now: Date, max = 12): Task[] {
  const eod = endOfDay(day)
  return tasks.filter((t) => {
    if (!live(t) || t.kind !== 'task') return false
    if (isCritical(t)) return !taskHasClock(t) || new Date(t.dueAt!) < now
    if (t.dueAt && taskHasClock(t) && new Date(t.dueAt) >= startOfDay(now)) return false
    if (t.dueAt) return new Date(t.dueAt) <= eod
    if (t.hardDeadline) return new Date(t.hardDeadline) <= addDays(eod, 7)
    return t.importance >= 2 || t.urgency >= 2
  }).sort((a, b) => focusScore(b, now) - focusScore(a, now)).slice(0, max)
}

/** Heure de dépôt : le jour, plus les minutes depuis minuit, arrondies au quart d'heure, bornées dans la journée. */
export function dropAt(day: Date, minutes: number): Date {
  const snapped = Math.max(0, Math.min(24 * 60 - SNAP_MIN, Math.round(minutes / SNAP_MIN) * SNAP_MIN))
  const d = startOfDay(day)
  d.setMinutes(snapped)
  return d
}

/** Garde l'heure d'une tâche en changeant de jour (vue mois), 9 h par défaut. */
export function moveToDay(t: Pick<Task, 'dueAt' | 'timed'>, day: Date): { dueAt: string; timed?: boolean } {
  const d = startOfDay(day)
  if (t.dueAt && taskHasClock(t)) {
    const x = new Date(t.dueAt)
    d.setHours(x.getHours(), x.getMinutes())
    return { dueAt: d.toISOString(), timed: true }
  }
  d.setHours(9, 0)
  return { dueAt: d.toISOString() }
}

/** Premier créneau libre d'au moins `minutes` ce jour-là, entre `fromHour` et `toHour` (et après maintenant). */
export function firstFree(blocks: CalBlock[], day: Date, now: Date, minutes: number, fromHour = 8, toHour = 21): Date | null {
  let cursor = new Date(Math.max(dropAt(day, fromHour * 60).getTime(), isSameDay(day, now) ? now.getTime() : 0))
  cursor = new Date(Math.ceil(cursor.getTime() / (SNAP_MIN * 60_000)) * SNAP_MIN * 60_000)
  const end = dropAt(day, toHour * 60)
  for (const b of [...blocks].sort((a, c) => a.start.getTime() - c.start.getTime())) {
    if (b.end <= cursor) continue
    if (b.start.getTime() - cursor.getTime() >= minutes * 60_000) break
    cursor = new Date(Math.max(cursor.getTime(), b.end.getTime()))
  }
  return end.getTime() - cursor.getTime() >= minutes * 60_000 ? cursor : null
}
