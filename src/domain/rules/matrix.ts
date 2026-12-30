import { differenceInCalendarDays, differenceInMinutes, endOfDay, addDays, startOfDay } from 'date-fns'
import type { Level, Task } from '../../db/types'

/**
 * Matrice Importance × Urgence, chacune sur 4 niveaux (0 à 3) → 16 cases.
 * Seuil « fort » = niveau 2 : il définit les 4 grands quadrants qui pilotent la relance.
 */
export const IMPORTANCE_LABELS = ['Mineure', 'Utile', 'Importante', 'Critique'] as const
export const URGENCY_LABELS = ['Pas pressé', 'Bientôt', 'Urgent', 'Immédiat'] as const

export type Quadrant = 'IU' | 'I' | 'U' | 'none'

export const isImportant = (t: Pick<Task, 'importance'>) => t.importance >= 2
export const isUrgent = (t: Pick<Task, 'urgency'>) => t.urgency >= 2

export function quadrant(t: Pick<Task, 'importance' | 'urgency'>): Quadrant {
  if (isImportant(t) && isUrgent(t)) return 'IU'
  if (isImportant(t)) return 'I'
  if (isUrgent(t)) return 'U'
  return 'none'
}

/** Pression 0 à 15 : sert au tri fin dans une section (l'importance pèse plus que l'urgence). */
export function pressure(t: Pick<Task, 'importance' | 'urgency'>): number {
  return t.importance * 3 + t.urgency * 2 + (t.importance >= 2 && t.urgency >= 2 ? 1 : 0)
}

const d = (iso?: string) => (iso ? new Date(iso) : undefined)

/**
 * Urgence calculée depuis l'échéance la plus proche (deadline, fenêtre) :
 * passée ou < 24 h → 3 · < 72 h → 2 · plus loin → 1 (une échéance n'est jamais « pas pressé »). Sans date → 0. Fenêtre ouverte → au moins 2.
 */
export function urgencyFromDates(t: Pick<Task, 'hardDeadline' | 'windowStart' | 'windowEnd'>, now: Date): Level {
  const ws = d(t.windowStart)
  const we = d(t.windowEnd)
  const candidates = [d(t.hardDeadline), ws, we].filter(Boolean) as Date[]
  if (candidates.length === 0) return 0
  const minutes = Math.min(...candidates.map((c) => differenceInMinutes(c, now)))
  // Une échéance n'est jamais « pas pressé » : au moins « Bientôt », puis l'urgence monte en s'en approchant
  let level: Level = minutes <= 24 * 60 ? 3 : minutes <= 72 * 60 ? 2 : 1
  if (ws && we && ws <= now && now <= we && level < 2) level = 2
  return level
}

/**
 * Pré-remplissage léger. Règles d'or :
 * - un champ dont la source est « user » n'est JAMAIS modifié par une règle ;
 * - l'importance n'est JAMAIS baissée automatiquement (une règle peut seulement la monter) ;
 * - une deadline obligatoire implique au moins « Importante » (2).
 */
export function applyMatrixRules<T extends Task>(t: T, now: Date): T {
  let next = t
  if (t.importanceSource === 'rule' && t.hardDeadline && t.importance < 2) {
    next = { ...next, importance: 2 }
  }
  if (t.urgencySource === 'rule' && t.kind !== 'thread') {
    const urgency = urgencyFromDates(t, now)
    if (urgency !== t.urgency) next = { ...next, urgency }
  }
  return next
}

/** Réglage manuel d'un niveau : la source devient « user ». */
export function setImportance<T extends Task>(t: T, level: Level): T {
  return { ...t, importance: level, importanceSource: 'user' }
}
export function setUrgency<T extends Task>(t: T, level: Level): T {
  return { ...t, urgency: level, urgencySource: 'user' }
}
/** Rend l'urgence au calcul automatique. */
export function resetUrgency<T extends Task>(t: T, now: Date): T {
  return applyMatrixRules({ ...t, urgencySource: 'rule' }, now)
}

/** Tap sur la pastille : 0 → 1 → 2 → 3 → 0. */
export const nextLevel = (l: Level): Level => ((l + 1) % 4) as Level

export type Section = 'now' | 'today' | 'threads' | 'soon' | 'planned' | 'threadsIdle' | 'drift' | 'hidden'

const threadEvery = (t: Task) => Math.max(1, t.nudgeEveryDays ?? 7)
/** Jours (de calendrier) depuis la dernière séance, ou depuis la création du fil. */
export const threadDays = (t: Task, now: Date): number => Math.max(0, differenceInCalendarDays(now, d(t.lastSessionAt) ?? d(t.createdAt)!))
/** Le jour où le fil passe en attente s'il n'a pas de séance d'ici là. */
export const threadDueDay = (t: Task): Date => startOfDay(addDays(d(t.lastSessionAt) ?? d(t.createdAt)!, threadEvery(t)))

/** Fil continu négligé : pas de séance depuis au moins nudgeEveryDays jours. */
export function threadIsDue(t: Task, now: Date): boolean {
  return threadDueDay(t) <= now
}

export interface ThreadGauge { task: Task; days: number; every: number; /** 0 à 1 : la part du délai déjà passée. */ fill: number; /** En attente : donc en retard. */ late: boolean; /** Reporté jusqu'à cette date. */ until?: Date }

/** Tous les fils actifs, les plus en retard sur leur rythme d'abord ; les reportés à la fin. */
export function threadGauges(tasks: Task[], now: Date): ThreadGauge[] {
  return tasks.filter((t) => t.kind === 'thread' && t.status === 'active' && !t.deletedAt).map((t) => {
    const days = threadDays(t, now)
    const every = threadEvery(t)
    const until = t.dueAt && new Date(t.dueAt) > now ? new Date(t.dueAt) : undefined
    return { task: t, days, every, fill: Math.min(1, days / every), late: !until && threadIsDue(t, now), ...(until ? { until } : {}) }
  }).sort((a, b) => Number(b.late) - Number(a.late) || Number(Boolean(a.until)) - Number(Boolean(b.until)) || b.days / b.every - a.days / a.every || a.task.createdAt.localeCompare(b.task.createdAt))
}

/** Le fil du jour : chaque jour un autre fil en attente, pour qu'aucun ne reste dans l'ombre des autres. */
export function threadOfDay(gauges: ThreadGauge[], now: Date): ThreadGauge | undefined {
  const late = gauges.filter((g) => g.late)
  return late[differenceInCalendarDays(now, new Date(2026, 0, 1)) % (late.length || 1)]
}

/**
 * Tâche critique (V0.18) : importance ET urgence au maximum, ou « Immédiat » choisi à la main.
 * Elle reste en « Maintenant » quoi qu'il arrive : même reportée à plus tard, même partie à la dérive.
 */
export function isCritical(t: Pick<Task, 'kind' | 'importance' | 'urgency' | 'urgencySource'>): boolean {
  return t.kind === 'task' && ((t.importance === 3 && t.urgency === 3) || (t.urgency === 3 && t.urgencySource === 'user'))
}

/** Combien de jours avant sa date une tâche remonte dans « Aujourd'hui » : plus elle est importante, plus on s'y prend tôt. */
export const leadDays = (t: Pick<Task, 'importance'>): number => (t.importance >= 3 ? 14 : t.importance === 2 ? 7 : 3)

/**
 * Date encore lointaine : le jour où la tâche remontera d'elle-même (`leadDays` avant l'échéance ou le début de la fenêtre).
 * Rien si elle doit déjà être visible : pas de date, date proche ou passée, fenêtre ouverte, urgence haute, ou retour choisi (`dueAt`).
 */
export function quietUntil(t: Task, now: Date): Date | undefined {
  if (t.kind === 'thread' || t.dueAt || t.urgency >= 2) return undefined
  const dates = [t.hardDeadline, t.windowStart ?? t.windowEnd].filter(Boolean).map((x) => new Date(x!).getTime())
  if (!dates.length) return undefined
  const from = startOfDay(addDays(new Date(Math.min(...dates)), -leadDays(t)))
  return from > now ? from : undefined
}

export function sectionOf(t: Task, now: Date): Section {
  if (t.deletedAt || t.status === 'done' || t.status === 'ghost') return 'hidden'
  if (isCritical(t)) return 'now'
  if (t.status === 'drift') return 'drift'
  const due = d(t.dueAt)
  const eod = endOfDay(now)
  if (t.kind === 'thread') {
    if (due && due > now) return 'threadsIdle'
    return threadIsDue(t, now) ? 'threads' : 'threadsIdle'
  }
  if (due && due > eod) return due <= addDays(eod, 7) ? 'soon' : 'planned'
  if (due && due > now) return 'today'
  // Une échéance le mois prochain n'est pas « aujourd'hui », même importante : la tâche attend son heure
  const quiet = quietUntil(t, now)
  if (quiet) return quiet <= addDays(eod, 7) ? 'soon' : 'planned'
  const q = quadrant(t)
  if (q === 'IU' || (t.urgency === 3 && t.importance >= 1)) return 'now'
  if (q !== 'none' || due || t.importance === 1 || t.urgency === 1) return 'today'
  return 'soon'
}

/** Tri à l'intérieur d'une section : pression puis échéance la plus proche. */
export function compareTasks(a: Task, b: Task): number {
  const p = pressure(b) - pressure(a)
  if (p !== 0) return p
  const ka = a.hardDeadline ?? a.windowEnd ?? a.dueAt ?? a.createdAt
  const kb = b.hardDeadline ?? b.windowEnd ?? b.dueAt ?? b.createdAt
  return ka.localeCompare(kb)
}

/** Profil de relance selon le croisement des deux niveaux (utilisé pour l'affichage et l'export vers Rappels). */
export interface NudgeProfile {
  priority: 'high' | 'medium' | 'low' | 'none'
  alarm: 'atDue' | 'daily9' | 'windowStart' | 'none'
  label: string
}

export function nudgeProfile(t: Pick<Task, 'importance' | 'urgency'>): NudgeProfile {
  const q = quadrant(t)
  if (q === 'IU') return { priority: 'high', alarm: 'atDue', label: t.importance === 3 || t.urgency === 3 ? 'Relance très insistante' : 'Relance insistante' }
  if (q === 'I') return { priority: 'medium', alarm: 'daily9', label: t.importance === 3 ? 'Relance quotidienne ferme' : 'Relance quotidienne mesurée' }
  if (q === 'U') return { priority: 'low', alarm: 'windowStart', label: 'Active pendant la fenêtre' }
  return { priority: 'none', alarm: 'none', label: t.importance + t.urgency > 0 ? 'Relance légère' : 'Sans relance' }
}
