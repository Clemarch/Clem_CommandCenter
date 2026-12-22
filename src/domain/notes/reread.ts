/**
 * V0.54 : relire le lien d'une note mal lue. Une publication Instagram dont la note n'a gardé que l'écran
 * « Voir cette publication dans l'appli », ou un partage rangé à la main avec son en-tête technique
 * (« Jarvis --- [Reel Instagram : … ») : le lien est relu par la boîte aux lettres et la note devient
 * le récap des infos importantes, avec sa source. Projet, photos et tags restent ; Annuler remet l'ancienne.
 */
import type { Note } from '../../db/types'
import { currentDb, saveNote } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import type { AiEndpoint } from '../jarvis/ai'
import { sharedNote, splitCapture } from '../jarvis/capture'
import { findLink, pageAsContent, readLink } from '../jarvis/link'

/** Écran de connexion d'une appli (Instagram surtout) : rien d'utile. Même règle que worker/mailbox.js. */
export function isLoginWall(t: string): boolean {
  const s = t.trim()
  return s.length < 900 && /voir cette publication dans l.appli|utilisez l.appli pour voir|see this post in the app|use the app to see|ouvrir instagram|open instagram|connectez-vous à instagram|log in to (?:see|continue)/i.test(s)
}

/** Le lien à relire, si la note en a besoin : écran de connexion, ou partage brut. */
export function rereadLink(note: Pick<Note, 'title' | 'body'>): string | undefined {
  const text = `${note.title}\n${note.body}`
  const link = findLink(note.body) ?? findLink(note.title)
  if (!link) return undefined
  const raw = /^Jarvis\b[^\n]*\n-{3,}\n/.test(note.body) || /^Jarvis\s+-{3,}/.test(note.title) || /^\[(?:Reel Instagram|Publication Instagram|Page web) : /.test(note.body.trim())
  return raw || isLoginWall(text) ? link : undefined
}

export async function rereadNote(id: string, ep: AiEndpoint | null, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string; undo?: Undo }> {
  const db = currentDb()
  const note = await db.notes.get(id)
  if (!note) return { ok: false, message: 'Note introuvable' }
  const link = rereadLink(note)
  if (!link) return { ok: false, message: 'Rien à relire dans cette note' }
  if (!ep) return { ok: false, message: 'Relecture impossible hors ligne ou sans IA' }
  const page = await readLink(ep, link, fetchImpl)
  if (!page) return { ok: false, message: 'Le lien reste illisible : Instagram ne laisse pas lire cette publication. Ajoute une capture d’écran à la note.' }
  const contenu = pageAsContent(page)
  const read = sharedNote(contenu)
  // Ce que tu avais écrit en consigne (« dessin », « pour la plongée ») reste en tête
  const consigne = splitCapture(note.body)?.consigne
  const body = [consigne ? `Consigne : ${consigne}` : '', read?.body ?? contenu].filter(Boolean).join('\n\n')
  const log = new UndoLog()
  await saveNote({ id, title: read?.title ?? page.title ?? note.title, body }, log)
  return { ok: true, message: `Note relue : ${read?.title ?? page.title}`, undo: () => log.undo() }
}
