/**
 * V0.57 : notes de Reels et de publications lisibles.
 * - RECAP_SYSTEM : la consigne du récap (même texte que RECAP_PROMPT dans worker/mailbox.js).
 * - repairSharedNote(s) : une note restée brute (« Jarvis dessin --- [Reel Instagram : Titre : Reel de @… »,
 *   légende et transcription recopiées) ou réduite à l'écran de connexion d'Instagram est remise au propre
 *   d'office : titre lisible, « En bref », points à retenir, source. Projet, photos et tags restent ; Annuler.
 * - noteSource : la ligne « Source : @compte · lien » d'une note, montrée en fiche en tête de la note.
 */
import type { Note } from '../../db/types'
import { currentDb, getMeta, saveNote, setMeta } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import type { AiEndpoint } from '../jarvis/ai'
import { sharedNote, splitCapture } from '../jarvis/capture'
import { isLoginWall, rereadLink, rereadNote } from './reread'

// Même consigne que worker/mailbox.js (RECAP_PROMPT) : garder les deux en phase
export const RECAP_SYSTEM = `Tu fais le récap d'un Reel ou d'une publication Instagram pour une app personnelle de notes.
On te donne ce qui a été lu : titre, légende, transcription de l'audio, description de l'image.
Écris en français, court, sans rien inventer, en Markdown, dans cet ordre :
# Titre de 3 à 7 mots qui dit le sujet, lisible (ex. « Dessiner un requin en 5 traits », « 3 réglages Safari d'iOS 27.3 », « Plongée et hôtel à Rasdhoo ») ; jamais « Reel de @compte »
En bref : une seule phrase qui dit de quoi il s'agit.
## À retenir
2 à 6 puces « - » : seulement l'utile (idées, conseils, chiffres, noms).
## Étapes
(seulement pour un tutoriel, une méthode ou une recette) étapes numérotées « 1. », une ligne chacune.
## Pratique
(seulement si c'est donné) lieu et adresse, prix, horaires, lien ou appli à utiliser.
Les appels de l'auteur (s'abonner, commenter un mot, liker, « lien en bio », DM) : une seule ligne en fin, « Appel de l'auteur : commenter SAFARI pour recevoir le pas-à-pas en DM. », ou rien s'ils n'apportent rien.
Pas de recopie de la légende ou de la transcription, pas de hashtags, pas d'emojis, pas de likes. Si le contenu ne dit rien d'utile, réponds exactement « RIEN ».`

const RAW_HEAD = /^\[(?:Reel Instagram|Publication Instagram|Page web) : /

/** Note de partage restée brute : en-tête « Jarvis … --- », ou bloc lu recopié tel quel. */
export function isRawShare(note: Pick<Note, 'title' | 'body'>): boolean {
  const body = note.body.trim()
  const contenu = splitCapture(body)?.contenu ?? body
  return RAW_HEAD.test(contenu) && (/^Jarvis\b/.test(body) || /^Jarvis\b|\[(?:Reel|Publication|Page) /.test(note.title) || /^(?:Légende|Transcription de l'audio du Reel) : /m.test(contenu))
}

/** La note a besoin d'être remise au propre (brute, ou réduite à l'écran de connexion d'Instagram). */
export function needsRepair(note: Pick<Note, 'title' | 'body'>): boolean {
  return isRawShare(note) || (isLoginWall(`${note.title}\n${note.body}`) && Boolean(rereadLink(note)))
}

export interface Repaired { id: string; title: string; undo: Undo }

/** Remet une note au propre. null : rien à faire, ou l'IA n'est pas là (on réessaiera). */
export async function repairSharedNote(id: string, ep: AiEndpoint | null, fetchImpl: typeof fetch = fetch): Promise<Repaired | null> {
  const db = currentDb()
  const note = await db.notes.get(id)
  if (!note || note.deletedAt || !needsRepair(note) || !ep) return null
  if (!isRawShare(note)) {
    // L'écran de connexion d'Instagram : le lien est relu
    const r = await rereadNote(id, ep, fetchImpl)
    return r.ok && r.undo ? { id, title: (await db.notes.get(id))?.title ?? note.title, undo: r.undo } : null
  }
  const contenu = splitCapture(note.body.trim())?.contenu ?? note.body.trim()
  let withRecap = contenu
  if (!/^Récap :\n/m.test(contenu)) {
    const { aiText } = await import('../jarvis/notesAi')
    let recap = ''
    try { recap = await aiText(ep, RECAP_SYSTEM, contenu.slice(0, 6000), { maxTokens: 900, fetchImpl, tier: 'fast', feature: 'recap' }) } catch { return null }
    recap = recap.replace(/^```(?:markdown|md)?\s*\n|\n```\s*$/g, '').trim()
    if (!recap || /^«?\s*RIEN\b/i.test(recap)) return null
    const lines = contenu.split('\n')
    // Le récap se place après les lignes Titre / Site, comme la boîte aux lettres le fait
    const at = Math.max(1, lines.findIndex((l, i) => i > 0 && !/^(?:Titre|Site) : /.test(l)))
    withRecap = [...lines.slice(0, at), `Récap :\n${recap}\nFin du récap.`, ...lines.slice(at)].join('\n')
  }
  const read = sharedNote(withRecap)
  if (!read) return null
  const log = new UndoLog()
  await saveNote({ id, title: read.title, body: read.body }, log)
  return { id, title: read.title, undo: () => log.undo() }
}

/**
 * Remet au propre les notes brutes (10 par passage). Une note qui échoue deux fois n'est plus retentée.
 * Renvoie les notes réparées et de quoi tout annuler.
 */
export async function repairSharedNotes(ep: AiEndpoint | null, fetchImpl: typeof fetch = fetch): Promise<{ repaired: Repaired[]; undo: Undo }> {
  const none = { repaired: [], undo: async () => {} }
  if (!ep) return none
  const db = currentDb()
  const tried = (await getMeta<Record<string, number>>('sharedRepairTried')) ?? {}
  const todo = (await db.notes.filter((n) => !n.deletedAt && !n.notebook && (tried[n.id] ?? 0) < 2 && needsRepair(n)).toArray()).slice(0, 10)
  if (!todo.length) return none
  const repaired: Repaired[] = []
  for (const n of todo) {
    const r = await repairSharedNote(n.id, ep, fetchImpl).catch(() => null)
    if (r) repaired.push(r)
    else tried[n.id] = (tried[n.id] ?? 0) + 1
  }
  await setMeta('sharedRepairTried', tried)
  return { repaired, undo: async () => { for (const r of [...repaired].reverse()) await r.undo() } }
}

/** La source d'une note de partage (« Source : @compte · lien ») et le texte sans cette ligne. */
export function noteSource(body: string): { author?: string; url: string; kind: 'reel' | 'post' | 'web'; rest: string } | null {
  const m = body.match(/\n*^Source : (?:(@[\w.]+) · )?(https?:\/\/\S+)\s*$/m)
  if (!m) return null
  const url = m[2]
  const kind = /instagram\.com\/(?:reel|reels|tv)\//i.test(url) ? 'reel' : /instagram\.com\//i.test(url) ? 'post' : 'web'
  return { ...(m[1] ? { author: m[1] } : {}), url, kind, rest: (body.slice(0, m.index) + body.slice((m.index ?? 0) + m[0].length)).trim() }
}
