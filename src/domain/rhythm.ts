/**
 * Rythme appris (V0.42), lu dans l'historique de l'iPhone (60 derniers jours), sans IA :
 * - tes durées réelles : minutes de focus sur chaque tâche finie, face à son estimation ;
 * - tes meilleures heures : tâches importantes cochées et séances de focus, heure par heure.
 * Le plan du jour, le recalage après un imprévu et « que faire maintenant » s'en servent.
 */
import { subDays } from 'date-fns'
import { currentDb, getMeta } from './actions'
import { energyWindow, inEnergy, learnPace, paced, BUFFER_MIN, type Energy, type Pace } from './rules/autopilot'
import { estimateMinutes } from './rules/plan'
import type { Task } from '../db/types'

export interface Rhythm { pace: Pace; energy: Energy | null }
const KEEP_MS = 10 * 60_000
let cache: { at: number; r: Rhythm } | null = null

export async function loadRhythm(now: Date = new Date()): Promise<Rhythm> {
  if (cache && now.getTime() - cache.at < KEEP_MS) return cache.r
  const db = currentDb()
  const since = subDays(now, 60).toISOString()
  const [sessions, done] = await Promise.all([
    db.events.where('type').equals('focus.session').filter((e) => e.at >= since).toArray(),
    db.tasks.filter((t) => t.status === 'done' && !t.deletedAt && Boolean(t.completedAt && t.completedAt >= since)).toArray(),
  ])
  const focused = new Map<string, number>()
  const points: Array<{ at: Date; weight: number }> = []
  for (const e of sessions) {
    const actual = (e.payload as { actual?: number } | undefined)?.actual ?? 0
    if (e.entityId !== 'none') focused.set(e.entityId, (focused.get(e.entityId) ?? 0) + actual)
    // Une heure de focus pèse comme deux tâches importantes, à l'heure où la séance a commencé
    if (actual >= 15) points.push({ at: new Date(new Date(e.at).getTime() - actual * 60_000), weight: actual / 30 })
  }
  for (const t of done) if (t.importance >= 2 && t.completedAt) points.push({ at: new Date(t.completedAt), weight: 1 })
  const pace = learnPace(done.filter((t) => focused.has(t.id)).map((t) => ({ estimate: estimateMinutes(t), actual: focused.get(t.id)! })))
  const r = { pace, energy: energyWindow(points) }
  cache = { at: now.getTime(), r }
  return r
}

/** Pour les tests et après un réglage : le prochain plan relit l'historique. */
export const forgetRhythm = () => { cache = null }

/** Les options du rythme pour planDay / replanConflicts (marge, durées corrigées, meilleures heures). */
export async function rhythmOpts(now: Date = new Date()) {
  const { pace, energy } = await loadRhythm(now)
  const buffer = (await getMeta<number>('bufferMin')) ?? BUFFER_MIN
  return {
    buffer,
    // Une durée donnée à la main garde sa valeur ; une estimation est corrigée par ton rythme
    minutesOf: (t: Task) => (t.durationMin ? estimateMinutes(t) : paced(estimateMinutes(t), pace)),
    ...(energy ? { prime: (at: Date) => inEnergy(at, energy) } : {}),
  }
}
