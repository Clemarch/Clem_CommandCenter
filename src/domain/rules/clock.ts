import type { Task } from '../../db/types'

/**
 * La tâche a-t-elle une heure précise ? Oui si elle a été calée à une heure (glissée dans le calendrier,
 * champ `timed`), sinon si son heure n'est ni 9 h pile (« dans la journée ») ni minuit (juste une date).
 */
export function taskHasClock(t: Pick<Task, 'dueAt' | 'timed'>): boolean {
  if (!t.dueAt) return false
  if (t.timed) return true
  const x = new Date(t.dueAt)
  return !((x.getHours() === 9 || x.getHours() === 0) && x.getMinutes() === 0)
}
