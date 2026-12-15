/**
 * Autopilote (V0.42) : ce que Jarvis apprend de ton rythme, sans IA (0 €).
 * - learnPace : tes durées réelles face aux estimations (séances de focus sur des tâches finies) ;
 * - energyWindow : tes 3 heures d'affilée les plus productives (tâches importantes cochées, minutes de focus) ;
 * - nowPick : la meilleure tâche qui tient dans le temps libre avant le prochain rendez-vous.
 */
import { endOfDay, isSameDay } from 'date-fns'
import type { Task } from '../../db/types'
import { focusOfDay, type CalEvent } from './dashboard'
import { estimateMinutes } from './plan'

/** Marge gardée avant et après chaque rendez-vous (trajet, imprévu, souffle). */
export const BUFFER_MIN = 10

export interface Pace { factor: number; samples: number }
export const NEUTRAL_PACE: Pace = { factor: 1, samples: 0 }
const PACE_MIN_SAMPLES = 3

/** Rapport médian temps réel / temps prévu, borné (0,75 à 2) et arrondi à 0,05 ; neutre sous 3 tâches mesurées. */
export function learnPace(samples: Array<{ estimate: number; actual: number }>): Pace {
  const ratios = samples.filter((s) => s.estimate >= 5 && s.actual >= 10).map((s) => s.actual / s.estimate).sort((a, b) => a - b)
  if (ratios.length < PACE_MIN_SAMPLES) return { factor: 1, samples: ratios.length }
  const mid = ratios.length / 2
  const median = ratios.length % 2 ? ratios[Math.floor(mid)] : (ratios[mid - 1] + ratios[mid]) / 2
  const factor = Math.round(Math.min(2, Math.max(0.75, median)) * 20) / 20
  return { factor, samples: ratios.length }
}

/** « +30 % » quand tu mets 30 % de plus que prévu, « −10 % » quand tu vas plus vite. */
export const paceLabel = (factor: number) => (factor === 1 ? 'pile dans tes estimations' : `${factor > 1 ? '+' : '−'}${Math.round(Math.abs(factor - 1) * 100)} % par rapport à tes estimations`)

/** Une durée corrigée par ton rythme, arrondie à 5 minutes (de 5 min à 10 h). */
export const paced = (minutes: number, pace: Pace = NEUTRAL_PACE) => Math.min(600, Math.max(5, Math.round((minutes * pace.factor) / 5) * 5))

export interface Energy { start: number; end: number; samples: number }
const ENERGY_MIN_SAMPLES = 8

/**
 * Tes meilleures heures : chaque point pèse (une tâche importante cochée = 1, une heure de focus = 2),
 * la fenêtre de 3 heures d'affilée la plus chargée l'emporte. Null tant qu'il y a moins de 8 points.
 */
export function energyWindow(points: Array<{ at: Date; weight: number }>, opts: { from?: number; to?: number; span?: number } = {}): Energy | null {
  const { from = 7, to = 21, span = 3 } = opts
  const byHour = new Array<number>(24).fill(0)
  let n = 0
  for (const p of points) {
    const h = p.at.getHours()
    if (h < from || h >= to || p.weight <= 0) continue
    byHour[h] += p.weight
    n++
  }
  if (n < ENERGY_MIN_SAMPLES) return null
  let best = from, bestSum = -1
  for (let h = from; h + span <= to; h++) {
    const sum = byHour.slice(h, h + span).reduce((a, b) => a + b, 0)
    if (sum > bestSum) { best = h; bestSum = sum }
  }
  return { start: best, end: best + span, samples: n }
}

export const inEnergy = (d: Date, e: Energy | null | undefined) => Boolean(e && d.getHours() >= e.start && d.getHours() < e.end)
export const energyLabel = (e: Energy) => `${e.start} h – ${e.end} h`

export interface NowPick { task: Task; minutes: number; free: number; until: Date; before?: string }

/**
 * « Que faire maintenant » : le temps libre jusqu'au prochain rendez-vous (moins la marge), puis la tâche
 * la plus pressante dont la durée corrigée y tient. Null pendant un rendez-vous ou s'il reste moins de 10 min.
 */
export function nowPick(tasks: Task[], events: CalEvent[], now: Date, pace: Pace = NEUTRAL_PACE, opts: { endHour?: number; buffer?: number } = {}): NowPick | null {
  const { endHour = 20, buffer = BUFFER_MIN } = opts
  const timed = events.filter((e) => !e.allDay && isSameDay(new Date(e.start), now))
  if (timed.some((e) => new Date(e.start) <= now && new Date(e.end) > now)) return null
  const next = timed.filter((e) => new Date(e.start) > now).sort((a, b) => a.start.localeCompare(b.start))[0]
  const close = new Date(Math.min(endOfDay(now).getTime(), new Date(now.getFullYear(), now.getMonth(), now.getDate(), endHour).getTime()))
  const until = next ? new Date(new Date(next.start).getTime() - buffer * 60_000) : close
  const free = Math.floor((until.getTime() - now.getTime()) / 60_000)
  if (free < 10) return null
  const live = tasks.filter((t) => t.status === 'active' || t.status === 'drift')
  for (const t of focusOfDay(live, now, 60)) {
    const minutes = paced(estimateMinutes(t), pace)
    if (minutes <= free) return { task: t, minutes, free, until, ...(next ? { before: next.title } : {}) }
  }
  return null
}
