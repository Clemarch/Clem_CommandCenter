/**
 * Lecture complète d'une note (V0.25) : son texte et celui de ses PDF joints.
 *
 * Avant, Jarvis ne voyait que les titres (commandes) ou 450 caractères (questions), et jamais un PDF :
 * une note créée depuis un PDF a un corps vide, tout est dans la pièce jointe. Le texte d'un PDF est
 * extrait une seule fois, sur l'iPhone (pdf.js, hors ligne, 0 €), puis gardé avec la pièce jointe.
 */
import type { Note } from '../../db/types'
import { currentDb } from '../actions'
import { aiBlocked } from '../docLock'
import { passages, WHOLE_DOC } from './passages'

export { WHOLE_DOC }
export const LOCKED = '[Document verrouillé : l’utilisateur ne veut pas que l’IA le lise]'

export type PdfReader = (blob: Blob) => Promise<string>
let reader: PdfReader | null = null
/** Tests : remplace pdf.js (indisponible sous Node). */
export function setPdfReader(r: PdfReader | null): void { reader = r }
const readPdf: PdfReader = async (blob) => (reader ?? (await import('../../lib/pdf')).pdfToText)(blob)

/** Le texte d'un PDF avec ses sauts de page (\f). */
export const readPdfPages = (blob: Blob): Promise<string> => readPdf(blob)

/** Texte d'une pièce jointe PDF, extrait au besoin et gardé pour la prochaine fois. '' si illisible. V0.65 : celui d'une image déjà lue aussi. */
export async function attachmentText(id: string): Promise<{ name: string; text: string } | null> {
  const db = currentDb()
  const a = await db.attachments.get(id)
  if (a && /^image\//i.test(a.mime) && a.text) return { name: a.name ?? 'image', text: a.text }
  // V0.71 : Word, tableur, billet Wallet… : leur texte est lu à l'arrivée
  if (!a || (!/pdf/i.test(a.mime) && (/^(?:image|audio|video)\//i.test(a.mime) || typeof a.text !== 'string'))) return null
  const name = a.name ?? 'document.pdf'
  if (typeof a.text === 'string') return { name, text: a.text }
  let text = ''
  try { text = (await readPdf(a.blob)).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() } catch { text = '' }
  // Gardé même vide : un PDF scanné (images seules) n'est pas relu à chaque demande
  // V0.72 : les sauts de page restent, l'index en a besoin pour dire la page
  await db.attachments.update(id, { text })
  return { name, text }
}

/** V0.72 : chaque page annoncée, pour que Jarvis puisse la citer. */
const withPages = (text: string): string => text.split('\f').map((p, i) => (i ? `[page ${i + 1}]\n${p.trim()}` : p.trim())).join('\n')

/** Le contenu d'une note, PDF compris. Trop long pour `max` : les passages qui répondent à `about.query` (V0.51), sinon le début. */
export async function noteContent(n: Pick<Note, 'title' | 'body' | 'attachmentIds'>, max = 8000, about?: { query: string; now?: Date }): Promise<string> {
  const { files, notes } = await aiBlocked()
  // V0.52 : note tirée d'un carnet verrouillé
  if ('id' in n && notes.has((n as Note).id)) return LOCKED
  const parts: string[] = []
  if (n.body.trim()) parts.push(n.body.trim())
  for (const id of n.attachmentIds ?? []) {
    if (files.has(id)) { parts.push(LOCKED); continue }
    const t = await attachmentText(id)
    if (!t) continue
    parts.push(t.text ? `[PDF joint « ${t.name} »]\n${withPages(t.text)}` : `[PDF joint « ${t.name} » : sans texte lisible (scan ?)]`)
  }
  const all = parts.join('\n\n')
  if (about && all.length > max) return passages(all, about.query, max, about.now)
  return all.length > max ? `${all.slice(0, max)}\n[…coupé]` : all
}

/** A-t-elle un PDF ? (pour dire « je lis le PDF » plutôt que « la note est vide »). */
export const hasPdf = async (n: Pick<Note, 'attachmentIds'>): Promise<boolean> => {
  if (!n.attachmentIds?.length) return false
  const all = await currentDb().attachments.bulkGet(n.attachmentIds)
  return all.some((a) => a && (/pdf/i.test(a.mime) || (Boolean(a.text) && !/^(?:image|audio|video)\//i.test(a.mime))))
}
