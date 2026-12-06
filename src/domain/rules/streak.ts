import { addDays, addWeeks, differenceInCalendarDays, differenceInCalendarWeeks, format, startOfDay, startOfWeek } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { StreakRule } from '../../db/types'

export const STREAK_PRESETS: Array<{ label: string; rule?: StreakRule }> = [
  { label: 'Aucune' },
  { label: 'Chaque jour', rule: { every: 1, unit: 'day' } },
  { label: 'Tous les 2 jours', rule: { every: 2, unit: 'day' } },
  { label: 'Tous les 3 jours', rule: { every: 3, unit: 'day' } },
  { label: 'Chaque semaine', rule: { every: 1, unit: 'week' } },
  { label: 'Toutes les 2 semaines', rule: { every: 2, unit: 'week' } },
]

export function describeStreak(r: StreakRule): string {
  if (r.unit === 'day') return r.every === 1 ? 'chaque jour' : `tous les ${r.every} jours`
  return r.every === 1 ? 'chaque semaine' : `toutes les ${r.every} semaines`
}

export interface StreakState {
  /** Nombre de périodes tenues d'affilée (série en cours, 0 si cassée). */
  current: number
  best: number
  /** La période en cours est déjà validée. */
  doneThisPeriod: boolean
  /** Dernier moment pour garder la série (fin de la période limite), si la série est vivante. */
  dueBy?: Date
}

const EPOCH = new Date(2000, 0, 3) // un lundi
function bucketOf(d: Date, unit: StreakRule['unit']): number {
  return unit === 'day'
    ? differenceInCalendarDays(d, EPOCH)
    : differenceInCalendarWeeks(d, EPOCH, { weekStartsOn: 1 })
}
function bucketStart(b: number, unit: StreakRule['unit']): Date {
  return unit === 'day' ? addDays(startOfDay(EPOCH), b) : addWeeks(startOfWeek(EPOCH, { weekStartsOn: 1 }), b)
}

/**
 * Série 🔥 : une période compte si son total d'entrées est positif.
 * Deux périodes comptées restent dans la même série si elles sont séparées de N périodes au plus
 * (« tous les 2 jours » : lundi puis mercredi, ça tient). La série en cours vit tant que
 * la période limite (dernière comptée + N) n'est pas finie.
 */
export function computeStreak(entries: Array<{ at: string; delta: number }>, rule: StreakRule, now: Date = new Date()): StreakState {
  const every = Math.max(1, rule.every)
  const sums = new Map<number, number>()
  for (const e of entries) {
    const b = bucketOf(new Date(e.at), rule.unit)
    sums.set(b, (sums.get(b) ?? 0) + e.delta)
  }
  const buckets = [...sums].filter(([, s]) => s > 0).map(([b]) => b).sort((x, y) => x - y)
  const nowB = bucketOf(now, rule.unit)
  let best = 0
  let run = 0
  let prev: number | undefined
  for (const b of buckets) {
    if (b > nowB) break
    run = prev !== undefined && b - prev <= every ? run + 1 : 1
    best = Math.max(best, run)
    prev = b
  }
  const alive = prev !== undefined && nowB - prev <= every
  const current = alive ? run : 0
  return {
    current,
    best,
    doneThisPeriod: prev === nowB,
    dueBy: alive ? bucketStart(prev! + every + 1, rule.unit) : undefined,
  }
}

/** « avant ce soir », « avant mercredi », « avant dim. 14 déc. » */
export function dueLabel(due: Date, now: Date = new Date()): string {
  const last = new Date(due.getTime() - 1)
  const days = differenceInCalendarDays(last, now)
  if (days <= 0) return 'avant ce soir'
  if (days === 1) return 'avant demain soir'
  if (days < 7) return `avant ${format(last, 'EEEE', { locale: fr })} soir`
  return `avant le ${format(last, 'EEE d MMM', { locale: fr })}`
}
