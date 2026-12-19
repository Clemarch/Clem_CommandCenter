/**
 * V0.45 : une note sans titre en reçoit un, une fois écrite (en quittant la note, ou à l'arrivée d'une note dictée).
 * Haiku lit le début de la note et propose 2 à 6 mots ; sans IA (hors ligne, IA coupée), la première phrase, raccourcie.
 * Le titre donné à la main n'est jamais remplacé. Annuler le retire.
 */
import type { Note } from '../../db/types'
import { currentDb } from '../actions'
import { plainText } from '../../lib/markdown'
import type { AiEndpoint } from '../jarvis/ai'

/** Pas de titre pour 2 mots : la note se lit déjà d'un coup d'œil. */
const MIN_WORDS = 4
const FILLER = /^(?:(?:alors|bon|euh|donc|ok|bref|voil[aà]|jarvis)\b[\s,:.!-]*)+/i
/** Petits mots qui ne finissent pas un titre (« … pour le devis de la »). */
const DANGLING = /^(?:de|du|des|la|le|les|l'|un|une|et|ou|pour|par|avec|sur|dans|au|aux|à|a|en|d'|mon|ma|mes|son|sa|ses)$/i

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w))

/** Titre sans IA : la première phrase utile, coupée à 7 mots, sans ponctuation finale. */
export function localTitle(body: string): string {
  const text = plainText(body).replace(/https?:\/\/\S+/g, ' ').trim()
  const first = (text.split(/\n|(?<=[.!?])\s/).map((l) => l.replace(FILLER, '').trim()).find((l) => words(l).length >= 1) ?? '')
  // « Idée pour le vlog : filmer… » : ce qui précède les deux-points est déjà un titre
  const head = first.split(/\s:\s|:\s/)[0]
  const src = words(head).length >= 2 && head.length < first.length ? head : first
  const w = src.split(/\s+/).filter(Boolean)
  const kept = w.slice(0, 7)
  while (kept.length > 2 && DANGLING.test(kept[kept.length - 1])) kept.pop()
  const cut = kept.join(' ').replace(/[\s,;:.!?…-]+$/, '')
  return cap(cut.slice(0, 60)) + (w.length > kept.length ? '…' : '')
}

/** Une note a besoin d'un titre : aucun donné, et assez de texte pour en tirer un. */
export function needsTitle(n: Pick<Note, 'title' | 'body' | 'deletedAt'>): boolean {
  return !n.deletedAt && !n.title.trim() && words(plainText(n.body)).length >= MIN_WORDS
}

const SYSTEM = `Tu donnes un titre à une note personnelle en français, pour la retrouver dans une liste sur iPhone.
Réponds en JSON seul : {"title":"…"} : 2 à 6 mots, le sujet concret (nom propre, objet, lieu), sans verbe d'amorce ("Note sur", "Idée de"), sans guillemets ni point final, sans emoji. N'invente rien.`

/** Titre par Haiku (toujours Haiku, même si Jarvis est réglé sur Sonnet : quelques dixièmes de centime). */
export async function aiTitle(ep: AiEndpoint, body: string, fetchImpl?: typeof fetch): Promise<string | null> {
  const { aiText } = await import('../jarvis/notesAi')
  try {
    const raw = await aiText({ ...ep, engine: 'auto' }, SYSTEM, plainText(body).slice(0, 1500), { json: true, maxTokens: 60, fetchImpl, tier: 'fast', feature: 'titre-note' })
    const t = (JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { title?: unknown }).title
    if (typeof t !== 'string') return null
    const clean = t.replace(/^["«\s]+|["»\s.]+$/g, '').replace(/\s+/g, ' ').trim()
    return clean && words(clean).length <= 10 ? cap(clean.slice(0, 70)) : null
  } catch { return null }
}

/**
 * Donne un titre à la note si elle n'en a pas. Renvoie le titre et de quoi l'annuler, ou null.
 * `ep` : null pour rester sans IA ; absent : l'IA du Cockpit si elle est disponible.
 */
export async function autoTitleNote(id: string, opts: { ep?: AiEndpoint | null; fetchImpl?: typeof fetch } = {}): Promise<{ title: string; ai: boolean; undo: () => Promise<void> } | null> {
  const db = currentDb()
  const n = await db.notes.get(id)
  if (!n || !needsTitle(n)) return null
  let ep = opts.ep
  if (ep === undefined) {
    const { aiEndpoint, bumpAiCount } = await import('../jarvis/run')
    ep = await aiEndpoint()
    if (ep) await bumpAiCount()
  }
  const fromAi = ep ? await aiTitle(ep, n.body, opts.fetchImpl) : null
  const title = fromAi ?? localTitle(n.body)
  if (!title) return null
  // Entre-temps, un titre a pu être tapé : on n'y touche pas
  const fresh = await db.notes.get(id)
  if (!fresh || fresh.title.trim()) return null
  await db.notes.update(id, { title })
  return { title, ai: Boolean(fromAi), undo: async () => { const cur = await db.notes.get(id); if (cur?.title === title) await db.notes.update(id, { title: '' }) } }
}
