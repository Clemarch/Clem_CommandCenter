import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Attachment, List, ListItem, Note, Project, Task, ThreadSession } from '../../db/types'
import type { CalEvent } from '../../domain/rules/dashboard'
import { draftsAsEvents, taskEventIds, type CalDraft } from '../../domain/calendar'
import { withProgram } from '../../domain/program'
import type { PageData, PageDoc } from '../../domain/projectPage'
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
const line = (a: Attachment) => (a.bytes >= 1024 * 1024 ? `${(a.bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(a.bytes / 1024))} Ko`)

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
    const base = assemble(project, s, { tasks, notes, lists, items: items.sort((a, b) => b.order - a.order), sessions })
    const owner = new Map<string, string | undefined>()
    if (base.trip?.pdfId) owner.set(base.trip.pdfId, `${base.trip.title}${base.trip.version ? ` v${base.trip.version}` : ''}`)
    for (const n of notes) for (const a of n.attachmentIds) if (!owner.has(a)) owner.set(a, n.notebook ? undefined : n.title)
    for (const i of items) if (i.attachmentId && !owner.has(i.attachmentId)) owner.set(i.attachmentId, i.text)
    const files = (await db.attachments.bulkGet([...owner.keys()])).filter((a): a is Attachment => !!a)
    const docs: PageDoc[] = files.filter((a) => a.mime === 'application/pdf').map((a) => ({ id: a.id, title: owner.get(a.id) || a.name?.replace(/\.pdf$/i, '') || 'Document PDF', line: line(a) }))
    return { ...base, docs, images: files.filter((a) => a.mime.startsWith('image/')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => a.id) }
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
      return { ...assemble(p, s, { tasks: own, notes: notes.filter((n) => n.projectId === p.id), lists: ls, items: items.filter((i) => lids.has(i.listId)), sessions: sessions.filter((x) => ids.has(x.taskId)) }), docs: [], images: [] }
    })
  }, [])
}
