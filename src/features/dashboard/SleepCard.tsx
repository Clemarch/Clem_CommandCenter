/** V0.50 : après une nuit courte envoyée par le Raccourci Santé, l'accueil prévient que la journée proposée est allégée. */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { HEALTH_KEY, shortNight, shortNightLabel, type HealthLog } from '../../domain/life/health'

export function SleepCard({ now }: { now: Date }) {
  const log = useLiveQuery(async () => (await db.meta.get(HEALTH_KEY))?.value as HealthLog | undefined, [], undefined)
  const m = shortNight(log, now)
  if (m === null) return null
  return <p className="card mt-5 px-4 py-3 text-[14px] leading-snug">😴 {shortNightLabel(m)}. Garde le plus exigeant pour demain si tu peux.</p>
}
