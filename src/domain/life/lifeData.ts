/** V0.50 : charge tout ce que le journal de vie, la mémoire du passé et « où va mon temps » lisent (base locale). */
import { subDays } from 'date-fns'
import { currentDb } from '../actions'
import type { CalEvent } from '../rules/dashboard'
import { PAST_KEY, type LifeData } from './past'
import { HEALTH_KEY, type HealthLog } from './health'

export async function loadLife(now: Date = new Date(), days = 400): Promise<LifeData> {
  const db = currentDb()
  const since = subDays(now, days).toISOString()
  const [tasks, entries, resolutions, notes, projects, sessions, focusEv, meta] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), db.resolutionEntries.toArray(), db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), db.threadSessions.toArray(),
    db.events.where('type').equals('focus.session').filter((e) => e.at >= since).toArray(),
    db.meta.bulkGet([PAST_KEY, 'calendar', HEALTH_KEY]),
  ])
  // Les rendez-vous finis d'aujourd'hui sont encore dans l'agenda : ils comptent aussi
  const today = ((meta[1]?.value as { events?: CalEvent[] } | undefined)?.events ?? []).filter((e) => new Date(e.end) <= now)
  const archived = (meta[0]?.value as CalEvent[] | undefined) ?? []
  const seen = new Set(archived.map((e) => `${e.id}@${e.start.slice(0, 16)}`))
  const past = [...archived, ...today.filter((e) => !seen.has(`${e.id}@${e.start.slice(0, 16)}`))]
  const focus = focusEv.map((e) => { const p = (e.payload ?? {}) as { actual?: number; title?: string }; return { at: e.at, minutes: p.actual ?? 0, taskId: e.entityId !== 'none' ? e.entityId : undefined, title: p.title ?? 'Focus' } })
  return { tasks, past, entries, resolutions, notes, projects, sessions, focus, health: (meta[2]?.value as HealthLog | undefined) ?? {} }
}
