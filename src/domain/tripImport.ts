/**
 * Range un carnet de voyage (voir trip.ts) dans le Cockpit, et le met à jour version après version.
 * Mémoire : meta « trips » { clé du voyage → projet, version, notes et tâches déjà créées }.
 */
import { createProject, createTask, currentDb, getMeta, saveNote, setMeta, setNoteMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { bestMatch } from './jarvis/parse'
import type { Trip } from './trip'

export interface TripRecord {
  key: string
  title: string
  version?: number
  projectId: string
  start?: string
  end?: string
  notes: Record<string, string>
  tasks: Record<string, string>
  /** Résumé des jours, pour la carte « En voyage » de l'accueil. */
  days?: Array<{ date: string; label: string; title: string; sleep?: string; holiday?: boolean }>
  importedAt: string
}

export interface TripImport {
  ok: boolean
  message: string
  undo?: Undo
  projectId?: string
  essentialsNoteId?: string
}

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export async function getTrips(): Promise<Record<string, TripRecord>> {
  return (await getMeta<Record<string, TripRecord>>('trips')) ?? {}
}

/** Le voyage en cours (aujourd'hui entre le début et la fin), s'il y en a un. */
export async function currentTrip(now: Date = new Date()): Promise<TripRecord | null> {
  const today = localDay(now)
  return Object.values(await getTrips()).find((t) => t.start && t.end && t.start <= today && today <= t.end) ?? null
}

function essentialsBody(t: Trip): string {
  return [
    t.subtitle,
    t.start && t.end ? `Du ${t.start.split('-').reverse().join('/')} au ${t.end.split('-').reverse().join('/')}` : '',
    t.versionLabel ? `${t.versionLabel}${t.changes ? ` : ${t.changes}` : ''}` : '',
    '',
    ...t.essentials.map((e) => `• ${e}`),
  ].filter((x, i) => x !== undefined && (x !== '' || i > 0)).join('\n').trim()
}

export async function importTrip(t: Trip, now: Date = new Date()): Promise<TripImport> {
  const db = currentDb()
  const trips = await getTrips()
  const rec = trips[t.key]
  if (rec && t.version && rec.version && t.version < rec.version) {
    return { ok: false, message: `« ${t.title} » version ${t.version} : plus ancienne que la ${rec.version} déjà rangée, ignorée` }
  }
  const log = new UndoLog()
  await log.track(db.meta as never, 'trips')

  // Projet : celui déjà lié, sinon un projet du même nom, sinon un nouveau
  const linked = rec?.projectId ? await db.projects.get(rec.projectId) : undefined
  let projectId = linked && !linked.deletedAt ? linked.id : undefined
  if (!projectId) {
    const projects = (await db.projects.toArray()).filter((p) => !p.deletedAt)
    projectId = bestMatch(t.title, projects, (p) => [p.name], 0.6)?.id
  }
  let createdProject = false
  if (!projectId) {
    projectId = await createProject({ name: t.title, emoji: '✈️', startDate: t.start ? new Date(`${t.start}T00:00`).toISOString() : undefined, targetDate: t.end ? new Date(`${t.end}T00:00`).toISOString() : undefined, description: t.subtitle })
    log.created(db.projects as never, projectId)
    createdProject = true
  }

  // Notes : l'essentiel, chaque partie, chaque jour (réécrites à chaque version)
  const notes: Array<{ key: string; title: string; body: string }> = [
    { key: 'essentiel', title: `L'essentiel · ${t.title}`, body: essentialsBody(t) },
    ...t.sections.map((s) => ({ key: s.key, title: s.title, body: s.body })),
    ...t.days.map((d) => ({ key: `day:${d.date}`, title: `${d.label} · ${d.title}`, body: `${d.holiday ? 'Jour férié.\n\n' : ''}${d.body}` })),
  ]
  const noteIds: Record<string, string> = { ...(rec?.notes ?? {}) }
  let createdNotes = 0
  let changedNotes = 0
  for (const n of notes) {
    const old = noteIds[n.key] ? await db.notes.get(noteIds[n.key]) : undefined
    if (old && !old.deletedAt) {
      if (old.title !== n.title || old.body !== n.body) {
        await saveNote({ id: old.id, title: n.title, body: n.body }, log)
        changedNotes++
      }
    } else {
      const saved = await saveNote({ title: n.title, body: n.body, projectId }, log)
      await setNoteMeta(saved.id, { tags: [...saved.tags, 'voyage'] })
      noteIds[n.key] = saved.id
      createdNotes++
    }
  }

  // Tâches : le haut de page, puis les « à faire » des jours qui ne sont pas passés
  const today = localDay(now)
  const todos = [
    ...t.todos.filter((x) => !x.deadline || x.deadline.slice(0, 10) >= today || new Date(x.deadline) >= now),
    ...t.days.filter((d) => d.date >= today).flatMap((d) => d.todos),
  ]
  const taskIds: Record<string, string> = { ...(rec?.tasks ?? {}) }
  let createdTasks = 0
  for (const x of todos) {
    const existing = taskIds[x.key] ? await db.tasks.get(taskIds[x.key]) : undefined
    if (existing) continue // déjà là (faite ou non) : on ne la recrée pas
    taskIds[x.key] = await createTask({ title: x.title, details: x.details, dueAt: x.dueAt, hardDeadline: x.deadline, projectId, tags: ['voyage'] }, log)
    createdTasks++
  }

  const next: TripRecord = { key: t.key, title: t.title, version: t.version ?? rec?.version, projectId, start: t.start, end: t.end, notes: noteIds, tasks: taskIds, days: t.days.map((d) => ({ date: d.date, label: d.label, title: d.title, ...(d.sleep ? { sleep: d.sleep } : {}), ...(d.holiday ? { holiday: true } : {}) })), importedAt: now.toISOString() }
  await setMeta('trips', { ...trips, [t.key]: next })

  const v = t.version ? ` v${t.version}` : ''
  const message = !rec
    ? `Voyage « ${t.title} »${v} rangé : ${t.days.length} jours, ${t.sections.length} parties${createdTasks ? `, ${createdTasks} tâche${createdTasks > 1 ? 's' : ''} à faire` : ''}${createdProject ? ' (nouveau projet)' : ''}`
    : rec.version === t.version && !changedNotes && !createdNotes && !createdTasks
      ? `« ${t.title} »${v} : déjà à jour`
      : `« ${t.title} » mis à jour${rec.version && t.version && rec.version !== t.version ? ` (v${rec.version} → v${t.version})` : ''} : ${changedNotes} note${changedNotes > 1 ? 's' : ''} modifiée${changedNotes > 1 ? 's' : ''}${createdNotes ? `, ${createdNotes} nouvelle${createdNotes > 1 ? 's' : ''}` : ''}${createdTasks ? `, ${createdTasks} nouvelle${createdTasks > 1 ? 's' : ''} tâche${createdTasks > 1 ? 's' : ''}` : ''}${t.changes ? `. ${t.changes.slice(0, 140)}${t.changes.length > 140 ? '…' : ''}` : ''}`
  return { ok: true, message, undo: () => log.undo(), projectId, essentialsNoteId: noteIds.essentiel }
}
