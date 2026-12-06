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

/** Les tags se comparent sans accents (« sante » trouve « santé »). */
export const tagKey = (t: string) => stripAccents(normalizeTag(t))

export function parseTagInput(input: string): string[] {
  return normalizeTags(input.split(/[,\s]+/))
}
