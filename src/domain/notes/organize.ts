/**
 * Notes (V0.31) : tout ce qu'il faut pour se passer de l'app Notes.
 * - Une note s'écrit tout de suite (jamais par l'Inbox) : le titre est la première ligne, sauf si tu en donnes un.
 * - Épingler, classer en un geste (projet suggéré d'après le texte), regrouper par date comme dans Notes.
 * - Photo et dictée directement dans la note.
 */
import type { Note, Project } from '../../db/types'
import { currentDb, saveNote } from '../actions'
import { nowIso, uid } from '../../lib/ids'
import { firstLine, plainText } from '../../lib/markdown'
import { normalizePhrase } from '../../lib/text'

/** Titre affiché : le titre donné, sinon la première ligne (sans marques Markdown). */
export function noteTitle(n: Pick<Note, 'title' | 'body'>): string {
  return n.title.trim() || firstLine(n.body).replace(/^(?:[#>\-*\s☐☑✓]|\[[ x]\])+/i, '').trim() || 'Nouvelle note'
}

/** V0.48.1 : la note contient-elle autre chose que son titre ? (affiché par une petite icône, plus par un aperçu) */
export function noteHasMore(n: Pick<Note, 'title' | 'body' | 'attachmentIds'>): boolean {
  return !!n.attachmentIds?.length || plainText(n.body).replace(noteTitle(n), '').trim().length > 0
}

/** Une note sans projet ni tag : à classer. */
export const isUnsorted = (n: Pick<Note, 'projectId' | 'tags'>) => !n.projectId && n.tags.length === 0

export interface NoteSection { title: string; notes: Note[] }

/** Regroupe comme l'app Notes : épinglées, aujourd'hui, hier, 7 jours, 30 jours, puis par mois. */
export function groupNotes(notes: Note[], now = new Date()): NoteSection[] {
  const day = 864e5
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const sections: NoteSection[] = []
  const put = (title: string, n: Note) => {
    const s = sections.find((x) => x.title === title)
    if (s) s.notes.push(n)
    else sections.push({ title, notes: [n] })
  }
  const sorted = [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  for (const n of sorted) if (n.pinned) put('Épinglées', n)
  for (const n of sorted) {
    if (n.pinned) continue
    const t = new Date(n.updatedAt).getTime()
    if (t >= start) put('Aujourd’hui', n)
    else if (t >= start - day) put('Hier', n)
    else if (t >= start - 7 * day) put('7 derniers jours', n)
    else if (t >= start - 30 * day) put('30 derniers jours', n)
    else {
      const d = new Date(t)
      const label = d.toLocaleDateString('fr-FR', { month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
      put(label[0].toUpperCase() + label.slice(1), n)
    }
  }
  return sections
}

const STOP = new Set(['le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'en', 'au', 'aux', 'pour', 'sur', 'avec', 'mon', 'ma', 'mes', 'projet'])
const words = (s: string) => normalizePhrase(s).split(' ').filter((w) => w.length >= 3 && !STOP.has(w))

/** Le projet dont le nom (ou un mot fort de sa description) apparaît dans la note, s'il n'y a pas d'ambiguïté. */
export function suggestProject(note: Pick<Note, 'title' | 'body'>, projects: Project[]): Project | undefined {
  const text = ` ${normalizePhrase(`${note.title} ${note.body}`)} `
  const scored = projects
    .filter((p) => !p.deletedAt && p.status !== 'done')
    .map((p) => {
      const name = words(p.name)
      const hits = name.filter((w) => text.includes(` ${w} `)).length
      return { p, score: name.length ? hits / name.length : 0 }
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return undefined
  return scored[0].p
}

export async function setPinned(id: string, pinned: boolean): Promise<void> {
  await currentDb().notes.update(id, { pinned: pinned || undefined })
}

/** Note rapide (capture « En note », raccourci « Note rapide ») : enregistrée telle quelle, sans IA. */
export async function quickNote(text: string, projectId?: string): Promise<Note> {
  return saveNote({ title: '', body: text.trim(), ...(projectId ? { projectId } : {}) })
}

/** Ajoute une photo (déjà compressée) à une note. */
export async function addNotePhoto(noteId: string, blob: Blob, meta: { width?: number; height?: number } = {}): Promise<string> {
  const db = currentDb()
  const id = uid()
  await db.attachments.add({ id, blob, mime: blob.type || 'image/jpeg', bytes: blob.size, ...meta, createdAt: nowIso() })
  const n = await db.notes.get(noteId)
  if (n) await db.notes.update(noteId, { attachmentIds: [...n.attachmentIds, id], updatedAt: nowIso() })
  return id
}

/** Insère un texte (dictée) à la position du curseur, avec les espaces qu'il faut. */
export function insertAt(body: string, pos: number, text: string): { value: string; cursor: number } {
  const before = body.slice(0, pos)
  const after = body.slice(pos)
  const sep = before && !/\s$/.test(before) ? ' ' : ''
  const tail = after && !/^\s/.test(after) ? ' ' : ''
  const value = `${before}${sep}${text}${tail}${after}`
  return { value, cursor: before.length + sep.length + text.length }
}

/**
 * Consigne « note » (raccourci « Note rapide », « Jarvis note : … » dicté à Siri) : le texte va tel quel
 * dans une note, sans IA. Renvoie le corps de la note, ou null si ce n'est pas une note rapide.
 */
export function quickNoteBody(consigne: string, contenu = ''): string | null {
  const c = consigne.trim()
  if (/^(?:en |une |nouvelle |(?:prends?|fais|crée|cree) (?:une )?)?note(?: rapide)?[\s.!]*$/i.test(c)) return contenu.trim() || null
  const inline = /^(?:nouvelle |une )?note(?: rapide)?\s*[:,–-]\s*([\s\S]+)$/i.exec(c)
  if (inline) return [inline[1].trim(), contenu.trim()].filter(Boolean).join('\n\n')
  return null
}
