/**
 * V0.99 : des titres en mots-clés, pas des phrases : « Chat en 5 traits », « Réserver train Ait Baha ».
 * Une seule règle pour les notes, les Reels et les éléments de liste ; les tâches ajoutent leur verbe (clearTitles.ts).
 */
export const TITLE_MAX = 45
const WORDS_MAX = 6
/** La même phrase dans chaque consigne donnée à l'IA. */
export const KEYWORDS = `2 à 5 mots-clés, ${TITLE_MAX} signes au plus : le nom précis de la chose d'abord (produit, lieu, plat, technique, marque), sans phrase, sans verbe conjugué, sans article inutile, sans « Reel », « note », @compte, emoji ni point final`

const count = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim()
/** Un titre qui ne dit rien du contenu : en-tête technique, compte, adresse. */
export const emptyTitle = (t: string): boolean => !t.trim() || /https?:\/\/|^\s*(?:www\.|instagram\.com)|^Jarvis\b.*-{3}|\[(?:Reel|Publication|Page|Vidéo|Lien)\b/i.test(t)
  || /^\s*(?:reel|publication|post|vid[ée]o|lien)(?:\s+(?:instagram|de\s+@?[\w.]+|d['’]@?[\w.]+))?\s*…?\s*$/i.test(t)

/** Trop long, ou une phrase : à dire en mots-clés. */
export const wordyTitle = (t: string): boolean => emptyTitle(t) || t.trim().length > TITLE_MAX || count(t) > WORDS_MAX

/** Le titre proposé par l'IA, s'il est court et n'invente ni nombre ni nom propre. null : on garde l'ancien. */
export function keywordTitle(raw: unknown, source: string): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.replace(/\s+/g, ' ').replace(/^[#"«\s]+|["»\s.;,:]+$/g, '').trim()
  if (t.length < 3 || wordyTitle(t)) return null
  const text = ` ${flat(source)} `
  if ((t.match(/\d+/g) ?? []).some((n) => !new RegExp(`(?<!\\d)0*${Number(n)}(?!\\d)`).test(text))) return null
  if ((t.slice(1).match(/\p{Lu}[\p{L}'’-]{2,}/gu) ?? []).some((w) => !text.includes(flat(w)))) return null
  return t[0].toLocaleUpperCase('fr') + t.slice(1)
}
