import { differenceInCalendarDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../../db/types'
import { stripAccents } from '../../lib/text'

/** Une tâche faite reste visible dans l'onglet Tâches pendant ce temps ; ensuite, elle est dans l'historique. */
export const DONE_HOURS = 48

/** Les fils terminés avant la V0.97 n'ont pas de date de fin : leur dernière modification en tient lieu. */
export const doneAt = (t: Task): string => t.completedAt ?? t.updatedAt

const newest = (a: Task, b: Task) => doneAt(b).localeCompare(doneAt(a))

export function recentDone(tasks: Task[], now: Date): Task[] {
  const since = new Date(now.getTime() - DONE_HOURS * 3_600_000).toISOString()
  return tasks.filter((t) => t.status === 'done' && !t.deletedAt && doneAt(t) >= since).sort(newest)
}

/** `project` : un id, « none » (sans projet) ou rien. */
export function filterDone(tasks: Task[], q: string, project?: string | null): Task[] {
  const plain = (s: string) => stripAccents(s.toLowerCase())
  const words = plain(q).split(/\s+/).filter(Boolean)
  return tasks.filter((t) => {
    if (project && (project === 'none' ? t.projectId : t.projectId !== project)) return false
    const text = plain(`${t.title} ${t.tags.join(' ')}`)
    return words.every((w) => text.includes(w))
  })
}

export interface DoneDay { key: string; label: string; tasks: Task[] }

/** Du plus récent au plus ancien, un groupe par jour. */
export function doneByDay(tasks: Task[], now: Date): DoneDay[] {
  const days: DoneDay[] = []
  for (const t of [...tasks].sort(newest)) {
    const d = new Date(doneAt(t))
    const key = format(d, 'yyyy-MM-dd')
    if (days.at(-1)?.key !== key) days.push({ key, label: dayLabel(d, now), tasks: [] })
    days.at(-1)!.tasks.push(t)
  }
  return days
}

function dayLabel(d: Date, now: Date): string {
  const ago = differenceInCalendarDays(now, d)
  if (ago === 0) return 'Aujourd’hui'
  if (ago === 1) return 'Hier'
  const s = format(d, d.getFullYear() === now.getFullYear() ? 'EEEE d MMMM' : 'EEEE d MMMM yyyy', { locale: fr })
  return s[0].toUpperCase() + s.slice(1)
}
