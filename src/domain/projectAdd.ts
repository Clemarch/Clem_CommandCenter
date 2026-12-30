/**
 * V0.53 : « Ajouter à ce projet… » : un seul champ en bas de la page. La phrase part vers une tâche (sa date est lue
 * sur place), une note ou une liste du projet. La destination est devinée, visible avant d'envoyer, et modifiable.
 */
import { addListItem, createTask, currentDb, deleteListItem, deleteNote, deleteTask, saveNote, updateTask } from './actions'
import { extractUrl, normalizePhrase } from '../lib/text'
import type { Undo } from './actions/undo'

export type AddDest = { to: 'task' } | { to: 'note' } | { to: 'list'; listId: string }
interface Named { id: string; name: string }

/** « bagages : maillot » → la liste Bagages ; un lien ou un long texte → une note ; sinon une tâche. */
export function guessDest(text: string, lists: Named[]): AddDest {
  const list = listPrefix(text, lists)
  if (list) return { to: 'list', listId: list.id }
  const t = text.trim()
  if (extractUrl(t) || t.length > 140 || t.includes('\n') || /^(?:note|idée|idee)\b/i.test(t)) return { to: 'note' }
  return { to: 'task' }
}
const listPrefix = (text: string, lists: Named[]) => {
  const head = /^([^:]{2,40})\s*:\s*\S/.exec(text.trim())?.[1]
  return head ? lists.find((l) => normalizePhrase(l.name) === normalizePhrase(head)) : undefined
}

export async function addToProject(projectId: string, raw: string, dest: AddDest, now: Date = new Date()): Promise<{ message: string; undo: Undo; id: string }> {
  const text = raw.trim()
  if (dest.to === 'list') {
    const list = await currentDb().lists.get(dest.listId)
    const body = list && listPrefix(text, [list]) ? text.replace(/^[^:]+:\s*/, '') : text
    const id = await addListItem(dest.listId, body, extractUrl(body) ? { url: extractUrl(body), kind: 'link' } : {})
    return { id, message: `Ajouté à ${list?.name ?? 'la liste'}`, undo: async () => { await deleteListItem(id) } }
  }
  if (dest.to === 'note') {
    const [first, ...rest] = text.replace(/^(?:note|idée|idee)\s*:\s*/i, '').split('\n')
    const long = first.length > 80
    const n = await saveNote({ title: long ? '' : first, body: long ? [first, ...rest].join('\n') : rest.join('\n').trim(), projectId })
    return { id: n.id, message: 'Note ajoutée au projet', undo: async () => { await deleteNote(n.id) } }
  }
  const [{ buildCtx }, { parseTask, cleanTaskTitle }] = await Promise.all([import('./jarvis/run'), import('./jarvis/parse')])
  const c = parseTask(text, await buildCtx(now), now)
  const title = c?.title || cleanTaskTitle(text) || text
  const id = await createTask({ title, projectId, details: c?.details, dueAt: c?.dueAt, hardDeadline: c?.hardDeadline, tags: c?.tags, kind: c?.thread ? 'thread' : 'task', ...(c?.importance !== undefined ? { importance: c.importance } : {}), ...(c?.urgency !== undefined ? { urgency: c.urgency } : {}) })
  if (c?.durationMin) await updateTask(id, { durationMin: c.durationMin })
  return { id, message: `Tâche ajoutée : ${title}`, undo: async () => { await deleteTask(id) } }
}
