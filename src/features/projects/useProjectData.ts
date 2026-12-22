import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Attachment, List, ListItem, Note, Project, Task, ThreadSession } from '../../db/types'
import type { CalEvent } from '../../domain/rules/dashboard'
import { draftsAsEvents, taskEventIds, type CalDraft } from '../../domain/calendar'
import { withProgram } from '../../domain/program'
import { docLine, listDocs, usefulNow } from '../../domain/docs'
import { splitAbroad, type PageData } from '../../domain/projectPage'
import { countriesIn } from '../../domain/countries'
import type { TripRecord } from '../../domain/tripImport'

interface Shared { tasks: Task[]; events: CalEvent[]; trips: TripRecord[] }

/** Agenda complet (iPhone, événements capturés, programme du voyage) et voyages rangés. */
async function shared(): Promise<Shared> {
  const [tasks, meta] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray(),
    db.meta.bulkGet(['calendar', 'calOut', 'trips']),
  ])
  const drafts = (meta[1]?.value as CalDraft[] | undefined) ?? []
  const mine = taskEventIds(drafts)
  const trips = Object.values((meta[2]?.value ?? {}) as Record<string, TripRecord>)
  const cal = (meta[0]?.value as { events?: CalEvent[] } | undefined)?.events ?? []
  return { tasks, trips, events: withProgram([...cal.filter((e) => !mine.has(e.id)), ...draftsAsEvents(drafts)], trips) }
}

const byUpdate = (a: Note, b: Note) => b.updatedAt.localeCompare(a.updatedAt)

function assemble(project: Project, s: Shared, x: { tasks: Task[]; notes: Note[]; lists: List[]; items: ListItem[]; sessions: ThreadSession[] }): Omit<PageData, 'docs' | 'images'> {
  // Deux carnets dans le même projet (le voyage, puis son étape en détail) : le dernier rangé
  const trip = s.trips.filter((t) => t.projectId === project.id).sort((a, b) => (b.importedAt ?? '').localeCompare(a.importedAt ?? ''))[0]
  return { project, ...x, allTasks: s.tasks, events: s.events, ...(trip ? { trip } : {}) }
}

/** Tout ce que la page d'un projet montre, tenu à jour en direct. `undefined` = en cours, `null` = introuvable. */
export function useProjectData(id: string): PageData | null | undefined {
  return useLiveQuery(async () => {
    const project = await db.projects.get(id)
    if (!project || project.deletedAt) return null
    const [s, tasks, notes, lists] = await Promise.all([
      shared(),
      db.tasks.where('projectId').equals(id).filter((t) => !t.deletedAt).toArray(),
      db.notes.where('projectId').equals(id).filter((n) => !n.deletedAt).toArray(),
      db.lists.where('projectId').equals(id).filter((l) => !l.deletedAt).toArray(),
    ])
    const [items, sessions] = await Promise.all([
      db.listItems.where('listId').anyOf(lists.map((l) => l.id)).filter((i) => !i.deletedAt).toArray(),
      db.threadSessions.where('taskId').anyOf(tasks.map((t) => t.id)).toArray(),
    ])
    notes.sort(byUpdate)
    const now = new Date()
    const mine = (await listDocs(now)).filter((x) => x.projectId === id)
    // Une note qui ne fait que porter un PDF : le document suffit
    const carriers = new Set(mine.flatMap((x) => (x.own && x.noteId ? [x.noteId] : [])))
    const base = assemble(project, s, { tasks, notes: notes.filter((n) => !carriers.has(n.id)), lists, items: items.sort((a, b) => b.order - a.order), sessions })
    const docs = [...mine.filter((x) => usefulNow(x, now)), ...mine.filter((x) => !usefulNow(x, now))].map((x) => ({ id: x.id, title: x.title, line: docLine(x), badge: x.badge }))
    const files = await db.attachments.bulkGet([...new Set([...notes.flatMap((n) => n.attachmentIds), ...items.flatMap((i) => (i.attachmentId ? [i.attachmentId] : []))])])
    const images = files.filter((a): a is Attachment => !!a && a.mime.startsWith('image/')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => a.id)
    return splitAbroad({ ...base, docs, images })
  }, [id])
}

/** Tous les projets d'un coup, pour l'accueil des projets (sans ouvrir les fichiers). */
export function useAllProjects(): PageData[] | undefined {
  return useLiveQuery(async () => {
    const [projects, s, tasks, notes, lists, items, sessions] = await Promise.all([
      db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), shared(),
      db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(), db.notes.filter((n) => !n.deletedAt && !!n.projectId).toArray(),
      db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.filter((i) => !i.deletedAt).toArray(), db.threadSessions.toArray(),
    ])
    return projects.map((p) => {
      const own = tasks.filter((t) => t.projectId === p.id)
      const ids = new Set(own.map((t) => t.id))
      const ls = lists.filter((l) => l.projectId === p.id)
      const lids = new Set(ls.map((l) => l.id))
      return splitAbroad({ ...assemble(p, s, { tasks: own, notes: notes.filter((n) => n.projectId === p.id), lists: ls, items: items.filter((i) => lids.has(i.listId)), sessions: sessions.filter((x) => ids.has(x.taskId)) }), docs: [], images: [] })
    })
  }, [])
}

/** Les pays qui ont déjà leur propre projet. */
export function useCountryProjects(): string[] {
  return useLiveQuery(async () => (await db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray()).map((p) => countriesIn(p.name)).filter((c) => c.length === 1).flat(), [], [] as string[])
}
