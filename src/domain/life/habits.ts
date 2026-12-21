/**
 * V0.50 (vague 4) : habitudes placées dans l'agenda (n°49).
 *
 * Un suivi avec un objectif par semaine (« Sport 3 fois par semaine ») : « place mes séances de sport » pose les
 * séances qui manquent dans les trous de la semaine, un jour chacune, près de l'heure habituelle (celle des
 * entrées passées, sinon 18 h), en évitant rendez-vous, tâches calées et plages de deep work. Chaque séance est
 * une tâche reliée au suivi : la cocher compte +1. Un seul Annuler.
 */
import { addDays, endOfWeek, isSameDay, startOfDay } from 'date-fns'
import type { Resolution, ResolutionEntry, Task } from '../../db/types'
import { agendaOfDay, type CalEvent } from '../rules/dashboard'
import { goalProgress } from '../rules/goals'

export interface HabitSlot { start: Date; end: Date }

/** Heure habituelle d'un suivi : la médiane des heures de ses entrées (en semaine), sinon 18 h. */
export function usualHour(entries: Pick<ResolutionEntry, 'at' | 'delta'>[], fallback = 18): number {
  const hs = entries.filter((e) => e.delta > 0).map((e) => new Date(e.at).getHours()).filter((x) => x >= 6 && x <= 21).sort((a, b) => a - b)
  return hs.length >= 3 ? hs[Math.floor(hs.length / 2)] : fallback
}

/** Combien de séances manquent cette semaine (objectif hebdomadaire moins fait moins déjà prévu). */
export function missingThisWeek(r: Pick<Resolution, 'goal' | 'id'>, entries: Pick<ResolutionEntry, 'at' | 'delta'>[], tasks: Task[], now: Date): number {
  if (r.goal?.per !== 'week') return 0
  const g = goalProgress(entries, r.goal, now)
  const end = endOfWeek(now, { weekStartsOn: 1 })
  const planned = tasks.filter((t) => t.resolutionId === r.id && t.status === 'active' && !t.deletedAt && t.dueAt && new Date(t.dueAt) >= startOfDay(now) && new Date(t.dueAt) <= end).length
  return Math.max(0, r.goal.n - g.done - planned)
}

/**
 * Créneaux pour `count` séances de `minutes`, un par jour, d'aujourd'hui (si l'heure le permet) à dimanche,
 * au plus près de l'heure habituelle. Les jours qui ont déjà une séance (faite ou prévue) sont sautés.
 */
export function habitSlots(input: { tasks: Task[]; events: CalEvent[]; entries: Pick<ResolutionEntry, 'at' | 'delta'>[]; resolutionId: string; deep?: Array<{ start: Date; end: Date }> }, now: Date, count: number, minutes = 60): HabitSlot[] {
  if (count <= 0) return []
  const hour = usualHour(input.entries)
  const end = endOfWeek(now, { weekStartsOn: 1 })
  const busyDay = (d: Date) => input.entries.some((e) => e.delta > 0 && isSameDay(new Date(e.at), d))
    || input.tasks.some((t) => t.resolutionId === input.resolutionId && t.status !== 'done' && !t.deletedAt && t.dueAt && isSameDay(new Date(t.dueAt), d))
  const blockers: CalEvent[] = [...input.events, ...(input.deep ?? []).map((w, i) => ({ id: `deep:${i}`, title: 'Deep work', start: w.start.toISOString(), end: w.end.toISOString() }))]
  const candidates: Array<HabitSlot & { gap: number; day: number }> = []
  for (let d = startOfDay(now); d <= end; d = addDays(d, 1)) {
    if (busyDay(d)) continue
    const ref = isSameDay(d, now) ? new Date(now.getTime() + 30 * 60_000) : d
    const a = agendaOfDay(input.tasks, ref, { events: blockers, slotMin: minutes, bufferMin: 15, startHour: 7, endHour: 21 })
    let best: (HabitSlot & { gap: number }) | null = null
    for (const f of a.free) {
      // Le départ le plus proche de l'heure habituelle, dans ce trou
      const want = new Date(d); want.setHours(hour, 0, 0, 0)
      const latest = new Date(f.end.getTime() - minutes * 60_000)
      const start = new Date(Math.min(Math.max(want.getTime(), f.start.getTime()), latest.getTime()))
      start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0)
      if (start.getTime() + minutes * 60_000 > f.end.getTime()) continue
      const gap = Math.abs(start.getTime() - want.getTime())
      if (!best || gap < best.gap) best = { start, end: new Date(start.getTime() + minutes * 60_000), gap }
    }
    if (best && best.gap <= 4 * 3600_000) candidates.push({ ...best, day: d.getTime() })
  }
  // Étaler sur la semaine : on prend les meilleurs jours, puis on écarte deux jours qui se suivent si possible
  const picked: typeof candidates = []
  const sorted = [...candidates].sort((a, b) => a.gap - b.gap || a.day - b.day)
  for (const c of sorted) {
    if (picked.length >= count) break
    if (picked.some((p) => Math.abs(p.day - c.day) < 2 * 86_400_000) && candidates.length - picked.length > count - picked.length) continue
    picked.push(c)
  }
  for (const c of sorted) { if (picked.length >= count) break; if (!picked.includes(c)) picked.push(c) }
  return picked.slice(0, count).sort((a, b) => a.start.getTime() - b.start.getTime()).map(({ start, end }) => ({ start, end }))
}

