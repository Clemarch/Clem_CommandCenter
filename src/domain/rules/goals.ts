/**
 * Objectifs et heatmap des suivis (V1.0, avancé) : règles pures.
 * - goalProgress : « 3 séances par semaine », « 12 livres par an » → fait, attendu à ce jour, en avance ou en retard ;
 * - heatmap : une case par jour sur N semaines (lundi en haut), intensité selon le nombre d'entrées ;
 * - bestDays : jours de la semaine où le suivi avance le plus.
 */
import { addDays, differenceInCalendarDays, endOfMonth, endOfWeek, endOfYear, startOfDay, startOfMonth, startOfWeek, startOfYear } from 'date-fns'
import type { ResolutionEntry } from '../../db/types'

export interface Goal { n: number; per: 'week' | 'month' | 'year' }
export interface GoalProgress { done: number; target: number; expected: number; ratio: number; status: 'done' | 'ahead' | 'onTrack' | 'behind'; daysLeft: number; label: string }

const PER: Record<Goal['per'], string> = { week: 'cette semaine', month: 'ce mois-ci', year: 'cette année' }

export function periodOf(per: Goal['per'], now: Date): { start: Date; end: Date } {
  if (per === 'week') return { start: startOfWeek(now, { weekStartsOn: 1 }), end: endOfWeek(now, { weekStartsOn: 1 }) }
  if (per === 'month') return { start: startOfMonth(now), end: endOfMonth(now) }
  return { start: startOfYear(now), end: endOfYear(now) }
}

export function goalProgress(entries: Pick<ResolutionEntry, 'at' | 'delta'>[], goal: Goal, now: Date): GoalProgress {
  const { start, end } = periodOf(goal.per, now)
  const done = entries.filter((e) => { const d = new Date(e.at); return d >= start && d <= now }).reduce((a, e) => a + e.delta, 0)
  const span = end.getTime() - start.getTime()
  const elapsed = Math.min(1, Math.max(0, (now.getTime() - start.getTime()) / span))
  const expected = Math.round(goal.n * elapsed * 10) / 10
  const daysLeft = Math.max(0, differenceInCalendarDays(end, now))
  const status: GoalProgress['status'] = done >= goal.n ? 'done' : done >= expected + 1 ? 'ahead' : done >= Math.floor(expected) ? 'onTrack' : 'behind'
  const left = Math.max(0, goal.n - done)
  const label = status === 'done' ? `Objectif atteint ${PER[goal.per]} (${done}/${goal.n})`
    : `${done}/${goal.n} ${PER[goal.per]} · ${status === 'behind' ? `en retard, il en faut ${left} en ${daysLeft + 1} j` : status === 'ahead' ? 'en avance' : 'dans les temps'}`
  return { done, target: goal.n, expected, ratio: Math.min(1, done / goal.n), status, daysLeft, label }
}

export interface HeatCell { date: Date; n: number; level: 0 | 1 | 2 | 3 | 4; future: boolean }

/** Grille colonne = semaine (lundi → dimanche), de la plus ancienne à la plus récente. */
export function heatmap(entries: Pick<ResolutionEntry, 'at' | 'delta'>[], now: Date, weeks = 26): HeatCell[][] {
  const byDay = new Map<string, number>()
  for (const e of entries) {
    const k = startOfDay(new Date(e.at)).toDateString()
    byDay.set(k, (byDay.get(k) ?? 0) + e.delta)
  }
  const max = Math.max(1, ...byDay.values())
  const first = addDays(startOfWeek(now, { weekStartsOn: 1 }), -7 * (weeks - 1))
  const cols: HeatCell[][] = []
  for (let w = 0; w < weeks; w++) {
    const col: HeatCell[] = []
    for (let d = 0; d < 7; d++) {
      const date = addDays(first, w * 7 + d)
      const n = Math.max(0, byDay.get(date.toDateString()) ?? 0)
      const level = (n === 0 ? 0 : max <= 1 ? 4 : Math.min(4, Math.ceil((n / max) * 4))) as HeatCell['level']
      col.push({ date, n, level, future: date > now })
    }
    cols.push(col)
  }
  return cols
}

const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']

/** « Tu avances surtout le samedi et le dimanche. » (sur 90 jours, au moins 5 entrées) */
export function bestDays(entries: Pick<ResolutionEntry, 'at' | 'delta'>[], now: Date): string | null {
  const from = addDays(now, -90)
  const count = Array(7).fill(0) as number[]
  let total = 0
  for (const e of entries) {
    const d = new Date(e.at)
    if (d < from || e.delta < 0) continue
    count[(d.getDay() + 6) % 7]++
    total++
  }
  if (total < 5) return null
  const top = count.map((n, i) => [n, i] as const).sort((a, b) => b[0] - a[0]).filter(([n]) => n >= total * 0.2).slice(0, 2)
  if (!top.length) return null
  return `Tu avances surtout le ${top.map(([, i]) => DAYS[i]).join(' et le ')}.`
}
