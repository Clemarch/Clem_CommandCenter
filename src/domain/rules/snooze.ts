import { addDays, addHours } from 'date-fns'
import type { Task } from '../../db/types'
import { atHour } from './time'
import { isImportant, isUrgent, quadrant } from './matrix'

export type SnoozeKind = '+1h' | 'tomorrow' | 'later'

export const LATER_DAYS = 3
export const DRIFT_AFTER = 3
export const ASK_SPLIT_AFTER = 5

export const SNOOZE_LABEL: Record<SnoozeKind, string> = {
  '+1h': '+1h',
  tomorrow: 'Demain',
  later: 'Plus tard',
}

export function snoozeTarget(kind: SnoozeKind, now: Date, laterDays = LATER_DAYS): Date {
  switch (kind) {
    case '+1h': return addHours(now, 1)
    case 'tomorrow': return atHour(addDays(now, 1))
    case 'later': return atHour(addDays(now, laterDays))
  }
}

export interface SnoozeResult {
  task: Task
  drifted: boolean
  askSplit: boolean
}

/** Report sans culpabilité : on compte, on décale, et seules les tâches ni importantes ni urgentes dérivent. */
export function applySnooze(t: Task, kind: SnoozeKind, now: Date, laterDays = LATER_DAYS, driftAfter = DRIFT_AFTER): SnoozeResult {
  const snoozeCount = t.snoozeCount + 1
  const q = quadrant(t)
  const drifted = q === 'none' && t.kind !== 'thread' && snoozeCount >= driftAfter && t.status === 'active'
  const task: Task = {
    ...t,
    snoozeCount,
    lastSnoozedAt: now.toISOString(),
    dueAt: snoozeTarget(kind, now, laterDays).toISOString(),
    timed: kind === '+1h' ? t.timed : undefined,
    status: drifted ? 'drift' : t.status,
  }
  return { task, drifted, askSplit: q === 'I' && snoozeCount === ASK_SPLIT_AFTER }
}

/** Archivage doux : Urgent seul (pas Important) dont la fenêtre est passée. */
export function shouldGhost(t: Task, now: Date): boolean {
  if (t.status !== 'active' || t.kind === 'thread' || isImportant(t) || !isUrgent(t)) return false
  const end = t.windowEnd ?? undefined
  return Boolean(end && new Date(end) < now)
}
