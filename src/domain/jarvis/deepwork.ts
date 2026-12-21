/**
 * Protection du Deep Work (V0.22).
 * - Des plages de concentration (ex. 9 h–11 h 30, du lundi au vendredi), réglables dans Réglages ou en le disant à Jarvis.
 * - Le plan du jour y met seulement le travail de fond (important, 45 min ou plus, ou #deep) ; les petites choses vont ailleurs.
 * - Les rendez-vous qui empiètent sont signalés ; sur demande, les plages partent au Calendrier pour bloquer l'agenda.
 * - Sans réglage, Jarvis repère la meilleure plage libre récurrente et la propose.
 */
import { addDays, startOfDay } from 'date-fns'
import { getMeta, setMeta } from '../actions'
import type { CalEvent } from '../rules/dashboard'
import { isDeepTask, type PlanOpts } from '../rules/plan'
import { stripAccents } from '../../lib/text'

export interface DeepWork { on: boolean; days: number[]; start: string; end: string; toCalendar?: boolean }

export const DEEP_DEFAULT: DeepWork = { on: false, days: [1, 2, 3, 4, 5], start: '09:00', end: '11:30' }
export const DEEP_PREFIX = 'deep:'
export const DEEP_TITLE = '🎯 Deep work'

export async function getDeepWork(): Promise<DeepWork> {
  return { ...DEEP_DEFAULT, ...((await getMeta<Partial<DeepWork>>('deepWork')) ?? {}) }
}

export async function setDeepWork(patch: Partial<DeepWork>): Promise<DeepWork> {
  const next = { ...(await getDeepWork()), ...patch }
  await setMeta('deepWork', next)
  void import('../calendar').then((c) => c.pushCalendarSoon())
  return next
}

const hm = (s: string): [number, number] => { const [h, m] = s.split(':').map(Number); return [h || 0, m || 0] }
const at = (day: Date, s: string) => { const [h, m] = hm(s); const d = startOfDay(day); d.setHours(h, m, 0, 0); return d }
/** 1 = lundi … 7 = dimanche. */
const isoDay = (d: Date) => ((d.getDay() + 6) % 7) + 1

/** La plage du jour, ou null (pas ce jour-là, ou protection coupée). */
export function deepWindow(conf: DeepWork, day: Date): { start: Date; end: Date } | null {
  if (!conf.on || !conf.days.includes(isoDay(day))) return null
  const start = at(day, conf.start)
  const end = at(day, conf.end)
  return end > start ? { start, end } : null
}

export async function deepBlocksAsEvents(day: Date): Promise<Array<CalEvent & { deep: true }>> {
  const w = deepWindow(await getDeepWork(), day)
  return w ? [{ id: `${DEEP_PREFIX}${w.start.toISOString().slice(0, 10)}`, title: DEEP_TITLE, start: w.start.toISOString(), end: w.end.toISOString(), deep: true }] : []
}

export { isDeepTask }

/** Rendez-vous qui empiètent sur les plages des 7 prochains jours (hors événements du Cockpit pour le deep work). */
export function deepInvasions(conf: DeepWork, events: CalEvent[], now: Date): Array<{ event: CalEvent; day: Date; minutes: number }> {
  const out: Array<{ event: CalEvent; day: Date; minutes: number }> = []
  for (let i = 0; i < 7; i++) {
    const day = addDays(startOfDay(now), i)
    const w = deepWindow(conf, day)
    if (!w) continue
    for (const e of events) {
      if (e.allDay || e.id.startsWith(DEEP_PREFIX) || e.title === DEEP_TITLE) continue
      const s = Math.max(new Date(e.start).getTime(), w.start.getTime())
      const en = Math.min(new Date(e.end).getTime(), w.end.getTime())
      if (en > s && en > now.getTime()) out.push({ event: e, day, minutes: Math.round((en - s) / 60_000) })
    }
  }
  return out
}

/**
 * Sans réglage : la plage libre la plus régulière des 5 prochains jours ouvrés (90 min au moins, entre 8 h et 18 h),
 * au quart d'heure, en préférant le matin.
 */
export function suggestDeepWindow(events: CalEvent[], now: Date): { start: string; end: string } | null {
  const candidates: Array<{ start: string; end: string; score: number }> = []
  for (let h = 8 * 60; h <= 16 * 60; h += 30) {
    for (const len of [150, 120, 90]) {
      if (h + len > 18 * 60) continue
      let free = 0
      let n = 0
      for (let i = 0; n < 5 && i < 9; i++) {
        const day = addDays(startOfDay(now), i)
        if (isoDay(day) > 5) continue
        n++
        const s = day.getTime() + h * 60_000
        const e = s + len * 60_000
        if (!events.some((ev) => !ev.allDay && new Date(ev.start).getTime() < e && new Date(ev.end).getTime() > s)) free++
      }
      if (free >= 4) {
        const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
        candidates.push({ start: f(h), end: f(h + len), score: free * 10 + len / 30 - h / 120 })
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  return candidates[0] ? { start: candidates[0].start, end: candidates[0].end } : null
}

const DAYS: Record<string, number> = { lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6, dimanche: 7 }

/**
 * « Protège mes matinées de 9h à 11h30 », « deep work de 14h à 16h le mardi et jeudi », « arrête le deep work ».
 * null si la phrase ne parle pas de deep work.
 */
export function parseDeepWork(raw: string): Partial<DeepWork> | null {
  const t = stripAccents(raw.toLowerCase()).replace(/[’']/g, "'")
  if (!/\b(deep ?work|travail (de fond|profond)|plages? de concentration|protege (mes|ma|les)|bloque(r)? (mes|ma) (matinees?|apres[- ]midis?)|temps de concentration)\b/.test(t)) return null
  if (/\b(arrete|coupe|desactive|supprime|plus de|enleve)\b/.test(t)) return { on: false }
  const out: Partial<DeepWork> = { on: true }
  const m = /\b(?:de|entre) (\d{1,2}) ?h ?(\d{2})? (?:a|et|jusqu'a) (\d{1,2}) ?h ?(\d{2})?/.exec(t)
  const p = (h: string, mm?: string) => `${h.padStart(2, '0')}:${(mm ?? '00').padStart(2, '0')}`
  if (m) { out.start = p(m[1], m[2]); out.end = p(m[3], m[4]) }
  else if (/\bmatinees?\b|\bmatin\b/.test(t)) { out.start = '09:00'; out.end = '11:30' }
  else if (/\bapres[- ]midis?\b/.test(t)) { out.start = '14:00'; out.end = '16:30' }
  const days = Object.entries(DAYS).filter(([d]) => new RegExp(`\\b${d}s?\\b`).test(t)).map(([, n]) => n)
  if (days.length) out.days = days
  else if (/\btous les jours\b/.test(t)) out.days = [1, 2, 3, 4, 5, 6, 7]
  if (/\b(calendrier|agenda|bloque[r]? (dans|l'agenda))\b/.test(t)) out.toCalendar = true
  return out
}

export function describeDeep(c: DeepWork): string {
  if (!c.on) return 'protection du deep work coupée'
  const names = ['', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim']
  const days = c.days.length === 5 && c.days.every((d) => d <= 5) ? 'en semaine' : c.days.length === 7 ? 'tous les jours' : c.days.map((d) => names[d]).join(', ')
  const f = (s: string) => s.replace(':00', 'h').replace(':', 'h')
  return `deep work ${days} de ${f(c.start)} à ${f(c.end)}${c.toCalendar ? ', bloqué dans le Calendrier' : ''}`
}

export const isDeepEvent = (e: Pick<CalEvent, 'id' | 'title'>) => e.id.startsWith(DEEP_PREFIX) || e.title === DEEP_TITLE

/** Les plages des 7 prochains jours, pour le Calendrier (quand « bloquer dans l'agenda » est choisi). */
export function deepSlots(conf: DeepWork, now: Date): Array<{ id: string; start: string; end: string }> {
  if (!conf.on || !conf.toCalendar) return []
  const out: Array<{ id: string; start: string; end: string }> = []
  for (let i = 0; i < 7; i++) {
    const w = deepWindow(conf, addDays(startOfDay(now), i))
    if (w && w.end.getTime() > now.getTime()) out.push({ id: `${DEEP_PREFIX}${w.start.toISOString().slice(0, 10)}`, start: w.start.toISOString(), end: w.end.toISOString() })
  }
  return out
}


/** Options du plan du jour : rendez-vous sans les plages de deep work, et la plage du jour à réserver au travail de fond. */
/** V0.42 : avec ton rythme appris (marge autour des rendez-vous, durées corrigées, meilleures heures). */
export async function planOpts(events: CalEvent[], day?: Date): Promise<PlanOpts> {
  const w = deepWindow(await getDeepWork(), day ?? new Date())
  const { rhythmOpts } = await import('../rhythm')
  // V0.50 : après une nuit courte (Raccourci Santé), la journée proposée est allégée
  const H = await import('../life/health')
  const short = H.shortNight(await getMeta<import('../life/health').HealthLog>(H.HEALTH_KEY), day ?? new Date())
  return { ...(await rhythmOpts()), ...(day ? { day } : {}), events: events.filter((e) => !isDeepEvent(e)), ...(w ? { deep: [w] } : {}), ...(short !== null ? { max: H.LIGHT_DAY_MAX } : {}) }
}
