import { stripAccents } from '../../lib/text'

/** Tag normalisé : minuscules, sans « # », espaces → tirets. Les accents sont gardés pour l'affichage. */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '')
}

export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map(normalizeTag).filter(Boolean))].sort()
}

/** Extrait les #hashtags d'un texte (« #santé », « #voyage-thaïlande »). */
export function hashtagsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{2,})/gu)].map((m) => normalizeTag(m[1]))
}

/** Les tags se comparent sans accents ni casse (« Sante » = « santé »). */
export const tagKey = (t: string) => stripAccents(normalizeTag(t))

export function parseTagInput(input: string): string[] {
  return normalizeTags(input.split(/[,\s]+/))
}

/** Alias : clé sans accent → tag canonique (« health » → « santé »). */
export type TagAliases = Record<string, string>

/**
 * Ramène un tag à sa forme canonique :
 * 1. un alias explicite gagne (#health → #santé) ;
 * 2. sinon, un tag existant qui s'écrit pareil sans accent ni casse (#Sante → #santé, la première orthographe gagne) ;
 * 3. sinon, le tag normalisé tel quel.
 */
export function canonicalTag(raw: string, known: Iterable<string>, aliases: TagAliases = {}): string {
  const n = normalizeTag(raw)
  if (!n) return ''
  const k = tagKey(n)
  if (aliases[k]) return aliases[k]
  for (const t of known) if (tagKey(t) === k) return t
  return n
}

export function canonicalTags(raw: string[], known: Iterable<string>, aliases: TagAliases = {}): string[] {
  const pool = [...known]
  const out: string[] = []
  for (const r of raw) {
    const c = canonicalTag(r, [...pool, ...out], aliases)
    if (c && !out.includes(c)) out.push(c)
  }
  return out.sort()
}

/** Suggestions pendant la saisie : préfixe sans accent, puis contenu ; les alias renvoient vers leur tag. */
export function suggestTags(prefix: string, known: Array<{ tag: string; count: number }>, aliases: TagAliases = {}, exclude: string[] = [], max = 6): string[] {
  const p = tagKey(prefix)
  const ex = new Set(exclude.map(tagKey))
  const scored = new Map<string, number>()
  for (const { tag, count } of known) {
    if (ex.has(tagKey(tag))) continue
    const k = tagKey(tag)
    if (!p) scored.set(tag, count)
    else if (k.startsWith(p)) scored.set(tag, 1000 + count)
    else if (k.includes(p)) scored.set(tag, 500 + count)
  }
  if (p) for (const [alias, target] of Object.entries(aliases)) {
    if (!ex.has(tagKey(target)) && alias.startsWith(p)) scored.set(target, Math.max(scored.get(target) ?? 0, 900))
  }
  return [...scored].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([t]) => t)
}
