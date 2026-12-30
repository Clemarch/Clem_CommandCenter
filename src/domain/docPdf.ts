/**
 * PDF joints aux notes (V0.23) : un PDF (facture, courrier, devis, billet…) s'insère dans une note et se lit
 * dans l'app. Capture › PDF crée une note ; dans une note, « Joindre un PDF » l'ajoute.
 * V0.25 : son texte, extrait sur l'iPhone, est gardé avec lui : Jarvis peut le lire (et en tirer événements et tâches).
 */
import { currentDb, saveNote } from './actions'
import { nowIso, uid } from '../lib/ids'
import { UndoLog, type Undo } from './actions/undo'
import type { DocMail } from './docFiling'
import { isTransport } from './program'
import type { DocDate, DocFacts } from './docRead'

export interface DocImport { ok: boolean; message: string; noteId?: string; docId?: string; title?: string; /** V0.64 : le projet où il est rangé. */ project?: { id: string; name: string }; undo?: Undo }
export interface DocOptions { projectId?: string; /** Reçu par e-mail : l'objet, et le titre de ce que Jarvis en a tiré. */ mail?: DocMail & { made?: string }; /** V0.65 : le trajet ou rendez-vous que Jarvis en a tiré. */ about?: DocDate; /** V0.71 : reçu tout seul (raccourci, relance) : le même fichier n'est gardé qu'une fois. */ once?: boolean; title?: string; /** V0.71 : `false` : tu demandes toi-même à Jarvis de le lire, même sensible. */ lock?: boolean }
/** V0.71 : ces papiers sont verrouillés d'office : l'IA ne les lit que si tu l'autorises sur leur fiche. */
const SENSITIVE = new Set<string>(['health', 'admin'])
/** V0.74 : la banque, les impôts et la paie aussi, quel que soit leur genre. Un IBAN seul ne suffit pas : toute facture en porte un. */
const MONEY = /relev[ée]s? d['’]identit[ée] bancaire|relev[ée]s? de comptes?|avis d['’]imp[oô]t|avis d['’]imposition|bulletin de (?:paie|salaire)|fiche de paie/i
export const PDF_MAX = 30 * 1024 * 1024

export const isImageFile = (f: { type: string }, name = '') => /^image\//i.test(f.type) || /\.(?:png|jpe?g|heic|webp)$/i.test(name)
const nameOf = (name: string) => name.replace(/\.[a-z][a-z0-9]{1,7}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Document'

async function store(file: Blob, name: string, log: UndoLog, text?: string): Promise<string> {
  if (file.size > PDF_MAX) throw new Error('Fichier trop lourd (30 Mo au plus)')
  const db = currentDb()
  const id = uid()
  await db.attachments.add({ id, blob: file, mime: file.type || 'application/pdf', bytes: file.size, name, createdAt: nowIso(), ...(text !== undefined ? { text } : {}) })
  log.created(db.attachments, id)
  return id
}

/**
 * Nouveau document : le fichier (PDF, image, Word, tableur… V0.71), porté par une note sans texte (elle n'apparaît que dans Documents).
 * V0.65 : un billet en image est un document aussi.
 * V0.64 : il est rangé dans son projet quand il est évident, et un même PDF reçu deux fois n'est gardé qu'une fois.
 */
export async function importDocPdf(file: Blob, name: string, text?: string, opts: DocOptions = {}): Promise<DocImport> {
  const db = currentDb()
  const filing = await import('./docFiling')
  const twin = opts.once || (opts.mail && (text || isImageFile(file, name) || !/pdf/i.test(file.type))) ? await sameDoc(file, name, text ?? '') : undefined
  if (twin) {
    if (opts.about) await filing.addToCard(twin.docId, { about: opts.about })
    const p = twin.projectId ? await db.projects.get(twin.projectId) : undefined
    return { ok: true, noteId: twin.id, docId: twin.docId, title: twin.title, ...(p ? { project: { id: p.id, name: p.name } } : {}), message: `« ${twin.title} » est déjà dans tes documents` }
  }
  const log = new UndoLog()
  const image = isImageFile(file, name)
  const other = !image && !/pdf/i.test(file.type || 'application/pdf')
  const { readDoc } = await import('./docRead')
  const facts: DocFacts = text ? readDoc(text, name, new Date()) : { type: image ? readDoc('', `${opts.mail?.subject ?? ''} ${name}`, new Date()).type : 'other', dates: [] }
  if (opts.about) {
    if (facts.type === 'other') facts.type = isTransport(opts.about.text) ? 'ticket' : 'booking'
    facts.dates = [...facts.dates, opts.about]
  }
  const title = opts.title ? opts.title.slice(0, 100) : opts.mail ? filing.docTitle({ subject: opts.mail.subject, file: name, ...facts, ...(text ? { text } : {}), ...(opts.mail.made ? { made: opts.mail.made } : {}) }) : image && /^(?:IMG|DSC|PXL|image|photo|FullSizeRender)[\s_-]?\d*\b/i.test(name) ? `Image du ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}` : nameOf(name)
  const project = opts.projectId ? await db.projects.get(opts.projectId) : (await filing.projectForDoc({ title, ...facts, ...(text ? { text } : {}) })).project
  const id = await store(file, name, log, text)
  const note = await saveNote({ title, body: '', attachmentIds: [id], ...(project ? { projectId: project.id } : {}) }, log)
  if (opts.mail) { const { subject, at, from } = opts.mail; await filing.addToCard(id, { mail: { subject, at, ...(from ? { from } : {}) } }) }
  if (opts.about) await filing.addToCard(id, { about: opts.about })
  // Une image n'a pas de texte à lire : sa fiche est faite d'après son nom et ce que Jarvis en a tiré
  if (image) await filing.addToCard(id, { v: (await import('./docs')).VERSION, ...facts, image: true, ...(text ? {} : { scan: true }) })
  if (other) await filing.addToCard(id, { file: true })
  // V0.52 : sa fiche (type, dates, montant) est lue tout de suite ; sans texte fourni, à l'ouverture des documents
  if (text !== undefined && !image) await import('./docs').then((d) => d.readMissing(new Date(), [id])).catch(() => {})
  const locked = opts.lock !== false && !image && (SENSITIVE.has(facts.type) || MONEY.test(`${name} ${(text ?? '').slice(0, 3000)}`))
  if (locked) await filing.addToCard(id, { locked: true })
  return { ok: true, noteId: note.id, docId: id, title, ...(project ? { project: { id: project.id, name: project.name } } : {}), message: `« ${title} » est dans tes documents${project ? `, projet ${project.name}` : ''}${locked ? ' (verrouillé pour l’IA)' : ''}`, undo: () => log.undo() }
}

/** Le même PDF (taille et texte identiques), déjà porté par un document. */
async function sameDoc(file: Blob, name: string, text: string) {
  const db = currentDb()
  const same = await db.attachments.filter((a) => a.bytes === file.size && (text ? a.text === text : a.mime === file.type && a.name === name)).toArray()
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
