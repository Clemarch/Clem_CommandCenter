/** V0.50 : charge tout ce que le journal de vie, la mémoire du passé et « où va mon temps » lisent (base locale). */
import { subDays } from 'date-fns'
import { pastRow } from '../../db/migrations'
import { here, offsetOf, wallClock } from '../../lib/localTime'
import { currentDb } from '../actions'
import { entriesHere } from '../entries'
import type { CalEvent } from '../rules/dashboard'
import type { LifeData } from './past'
import { pastEvents } from './pastStore'
import { HEALTH_KEY, type HealthLog } from './health'

export async function loadLife(now: Date = new Date(), days = 400): Promise<LifeData> {
  const db = currentDb()
  const since = subDays(now, days).toISOString()
  const [tasks, entries, resolutions, notes, projects, sessions, focusEv, awayEv, archived, meta] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), entriesHere(), db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), db.threadSessions.toArray(),
    db.events.where('type').equals('focus.session').filter((e) => e.at >= since).toArray(),
    // Les tâches faites sous un autre fuseau horaire : le journal sait où était l'iPhone
    db.events.where('type').anyOf('task.completed', 'task.done').filter((e) => e.at >= since && e.off !== undefined && e.off !== offsetOf(new Date(e.at))).toArray(),
    pastEvents(), db.meta.bulkGet(['calendar', HEALTH_KEY]),
  ])
  // Les rendez-vous finis d'aujourd'hui sont encore dans l'agenda : ils comptent aussi
  const today = ((meta[0]?.value as { events?: CalEvent[] } | undefined)?.events ?? []).filter((e) => new Date(e.end) <= now)
  const seen = new Set(archived.map((e) => e.key))
  const past = [...archived, ...today.filter((e) => !seen.has(pastRow(e).key))]
  const focus = here(focusEv, now).map((e) => { const p = (e.payload ?? {}) as { actual?: number; title?: string }; return { at: e.at, minutes: p.actual ?? 0, taskId: e.entityId !== 'none' ? e.entityId : undefined, title: p.title ?? 'Focus' } })
  const away = new Map(awayEv.map((e) => [`${e.entityId}@${e.at}`, e.off]))
  const done = tasks.map((t) => { const off = away.get(`${t.id}@${t.completedAt}`); return off === undefined ? t : { ...t, completedAt: wallClock(t.completedAt!, off).toISOString() } })
  return { tasks: done, past, entries, resolutions, notes, projects, sessions: here(sessions, now), focus, health: (meta[1]?.value as HealthLog | undefined) ?? {} }
}
