import type { LinkTargetType } from '../../db/types'
import { normalizePhrase, tokenize } from '../../lib/text'

export interface LinkDoc {
  type: LinkTargetType
  id: string
  /** Nom court (titre, nom de liste/résolution) pour la détection de mention exacte. */
  name?: string
  text: string
}

export interface ComputedLink {
  toType: LinkTargetType
  toId: string
  score: number
  reason: string
}

export const MAX_LINKS = 5
export const MIN_SCORE = 0.15

function tf(tokens: string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1)
  return m
}

/** Mots-clés : termes au plus fort TF-IDF. */
export function keywordsOf(text: string, idf: Map<string, number>, k = 6): string[] {
  const m = tf(tokenize(text))
  return [...m.entries()]
    .map(([t, c]) => [t, c * (idf.get(t) ?? 1)] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([t]) => t)
}

export function buildIdf(docs: string[][]): Map<string, number> {
  const df = new Map<string, number>()
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1)
  const n = docs.length
  const idf = new Map<string, number>()
  for (const [t, c] of df) idf.set(t, Math.log(1 + n / c))
  return idf
}

function vector(tokens: string[], idf: Map<string, number>): Map<string, number> {
  const v = new Map<string, number>()
  for (const [t, c] of tf(tokens)) v.set(t, c * (idf.get(t) ?? 1))
  return v
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (const [, x] of a) na += x * x
  for (const [, y] of b) nb += y * y
  const [small, big] = a.size < b.size ? [a, b] : [b, a]
  for (const [t, x] of small) {
    const y = big.get(t)
    if (y) dot += x * y
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/**
 * Liens automatiques d'une note vers le reste du corpus.
 * 1) mention exacte d'un nom (≥ 4 caractères) → score 1 ;
 * 2) similarité TF-IDF cosinus au-dessus d'un seuil.
 * Aucun lien manuel, aucun score visible.
 */
export function computeLinks(source: LinkDoc, corpus: LinkDoc[]): ComputedLink[] {
  const others = corpus.filter((d) => !(d.type === source.type && d.id === source.id))
  const srcTokens = tokenize(`${source.name ?? ''} ${source.text}`)
  if (srcTokens.length === 0) return []
  const allTokens = others.map((d) => tokenize(`${d.name ?? ''} ${d.text}`))
  const idf = buildIdf([srcTokens, ...allTokens])
  const sv = vector(srcTokens, idf)
  const srcPhrase = ` ${normalizePhrase(`${source.name ?? ''} ${source.text}`)} `

  const results: ComputedLink[] = []
  others.forEach((doc, i) => {
    const name = doc.name ? normalizePhrase(doc.name) : ''
    if (name.length >= 4 && srcPhrase.includes(` ${name} `)) {
      results.push({ toType: doc.type, toId: doc.id, score: 1, reason: `mentionne « ${doc.name} »` })
      return
    }
    const score = cosine(sv, vector(allTokens[i], idf))
    if (score >= MIN_SCORE) {
      const shared = [...sv.keys()].filter((t) => allTokens[i].includes(t)).slice(0, 3)
      results.push({ toType: doc.type, toId: doc.id, score, reason: shared.length ? `mots communs : ${shared.join(', ')}` : 'similaire' })
    }
  })
  return results.sort((a, b) => b.score - a.score).slice(0, MAX_LINKS)
}
