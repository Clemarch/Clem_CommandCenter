/** V0.54 : ranger ailleurs ce qui, dans un projet, parle d'un autre pays (« Tafraout » dans Finlande → Maroc). */
import { createProject, currentDb, setListProject, setNoteMeta, updateTask } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { projectOfCountry } from './countries'
import type { Elsewhere } from './projectPage'

/** Déplace ces éléments dans le projet du pays, créé s'il n'existe pas. Annulable d'un bloc. */
export async function moveAbroad(x: Elsewhere): Promise<{ message: string; projectId: string; undo: Undo }> {
  const db = currentDb()
  const log = new UndoLog()
  let target = projectOfCountry(x.country, await db.projects.toArray())?.id
  const created = !target
  if (!target) { target = await createProject({ name: x.country }); log.created(db.projects as never, target) }
  for (const t of x.tasks) { await log.track(db.tasks as never, t.id); await updateTask(t.id, { projectId: target, stageId: undefined }) }
  for (const n of x.notes) { await log.track(db.notes as never, n.id); await setNoteMeta(n.id, { projectId: target }) }
  for (const l of x.lists) { await log.track(db.lists as never, l.id); await setListProject(l.id, target) }
  return { projectId: target, message: created ? `Projet ${x.country} créé, tout y est rangé` : `Rangé dans ${x.country}`, undo: () => log.undo() }
}

/** « Garder ici » : ce pays fait désormais partie du projet. */
export async function keepHere(projectId: string, country: string): Promise<Undo> {
  const db = currentDb()
  const log = new UndoLog()
  await log.track(db.projects as never, projectId)
  const p = await db.projects.get(projectId)
  if (p) await db.projects.update(projectId, { also: [...new Set([...(p.also ?? []), country])], updatedAt: new Date().toISOString() })
  return () => log.undo()
}
