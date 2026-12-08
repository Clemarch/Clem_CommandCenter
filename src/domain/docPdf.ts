/**
 * Un PDF quelconque importé dans le Cockpit (V0.23) : facture, courrier, devis, compte rendu…
 * Claude le lit (scans compris) et en fait une note avec le PDF joint ; sans Claude, le texte est extrait sur l'iPhone.
 * Les actions qu'il demande deviennent ensuite des tâches (dates, montants, échéances), avec Annuler.
 */
import { currentDb, saveNote } from './actions'
import { nowIso, uid } from '../lib/ids'
import { UndoLog, type Undo } from './actions/undo'

export interface DocImport { ok: boolean; message: string; noteId?: string; title?: string; byAi?: boolean; undo?: Undo }

export const PDF_CONSIGNE = 'Lis ce document et réponds en français, en Markdown, sans préambule. Première ligne : « # » suivi d’un titre court et parlant (type de document, émetteur, objet). Puis « ## L’essentiel » : 3 à 6 puces (qui, quoi, montants, références). Puis « ## À faire » : chaque action demandée avec sa date limite, ou « Rien à faire ». Puis « ## Dates » si le document en contient. Enfin « ## Texte du document » : la retranscription fidèle de tout ce qui est utile (tableaux en Markdown). Recopie exactement noms, montants et références.'
const BODY_MAX = 30_000

export interface DocDeps {
  toText?: (b: Blob) => Promise<string>
  /** Claude lit le PDF ; null quand il n'est pas réglé (on se contente du texte extrait). */
  read?: (b: Blob) => Promise<string | null>
}

/** `deps` est injecté pour les tests (pdf.js et le réseau ne tournent pas ici). */
export async function importDocPdf(file: Blob, name: string, deps: DocDeps = {}, text?: string): Promise<DocImport> {
  const raw = text ?? (await (deps.toText ?? (await import('../lib/pdf')).pdfToText)(file).catch(() => ''))
  let read: string | null = null
  try { read = deps.read ? await deps.read(file) : null } catch { read = null }
  const base = name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'Document PDF'
  if (!read && raw.trim().length < 40) {
    return { ok: false, message: 'Ce PDF ne contient pas de texte lisible (scan ?). Règle Claude dans Réglages › Jarvis pour le lire.' }
  }
  const title = (read?.match(/^#\s+(.+)$/m)?.[1] ?? base).trim().slice(0, 120)
  const summary = read ? read.replace(/^#\s+.+\n?/m, '').trim() : ''
  const clean = raw.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const body = [summary, clean && !/^##\s+Texte du document/m.test(summary) ? `## Texte du PDF\n${clean.length > BODY_MAX ? `${clean.slice(0, BODY_MAX)}\n…` : clean}` : ''].filter(Boolean).join('\n\n')
  const db = currentDb()
  const log = new UndoLog()
  const id = uid()
  await db.attachments.add({ id, blob: file, mime: file.type || 'application/pdf', bytes: file.size, createdAt: nowIso() })
  log.created(db.attachments, id)
  const note = await saveNote({ title, body, attachmentIds: [id] }, log)
  return {
    ok: true, noteId: note.id, title, byAi: Boolean(read),
    message: `Note « ${title} » créée${read ? ', lue par Claude' : ''}, PDF joint`,
    undo: () => log.undo(),
  }
}
