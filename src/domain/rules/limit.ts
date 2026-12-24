import { addDays, addHours } from 'date-fns'
import type { Task } from '../../db/types'
import { relDay } from '../../lib/format'
import { atHour } from './time'

/**
 * V0.68 : la date limite (`hardDeadline`) est facultative et ne bouge jamais avec un report ;
 * la date visible de la tâche, « Quand », est `dueAt`.
 */

/** Relances avant une date limite : 9 h les deux jours d'avant et le jour même, 2 h avant, puis à l'heure dite. */
export function limitAlerts(t: Pick<Task, 'hardDeadline'>): Date[] {
  if (!t.hardDeadline) return []
  const limit = new Date(t.hardDeadline)
  const last = addHours(limit, -2)
  return [...[-2, -1, 0].map((n) => atHour(addDays(limit, n))).filter((d) => d < last), last, limit]
}

/** Les relances encore à venir. Un « Quand » choisi pour plus tard est respecté : rien ne sonne avant lui. */
export function limitAlertsAhead(t: Pick<Task, 'hardDeadline' | 'dueAt'>, now: Date): Date[] {
  const from = t.dueAt && new Date(t.dueAt) > now ? new Date(t.dueAt) : now
  return limitAlerts(t).filter((d) => d > from)
}

/** Cette date tombe-t-elle après une limite encore à venir ? */
export function isPastLimit(t: Pick<Task, 'hardDeadline'>, at: Date | string | undefined, now: Date): boolean {
  if (!t.hardDeadline || !at) return false
  const limit = new Date(t.hardDeadline)
  return limit > now && new Date(at) > limit
}

/** « après la date limite (mardi 18:00) », ou rien. Un avertissement, jamais un blocage. */
export function limitWarning(t: Pick<Task, 'hardDeadline'>, at: Date | string | undefined, now: Date): string | undefined {
  return isPastLimit(t, at, now) ? `après la date limite (${relDay(t.hardDeadline!, now)})` : undefined
}
