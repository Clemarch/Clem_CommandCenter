/**
 * Réunir des notes (V0.24) : « fusionne toutes mes notes sur la Thaïlande ».
 * Les notes visées (citées, ou retrouvées par un mot dans leur titre, leur texte, leurs tags ou leur projet)
 * deviennent une seule note : chaque note devient une section, les PDF et photos suivent. Les originales
 * partent à l'archive. Tout est annulable.
 */
import { currentDb, saveNote } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import { nowIso } from '../../lib/ids'
import { stripAccents } from '../../lib/text'
import type { Note } from '../../db/types'

const norm = (s: string) => stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()

/** Notes qui parlent de `query` : le mot (ou sa racine) dans le titre, le texte, un tag ou le nom du projet. */
export async function notesAbout(query: string): Promise<Note[]> {
  const db = currentDb()
  const words = norm(query).split(' ').filter((w) => w.length >= 3 && !['les', 'des', 'sur', 'pour', 'notes', 'note', 'mes', 'toutes'].includes(w))
  if (!words.length) return []
  const projects = new Map((await db.projects.toArray()).map((p) => [p.id, p.name]))
  const roots = words.map((w) => w.slice(0, Math.max(4, w.length - 2)))
  return (await db.notes.toArray()).filter((n) => {
    if (n.deletedAt) return false
    const hay = ` ${norm(`${n.title} ${n.body} ${n.tags.join(' ')} ${n.projectId ? projects.get(n.projectId) ?? '' : ''}`)} `
    return roots.every((r) => hay.includes(` ${r}`))
  })
}

export async function mergeNotes(opts: { noteIds?: string[]; query?: string; title?: string; projectId?: string }): Promise<{ ok: boolean; message: string; undo?: Undo; noteId?: string; count: number }> {
  const db = currentDb()
  const byId = (await db.notes.bulkGet(opts.noteIds ?? [])).filter((n): n is Note => Boolean(n && !n.deletedAt))
  const found = opts.query ? await notesAbout(opts.query) : []
  const seen = new Set<string>()
  const notes = [...byId, ...found].filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  if (notes.length < 2) {
    return { ok: false, count: notes.length, message: notes.length ? `Une seule note trouvée${opts.query ? ` sur « ${opts.query} »` : ''} : rien à réunir` : `Aucune note trouvée${opts.query ? ` sur « ${opts.query} »` : ''}` }
  }
  const log = new UndoLog()
  const title = opts.title?.trim() || (opts.query ? `${opts.query[0].toUpperCase()}${opts.query.slice(1)} : notes réunies` : `${notes[0].title} (réunies)`)
  const body = notes.map((n) => `## ${n.title || 'Sans titre'}\n\n${n.body.trim()}`).join('\n\n')
  const projects = [...new Set(notes.map((n) => n.projectId).filter(Boolean))]
  const merged = await saveNote({ title, body, attachmentIds: [...new Set(notes.flatMap((n) => n.attachmentIds))], projectId: opts.projectId ?? (projects.length === 1 ? projects[0] : undefined) }, log)
  const tags = [...new Set(notes.flatMap((n) => n.tags))]
  if (tags.length) await db.notes.update(merged.id, { tags })
  for (const n of notes) {
    await log.track(db.notes, n.id)
    await db.notes.update(n.id, { deletedAt: nowIso(), updatedAt: nowIso() })
  }
  return { ok: true, count: notes.length, noteId: merged.id, undo: () => log.undo(), message: `${notes.length} notes réunies dans « ${title} » (les originales sont à l’archive)` }
}
