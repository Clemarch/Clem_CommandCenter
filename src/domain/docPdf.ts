/**
 * PDF joints aux notes (V0.23) : un PDF (facture, courrier, devis, billet…) s'insère dans une note et se lit
 * dans l'app. Capture › PDF crée une note ; dans une note, « Joindre un PDF » l'ajoute.
 * V0.25 : son texte, extrait sur l'iPhone, est gardé avec lui : Jarvis peut le lire (et en tirer événements et tâches).
 */
import { currentDb, saveNote } from './actions'
import { nowIso, uid } from '../lib/ids'
import { UndoLog, type Undo } from './actions/undo'
import type { DocMail } from './docFiling'

export interface DocImport { ok: boolean; message: string; noteId?: string; docId?: string; title?: string; /** V0.64 : le projet où il est rangé. */ project?: { id: string; name: string }; undo?: Undo }
export interface DocOptions { projectId?: string; /** Reçu par e-mail : l'objet, et le titre de ce que Jarvis en a tiré. */ mail?: DocMail & { made?: string } }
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

/**
 * Nouveau document : le PDF, porté par une note sans texte (elle n'apparaît que dans Documents).
 * V0.64 : il est rangé dans son projet quand il est évident, et un même PDF reçu deux fois n'est gardé qu'une fois.
 */
export async function importDocPdf(file: Blob, name: string, text?: string, opts: DocOptions = {}): Promise<DocImport> {
  const db = currentDb()
  const filing = await import('./docFiling')
  const twin = opts.mail && text ? await sameDoc(file, text) : undefined
  if (twin) {
    const p = twin.projectId ? await db.projects.get(twin.projectId) : undefined
    return { ok: true, noteId: twin.id, docId: twin.docId, title: twin.title, ...(p ? { project: { id: p.id, name: p.name } } : {}), message: `« ${twin.title} » est déjà dans tes documents` }
  }
  const log = new UndoLog()
  const facts = text ? (await import('./docRead')).readDoc(text, name, new Date()) : { type: 'other' as const, dates: [] }
  const title = opts.mail ? filing.docTitle({ subject: opts.mail.subject, file: name, ...facts, ...(text ? { text } : {}), ...(opts.mail.made ? { made: opts.mail.made } : {}) }) : nameOf(name)
  const project = opts.projectId ? await db.projects.get(opts.projectId) : (await filing.projectForDoc({ title, ...facts, ...(text ? { text } : {}) })).project
  const id = await store(file, name, log, text)
  const note = await saveNote({ title, body: '', attachmentIds: [id], ...(project ? { projectId: project.id } : {}) }, log)
  if (opts.mail) { const { subject, at, from } = opts.mail; await filing.noteMail(id, { subject, at, ...(from ? { from } : {}) }) }
  // V0.52 : sa fiche (type, dates, montant) est lue tout de suite ; sans texte fourni, à l'ouverture des documents
  if (text !== undefined) await import('./docs').then((d) => d.readMissing(new Date(), [id])).catch(() => {})
  return { ok: true, noteId: note.id, docId: id, title, ...(project ? { project: { id: project.id, name: project.name } } : {}), message: `« ${title} » est dans tes documents${project ? `, projet ${project.name}` : ''}`, undo: () => log.undo() }
}

/** Le même PDF (taille et texte identiques), déjà porté par un document. */
async function sameDoc(file: Blob, text: string) {
  const db = currentDb()
  const same = await db.attachments.filter((a) => a.bytes === file.size && a.text === text).toArray()
  if (!same.length) return undefined
  const n = await db.notes.filter((x) => !x.deletedAt && !x.body.trim() && x.attachmentIds?.length === 1 && same.some((a) => a.id === x.attachmentIds[0])).first()
  return n && { ...n, docId: n.attachmentIds[0] }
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
