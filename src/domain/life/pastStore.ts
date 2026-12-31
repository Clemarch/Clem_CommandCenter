/** V1.04 : la table des rendez-vous passés. Elle ne perd rien : ni limite de durée, ni limite de nombre. */
import type { PastEvent } from '../../db/types'
import { wallClock } from '../../lib/localTime'
import { currentDb } from '../actions'
import type { CalEvent } from '../rules/dashboard'
import { finished } from './past'

const SAME = ['title', 'end', 'allDay', 'location', 'calendar'] as const

/** Garde les rendez-vous finis. N'écrit que le nouveau et le corrigé : une synchro sans changement ne réécrit rien. */
export async function keepPast(events: CalEvent[], now: Date = new Date()): Promise<number> {
  const db = currentDb()
  const rows = finished(events, now)
  const known = await db.past.bulkGet(rows.map((r) => r.key))
  // Déjà gardé avant un vol : son décalage est celui de l'endroit où il a eu lieu, pas celui de l'arrivée
  const fresh = rows.flatMap((r, i) => { const k = known[i]; return k && SAME.every((f) => k[f] === r[f]) ? [] : [{ ...r, off: k ? k.off : r.off }] })
  if (fresh.length) await db.past.bulkPut(fresh)
  return fresh.length
}

/** Tous tes rendez-vous passés, à l'heure de l'endroit où ils ont eu lieu, du plus ancien au plus récent. */
export async function pastEvents(): Promise<PastEvent[]> {
  return (await currentDb().past.orderBy('start').toArray()).map((e) => {
    const start = wallClock(e.start, e.off)
    const moved = start.getTime() - Date.parse(e.start)
    return moved ? { ...e, start: start.toISOString(), end: new Date(Date.parse(e.end) + moved).toISOString() } : e
  })
}
