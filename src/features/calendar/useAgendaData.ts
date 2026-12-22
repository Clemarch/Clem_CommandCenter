import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import type { CalEvent } from '../../domain/rules/dashboard'
import { withProgram, type ProgramTrip } from '../../domain/program'
import { draftsAsEvents, taskEventIds, type CalDraft } from '../../domain/calendar'

/**
 * Tâches vivantes et événements de l'iPhone (envoyés par le script, plus ceux capturés en attente).
 * Les créneaux des tâches revenus du Calendrier ne sont pas comptés deux fois.
 */
export function useAgendaData(): { tasks: Task[]; events: CalEvent[]; calendarAt?: string; ready: boolean } {
  return useLiveQuery(async () => {
    const [tasks, meta] = await Promise.all([
      db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray(),
      db.meta.bulkGet(['calendar', 'calOut', 'trips']),
    ])
    const cal = meta[0]?.value as { at?: string; events?: CalEvent[] } | undefined
    const drafts = (meta[1]?.value as CalDraft[] | undefined) ?? []
    const mine = taskEventIds(drafts)
    // V0.51 : le programme du voyage, jour par jour
    const events = withProgram([...(cal?.events ?? []).filter((e) => !mine.has(e.id)), ...draftsAsEvents(drafts)], Object.values((meta[2]?.value ?? {}) as Record<string, ProgramTrip>))
    return { tasks, events, calendarAt: cal?.at, ready: true }
  }, [], { tasks: [] as Task[], events: [] as CalEvent[], calendarAt: undefined as string | undefined, ready: false })
}
