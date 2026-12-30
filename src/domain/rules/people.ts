import { normalizePhrase } from '../../lib/text'

/** V0.75 : le prénom que porte une liste « Cadeaux Camille ». Il vient de tes listes, jamais du code. */
export function giftPerson(listName: string): string | undefined {
  const m = /^(?:[Ii]d[ée]es? )?[Cc]adeaux?\s+(?:pour\s+|de\s+)?(\p{Lu}[\p{L}-]{2,})$/u.exec(listName.trim())
  return m?.[1]
}

/** Le texte nomme cette personne, par son prénom ou son diminutif (au moins 4 lettres du début). */
export function mentions(text: string, name: string): boolean {
  const n = normalizePhrase(name)
  return normalizePhrase(text).split(/[^a-z0-9]+/).some((w) => w === n || (w.length >= 4 && n.startsWith(w)))
}
