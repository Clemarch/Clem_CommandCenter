import { addDays, addWeeks, differenceInCalendarDays, differenceInCalendarWeeks, format, startOfDay, startOfWeek } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { StreakRule } from '../../db/types'

export const STREAK_UNITS: Array<{ unit: StreakRule['unit']; one: string; many: string }> = [
  { unit: 'day', one: 'jour', many: 'jours' },
  { unit: 'week', one: 'semaine', many: 'semaines' },
  { unit: 'month', one: 'mois', many: 'mois' },
  { unit: 'year', one: 'an', many: 'ans' },
]

/** « chaque jour », « tous les 3 mois », « toutes les 2 semaines », « chaque année ». */
export function describeStreak(r: StreakRule): string {
  const u = STREAK_UNITS.find((x) => x.unit === r.unit)!
  if (r.every <= 1) return r.unit === 'week' ? 'chaque semaine' : r.unit === 'year' ? 'chaque année' : r.unit === 'month' ? 'chaque mois' : 'chaque jour'
  return `${r.unit === 'week' ? 'toutes les' : 'tous les'} ${r.every} ${u.many}`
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
  if (unit === 'day') return differenceInCalendarDays(d, EPOCH)
  if (unit === 'week') return differenceInCalendarWeeks(d, EPOCH, { weekStartsOn: 1 })
  if (unit === 'month') return (d.getFullYear() - 2000) * 12 + d.getMonth()
  return d.getFullYear() - 2000
}
function bucketStart(b: number, unit: StreakRule['unit']): Date {
  if (unit === 'day') return addDays(startOfDay(EPOCH), b)
  if (unit === 'week') return addWeeks(startOfWeek(EPOCH, { weekStartsOn: 1 }), b)
  if (unit === 'month') return new Date(2000 + Math.floor(b / 12), b % 12, 1)
  return new Date(2000 + b, 0, 1)
}

/**
 * Série 🔥 : une période (jour, semaine lundi→dimanche, mois, année) compte si son total d'entrées est positif.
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
  if (days < 300) return `avant le ${format(last, 'EEE d MMM', { locale: fr })}`
  return `avant le ${format(last, 'd MMM yyyy', { locale: fr })}`
}
