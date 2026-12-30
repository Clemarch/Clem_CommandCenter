/**
 * Mémoire longue et recherche hybride de Jarvis (V0.26), 100 % sur l'iPhone, 0 €.
 *
 * - Vecteurs locaux : chaque texte devient un vecteur creux haché (racines des mots + trigrammes de
 *   caractères). Le cosinus entre deux vecteurs retrouve un objet malgré une faute de frappe
 *   (« Vana Rauma » ↔ « Vanha Rauma »), un pluriel ou une autre forme du mot (« réserver » ↔ « réservation »).
 *   Ce n'est pas un modèle neuronal (pas de synonymes « vol » ↔ « avion ») : c'est le complément gratuit
 *   du réseau pondéré (BM25 + liens), qui reste la base de la recherche.
 * - Mémoire longue : les échanges qui sortent du fil (40 derniers) sont résumés en une ligne et gardés
 *   (600 au plus). À chaque demande, les 4 plus proches reviennent dans le contexte de l'IA.
 */
import { getMeta, setMeta } from '../actions'
import { stem, stripAccents } from '../../lib/text'
import type { JournalEntry } from './journal'

const DIM = 4096
export type Vec = Map<number, number>

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0) % DIM
}

/** Vecteur normé : racines (poids 1) + trigrammes de chaque mot (poids 0,35). */
export function vectorOf(text: string): Vec {
  const v: Vec = new Map()
  const words = stripAccents(text.toLowerCase()).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w)).slice(0, 600)
  const bump = (k: string, w: number) => { const i = hash(k); v.set(i, (v.get(i) ?? 0) + w) }
  for (const w of words) {
    bump(`w:${stem(w)}`, 1)
    const p = ` ${w} `
    for (let i = 0; i + 3 <= p.length; i++) bump(`g:${p.slice(i, i + 3)}`, 0.35)
  }
  let n = 0
  for (const x of v.values()) n += x * x
  n = Math.sqrt(n) || 1
  for (const [k, x] of v) v.set(k, x / n)
  return v
}

export function cosine(a: Vec, b: Vec): number {
  const [s, l] = a.size < b.size ? [a, b] : [b, a]
  let d = 0
  for (const [k, x] of s) { const y = l.get(k); if (y) d += x * y }
  return d
}

// Les vecteurs des objets sont gardés tant que leur texte ne change pas
const cache = new Map<string, { stamp: string; v: Vec }>()

/** Les objets les plus proches de la phrase (au moins `min` de cosinus), du plus proche au moins proche. */
export function nearest<T extends { id: string; stamp: string; text: string }>(query: string, items: T[], k = 8, min = 0.22): Array<{ item: T; score: number }> {
  const q = vectorOf(query)
  if (!q.size) return []
  const out: Array<{ item: T; score: number }> = []
  for (const it of items) {
    let c = cache.get(it.id)
    if (!c || c.stamp !== it.stamp) { c = { stamp: it.stamp, v: vectorOf(it.text) }; cache.set(it.id, c) }
    const score = cosine(q, c.v)
    if (score >= min) out.push({ item: it, score })
  }
  if (cache.size > 3000) cache.clear()
  return out.sort((a, b) => b.score - a.score).slice(0, k)
}

// ─── Mémoire longue ──────────────────────────────────────────────────────────

export interface PastExchange { at: string; said: string; reply: string }
export const ARCHIVE_MAX = 600
const ARCHIVE_KEY = 'jarvisArchive'

export const toPast = (e: JournalEntry): PastExchange => ({
  at: e.at, said: e.said.replace(/\s+/g, ' ').slice(0, 200), reply: e.reply.replace(/\s+/g, ' ').slice(0, 300),
})

export async function getArchive(): Promise<PastExchange[]> {
  return (await getMeta<PastExchange[]>(ARCHIVE_KEY)) ?? []
}

/** Garde les échanges qui sortent du fil (sans les annulés ni les vides). */
export async function archiveEntries(entries: JournalEntry[]): Promise<void> {
  const keep = entries.filter((e) => !e.undoneAt && e.said.trim() && e.reply.trim()).map(toPast)
  if (!keep.length) return
  const all = await getArchive()
  const seen = new Set(all.map((p) => `${p.at}|${p.said}`))
  await setMeta(ARCHIVE_KEY, [...all, ...keep.filter((p) => !seen.has(`${p.at}|${p.said}`))].slice(-ARCHIVE_MAX))
}

export async function forgetArchive(): Promise<void> {
  await setMeta(ARCHIVE_KEY, [])
}

/** Les échanges passés les plus proches de la demande, en lignes courtes datées (plus ancien d'abord). */
export async function recallPast(query: string, k = 4): Promise<string[]> {
  const all = await getArchive()
  if (!all.length || !query.trim()) return []
  const items = all.map((p, i) => ({ id: `past:${p.at}:${i}`, stamp: p.at, text: `${p.said} ${p.said} ${p.reply}`, p }))
  return nearest(query, items, k, 0.3)
    .sort((a, b) => a.item.p.at.localeCompare(b.item.p.at))
    .map(({ item: { p } }) => `${p.at.slice(0, 10)} : « ${p.said} » → ${p.reply}`)
}
