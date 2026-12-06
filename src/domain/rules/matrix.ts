import { differenceInMinutes, endOfDay, addDays } from 'date-fns'
import type { Task } from '../../db/types'

export type Quadrant = 'IU' | 'I' | 'U' | 'none'

export const URGENT_HORIZON_HOURS = 48

export function quadrant(t: Pick<Task, 'important' | 'urgent'>): Quadrant {
  if (t.important && t.urgent) return 'IU'
  if (t.important) return 'I'
  if (t.urgent) return 'U'
  return 'none'
}

const d = (iso?: string) => (iso ? new Date(iso) : undefined)

/** Vrai si une échéance ou une fenêtre tombe dans les 48 h (ou est déjà ouverte / passée). */
export function isInUrgentHorizon(t: Pick<Task, 'hardDeadline' | 'windowStart' | 'windowEnd'>, now: Date): boolean {
  const limit = URGENT_HORIZON_HOURS * 60
  const candidates = [d(t.hardDeadline), d(t.windowStart), d(t.windowEnd)].filter(Boolean) as Date[]
  if (candidates.length === 0) return false
  return candidates.some((c) => differenceInMinutes(c, now) <= limit)
}

/**
 * Pré-remplissage léger. Règle d'or : un champ dont la source est « user »
 * n'est JAMAIS modifié par une règle. En particulier Important posé par
 * l'utilisateur n'est jamais retiré.
 */
export function applyMatrixRules<T extends Task>(t: T, now: Date): T {
  let next = t
  if (t.importantSource === 'rule') {
    const important = Boolean(t.hardDeadline) || t.important
    if (important !== t.important) next = { ...next, important }
  }
  if (t.urgentSource === 'rule') {
    const urgent = isInUrgentHorizon(t, now)
    if (urgent !== t.urgent) next = { ...next, urgent }
  }
  return next
}

/** Bascule manuelle (toggle 1 tap) : la source devient « user ». */
export function toggleImportant<T extends Task>(t: T): T {
  return { ...t, important: !t.important, importantSource: 'user' }
}
export function toggleUrgent<T extends Task>(t: T): T {
  return { ...t, urgent: !t.urgent, urgentSource: 'user' }
}

export type Section = 'now' | 'today' | 'soon' | 'planned' | 'drift' | 'hidden'

export function sectionOf(t: Task, now: Date): Section {
  if (t.deletedAt || t.status === 'done' || t.status === 'ghost') return 'hidden'
  if (t.status === 'drift') return 'drift'
  const due = d(t.dueAt)
  const eod = endOfDay(now)
  if (due && due > eod) return due <= addDays(eod, 7) ? 'soon' : 'planned'
  if (due && due > now) return 'today'
  const q = quadrant(t)
  if (q === 'IU') return 'now'
  if (q !== 'none' || due) return 'today'
  return 'soon'
}

const QUADRANT_WEIGHT: Record<Quadrant, number> = { IU: 0, I: 1, U: 2, none: 3 }

/** Tri à l'intérieur d'une section : quadrant puis échéance la plus proche. */
export function compareTasks(a: Task, b: Task): number {
  const q = QUADRANT_WEIGHT[quadrant(a)] - QUADRANT_WEIGHT[quadrant(b)]
  if (q !== 0) return q
  const ka = a.hardDeadline ?? a.windowEnd ?? a.dueAt ?? a.createdAt
  const kb = b.hardDeadline ?? b.windowEnd ?? b.dueAt ?? b.createdAt
  return ka.localeCompare(kb)
}

/** Profil de relance par quadrant (utilisé pour l'export vers Rappels). */
export interface NudgeProfile {
  priority: 'high' | 'medium' | 'low' | 'none'
  alarm: 'atDue' | 'daily9' | 'windowStart' | 'none'
  label: string
}

export function nudgeProfile(q: Quadrant): NudgeProfile {
  switch (q) {
    case 'IU': return { priority: 'high', alarm: 'atDue', label: 'Relance insistante' }
    case 'I': return { priority: 'medium', alarm: 'daily9', label: 'Relance quotidienne mesurée' }
    case 'U': return { priority: 'low', alarm: 'windowStart', label: 'Active pendant la fenêtre' }
    default: return { priority: 'none', alarm: 'none', label: 'Sans relance' }
  }
}
