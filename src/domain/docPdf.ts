/**
 * PDF joints aux notes (V0.23) : un PDF (facture, courrier, devis, billet…) s'insère dans une note et se lit
 * dans l'app. Capture › PDF crée une note ; dans une note, « Joindre un PDF » l'ajoute.
 * V0.25 : son texte, extrait sur l'iPhone, est gardé avec lui : Jarvis peut le lire (et en tirer événements et tâches).
 */
import { currentDb, saveNote } from './actions'
import { nowIso, uid } from '../lib/ids'
import { UndoLog, type Undo } from './actions/undo'

export interface DocImport { ok: boolean; message: string; noteId?: string; docId?: string; title?: string; undo?: Undo }
export const PDF_MAX = 30 * 1024 * 1024

const nameOf = (name: string) => name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Document PDF'

async function store(file: Blob, name: string, log: UndoLog, text?: string): Promise<string> {
  if (file.size > PDF_MAX) throw new Error('PDF trop lourd (30 Mo au plus)')
  const db = currentDb()
  const id = uid()
  await db.attachments.add({ id, blob: file, mime: file.type || 'application/pdf', bytes: file.size, name, createdAt: nowIso(), ...(text !== undefined ? { text } : {}) })
  log.created(db.attachments, id)
  return id
}

/** Nouvelle note au nom du fichier, PDF joint. */
export async function importDocPdf(file: Blob, name: string, text?: string): Promise<DocImport> {
  const log = new UndoLog()
  const title = nameOf(name)
  const id = await store(file, name, log, text)
  const note = await saveNote({ title, body: '', attachmentIds: [id] }, log)
  // V0.52 : sa fiche (type, dates, montant) est lue tout de suite ; sans texte fourni, à l'ouverture des documents
  if (text !== undefined) await import('./docs').then((d) => d.readMissing(new Date(), [id])).catch(() => {})
  return { ok: true, noteId: note.id, docId: id, title, message: `« ${title} » est dans tes documents`, undo: () => log.undo() }
}

/** Joint un PDF à une note existante. */
export async function attachPdfToNote(noteId: string, file: Blob, name: string): Promise<{ undo: Undo }> {
  const db = currentDb()
  const log = new UndoLog()
  await log.track(db.notes, noteId)
  const note = await db.notes.get(noteId)
  if (!note) throw new Error('Note introuvable')
  const id = await store(file, name, log)
  await db.notes.update(noteId, { attachmentIds: [...note.attachmentIds, id], updatedAt: nowIso() })
  return { undo: () => log.undo() }
}

/** Retire une pièce jointe d'une note (le fichier part avec le ménage de la corbeille). */
export async function detachFromNote(noteId: string, attachmentId: string): Promise<{ undo: Undo }> {
  const db = currentDb()
  const log = new UndoLog()
  await log.track(db.notes, noteId)
  const note = await db.notes.get(noteId)
  if (note) await db.notes.update(noteId, { attachmentIds: note.attachmentIds.filter((a) => a !== attachmentId), updatedAt: nowIso() })
  return { undo: () => log.undo() }
}
