/**
 * V0.50 (vague 4) : santé prise en compte (n°50), sans IA et sans compte.
 *
 * Une automatisation Raccourcis lit chaque matin l'app Santé (sommeil de la nuit, pas de la veille) et envoie
 * « Jarvis santé sommeil 6h40 pas 8432 » au Cockpit (comme le raccourci Jarvis). Le Cockpit garde 60 jours.
 * Après une nuit courte (moins de 6 h), la journée proposée est allégée : 3 blocs au plus au lieu de 5,
 * et l'accueil le dit (« Nuit courte (5 h 40) : journée allégée »).
 */
import { format, subDays } from 'date-fns'
import { stripAccents } from '../../lib/text'

export const HEALTH_KEY = 'health'
export const SHORT_NIGHT_MIN = 360
export const LIGHT_DAY_MAX = 3
const KEEP = 60

export type HealthLog = Record<string, { sleepMin?: number; steps?: number }>

const ymd = (d: Date) => format(d, 'yyyy-MM-dd')

export interface HealthInput { sleepMin?: number; sleepDay?: string; steps?: number; stepsDay?: string }

/**
 * « santé sommeil 6h40 pas 8432 », « sommeil : 6:40 », « j'ai dormi 7 h », « pas d'hier 10 234 », « 400 min de sommeil ».
 * Le sommeil va à la nuit qui finit aujourd'hui ; les pas à aujourd'hui, ou à hier si la phrase dit « hier ».
 */
export function parseHealth(raw: string, now: Date = new Date()): HealthInput | null {
  let t = stripAccents(raw.toLowerCase()).replace(/[’]/g, "'").replace(/^jarvis[\s,:]+/, '').trim()
  if (!/^(?:sante|health|sommeil|nuit|j'ai dormi|dormi|pas\b|podometre)/.test(t)) return null
  const out: HealthInput = {}
  // Les nombres de Raccourcis arrivent parfois en « 8432,0 » ou « 8 432,5 » : la partie décimale nulle est retirée
  t = t.replace(/(\d)[.,]0+\b/g, '$1')
  const sl = t.match(/(?:sommeil|nuit|dormi)\s*(?:de |:|=)?\s*(\d{1,2})\s*(?:h|:)\s*(\d{1,2})?\b/) ?? t.match(/(?:sommeil|nuit|dormi)\s*(?:de |:|=)?\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:heures?|h)\b/)
  const slMin = t.match(/(?:sommeil|nuit|dormi)\s*(?:de |:|=)?\s*(\d{2,3})\s*min/) ?? t.match(/(\d{2,3})\s*min(?:utes)? de (?:sommeil|nuit)/)
  if (slMin) out.sleepMin = +slMin[1]
  else if (sl) out.sleepMin = sl[1].includes('.') || sl[1].includes(',') ? Math.round(parseFloat(sl[1].replace(',', '.')) * 60) : +sl[1] * 60 + (sl[2] ? +sl[2] : 0)
  else {
    // Nombre seul (somme de Raccourcis) : plus de 1 000 = des secondes, 16 ou moins = des heures, sinon des minutes
    const n = t.match(/(?:sommeil|nuit|dormi)\s*(?::|=)?\s*(\d+(?:[.,]\d+)?)\s*(?:s|sec|secondes)?(?![\d])/)
    if (n) { const v = parseFloat(n[1].replace(',', '.')); out.sleepMin = Math.round(v >= 1000 ? v / 60 : v <= 16 ? v * 60 : v) }
  }
  const st = t.match(/\bpas\s*(?:d'hier|d'aujourd'hui|du jour|de la veille)?\s*(?::|=)?\s*(\d{1,3}(?:[\s.\u202f\u00a0]\d{3})+|\d{1,6})\b/) ?? t.match(/\b(\d{1,3}(?:[\s.\u202f\u00a0]\d{3})+|\d{1,6})\s*pas\b/)
  if (st) out.steps = +st[1].replace(/[\s.\u202f\u00a0]/g, '')
  if (out.sleepMin !== undefined && !(out.sleepMin >= 60 && out.sleepMin <= 16 * 60)) delete out.sleepMin
  if (out.steps !== undefined && !(out.steps >= 0 && out.steps <= 150_000)) delete out.steps
  // « pas 2 fois » n'est pas un nombre de pas : sans « santé » en tête, il en faut au moins 100
  if (out.steps !== undefined && out.steps < 100 && !/^(?:sante|health)/.test(t)) delete out.steps
  if (out.sleepMin === undefined && out.steps === undefined) return null
  if (out.sleepMin !== undefined) out.sleepDay = ymd(now)
  if (out.steps !== undefined) out.stepsDay = ymd(/\b(?:hier|veille)\b/.test(t) ? subDays(now, 1) : now)
  return out
}

/** Range une mesure dans le journal santé (60 jours). Fonction pure. */
export function mergeHealth(log: HealthLog, h: HealthInput, now: Date): HealthLog {
  const next: HealthLog = { ...log }
  if (h.sleepMin !== undefined && h.sleepDay) next[h.sleepDay] = { ...next[h.sleepDay], sleepMin: h.sleepMin }
  if (h.steps !== undefined && h.stepsDay) next[h.stepsDay] = { ...next[h.stepsDay], steps: h.steps }
  const limit = ymd(subDays(now, KEEP))
  for (const k of Object.keys(next)) if (k < limit) delete next[k]
  return next
}

/** Nuit de la veille si elle a été courte (minutes), sinon null. */
export function shortNight(log: HealthLog | undefined, now: Date): number | null {
  const m = log?.[ymd(now)]?.sleepMin
  return m !== undefined && m < SHORT_NIGHT_MIN ? m : null
}

const hm = (m: number) => `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`

export function healthSaid(h: HealthInput): string {
  return [h.sleepMin !== undefined ? `nuit de ${hm(h.sleepMin)}${h.sleepMin < SHORT_NIGHT_MIN ? ' : journée allégée' : ''}` : '', h.steps !== undefined ? `${h.steps.toLocaleString('fr-FR')} pas${h.stepsDay && h.stepsDay !== h.sleepDay && h.sleepDay ? ' (hier)' : ''}` : ''].filter(Boolean).join(', ')
}

export const shortNightLabel = (m: number) => `Nuit courte (${hm(m)}) : journée allégée, ${LIGHT_DAY_MAX} blocs au plus`
