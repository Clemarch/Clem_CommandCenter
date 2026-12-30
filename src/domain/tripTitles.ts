/**
 * Titres des tâches tirées d'un carnet (V0.56) : ils restent dans les mots du document.
 *
 * L'hygiène des données raccourcissait seule les titres trop longs : « Prévoir des dollars américains pour le visa lao,
 * une photo d'identité chacun… » devenait « Préparer le visa lao », et ce qu'il fallait préparer disparaissait du titre.
 */
import { currentDb, getMeta, setMeta } from './actions'
import { UndoLog } from './actions/undo'
import { getJournal } from './jarvis/journal'
import { attachmentText } from './jarvis/noteText'
import { parseTrip } from './trip'
import { getTrips } from './tripImport'
import type { Task } from '../db/types'

/** Les tâches créées depuis un carnet : l'hygiène laisse leur titre ; seul `clearTitles` (V0.81) le réécrit, d'après la phrase du carnet. */
export async function tripTaskIds(): Promise<Set<string>> {
  return new Set(Object.values(await getTrips()).flatMap((t) => Object.values(t.tasks ?? {})))
}

/**
 * Une fois : les titres coupés au milieu d'une phrase, ou réécrits par l'hygiène, reprennent les mots du carnet
 * (relu dans le PDF gardé). Une tâche faite, ou renommée par toi, ne bouge pas.
 */
export async function repairTripTitles(now: Date = new Date()): Promise<{ count: number; example?: string; undo: () => Promise<void> }> {
  const db = currentDb()
  const log = new UndoLog()
  const byRobot = new Map<string, string>()
  for (const e of await getJournal()) {
    if (e.source !== 'auto' || e.undoneAt) continue
    for (const s of e.snapshots ?? []) if (s.table === 'tasks' && s.after) byRobot.set(s.id, (s.after as Task).title)
  }
  const trips = await getTrips()
  let count = 0
  let example: string | undefined
  for (const rec of Object.values(trips)) {
    const pdf = rec.pdfId ? await attachmentText(rec.pdfId) : null
    const trip = pdf?.text ? parseTrip(pdf.text) : null
    if (!trip || trip.key !== rec.key) continue
    for (const todo of [...trip.todos, ...trip.days.flatMap((d) => d.todos)]) {
      const t = rec.tasks[todo.key] ? await db.tasks.get(rec.tasks[todo.key]) : undefined
      if (!t || t.deletedAt || t.status === 'done' || t.title === todo.title) continue
      const mine = t.title !== rec.taskTitles?.[todo.key] && t.title !== byRobot.get(t.id)
      if (mine) continue
      if (!count) await log.track(db.meta as never, 'trips')
      await log.track(db.tasks as never, t.id)
      await db.tasks.update(t.id, { title: todo.title, updatedAt: now.toISOString() })
      rec.taskTitles = { ...rec.taskTitles, [todo.key]: todo.title }
      count++
      example ??= todo.title
    }
  }
  if (count) await setMeta('trips', { ...((await getMeta<typeof trips>('trips')) ?? {}), ...trips })
  return { count, ...(example ? { example } : {}), undo: () => log.undo() }
}
