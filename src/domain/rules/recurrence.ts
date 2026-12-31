import { addDays, addMonths, addWeeks, differenceInMilliseconds, startOfDay } from 'date-fns'
import type { Recurrence, Task } from '../../db/types'
import { atHour } from './time'

function step(base: Date, unit: 'day' | 'week' | 'month', n: number): Date {
  if (unit === 'day') return addDays(base, n)
  if (unit === 'week') return addWeeks(base, n)
  // addMonths depuis la base d'origine : 31 janv. → 28/29 févr. → 31 mars (pas de dérive).
  return addMonths(base, n)
}

/**
 * Prochaine date d'une série.
 * - fixed : depuis la date prévue ; les occurrences manquées ne s'empilent pas,
 *   on saute directement à la première date future après la validation.
 * - afterCompletion : jour de validation + délai, à l'heure d'origine (9 h par défaut).
 * V1.04 : validée il y a quelques jours (cochée dans Rappels, l'app fermée), la suite ne tombe jamais avant aujourd'hui (`now`).
 */
export function nextOccurrence(rec: Recurrence, scheduled: Date | undefined, completedAt: Date, now: Date = completedAt): Date {
  const today = startOfDay(now)
  if (rec.mode === 'afterCompletion') {
    const after = step(startOfDay(completedAt), rec.unit, rec.every)
    const day = after < today ? today : after
    const h = scheduled ? scheduled.getHours() : 9
    const m = scheduled ? scheduled.getMinutes() : 0
    return atHour(day, h, m)
  }
  const base = scheduled ?? atHour(completedAt)
  let k = 1
  let next = step(base, rec.unit, rec.every * k)
  // garde-fou : 10 000 itérations max
  while ((next <= completedAt || next < today) && k < 10000) {
    k += 1
    next = step(base, rec.unit, rec.every * k)
  }
  return next
}

const shift = (iso: string | undefined, ms: number) => (iso ? new Date(new Date(iso).getTime() + ms).toISOString() : undefined)

/** Construit la prochaine occurrence (nouvel id, même seriesId). Les dates liées sont décalées d'autant. */
export function buildNextOccurrence(done: Task, completedAt: Date, newId: string, at: Date = completedAt): Task {
  if (!done.recurrence) throw new Error('Tâche non récurrente')
  const scheduled = done.scheduledAt ?? done.dueAt
  const scheduledDate = scheduled ? new Date(scheduled) : undefined
  const next = nextOccurrence(done.recurrence, scheduledDate, completedAt, at)
  const delta = differenceInMilliseconds(next, scheduledDate ?? completedAt)
  const now = completedAt.toISOString()
  return {
    id: newId,
    title: done.title,
    details: done.details,
    status: 'active',
    kind: done.kind,
    importance: done.importance,
    importanceSource: done.importanceSource,
    urgency: done.urgencySource === 'user' ? done.urgency : 0,
    urgencySource: done.urgencySource,
    projectId: done.projectId,
    tags: done.tags ?? [],
    hardDeadline: shift(done.hardDeadline, delta),
    windowStart: shift(done.windowStart, delta),
    windowEnd: shift(done.windowEnd, delta),
    dueAt: next.toISOString(),
    scheduledAt: next.toISOString(),
    snoozeCount: 0,
    recurrence: done.recurrence,
    seriesId: done.seriesId ?? done.id,
    resolutionId: done.resolutionId,
    createdAt: now,
    updatedAt: now,
  }
}

export function describeRecurrence(r: Recurrence): string {
  const unit = (u: string, n: number) =>
    u === 'day' ? (n > 1 ? 'jours' : 'jour') : u === 'week' ? (n > 1 ? 'semaines' : 'semaine') : 'mois'
  if (r.mode === 'fixed') return r.every === 1 ? `Chaque ${unit(r.unit, 1)}` : `Tous les ${r.every} ${unit(r.unit, r.every)}`
  return `+${r.every} ${unit(r.unit, r.every)} après validation`
}
