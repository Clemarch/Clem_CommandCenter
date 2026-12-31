/** Normalisation française légère, sans dépendance : minuscules, sans accents, mots vides retirés, racinisation simple. */

const STOP = new Set(
  `a au aux avec ce ces cet cette dans de des du elle elles en et eux il ils je la le les leur leurs lui ma mais me meme mes moi mon ne nos notre nous on ou par pas pour qu que qui sa se ses son sur ta te tes toi ton tu un une vos votre vous c d j l m n s t y ete etre avoir ai as avons avez ont est sont suis es etes fait faire plus moins tres bien tout tous toute toutes aussi comme donc alors si ca cela ceci la ici quand puis apres avant encore deja peu trop sans sous chez entre vers depuis pendant http https www com fr org net html the and of to in is for on`.split(/\s+/),
)

export function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

const SUFFIXES = ['issements', 'issement', 'ations', 'ation', 'ements', 'ement', 'ments', 'ment', 'euses', 'euse', 'eurs', 'eur', 'ites', 'ite', 'ances', 'ance', 'ences', 'ence', 'iques', 'ique', 'ables', 'able', 'istes', 'iste', 'ismes', 'isme', 'ions', 'ion', 'ees', 'ee', 'es', 'er', 'ez', 'x', 's', 'e']

export function stem(word: string): string {
  for (const suf of SUFFIXES) {
    if (word.length - suf.length >= 4 && word.endsWith(suf)) return word.slice(0, -suf.length)
  }
  return word
}

export function tokenize(text: string): string[] {
  return stripAccents(text.toLowerCase())
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem)
}

export function normalizePhrase(text: string): string {
  return stripAccents(text.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()
}

export const URL_RE = /https?:\/\/[^\s<>"'[\]]+/i

export function extractUrl(text: string): string | undefined {
  return text.match(URL_RE)?.[0]
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** V1.02 : « 1) … ; 2) … ; 3) … » dans un seul paragraphe devient une ligne par point. */
export function airList(text: string): string {
  let n = 0
  const out = text.replace(/(^|[^\S\n]*[;,]?[^\S\n]+|\n)(\d{1,2})([).]) (?=\S)/g, (all, _gap: string, d: string, end: string) => (Number(d) === n + 1 ? `\n${++n}${end} ` : all))
  return n >= 3 ? out.trim() : text
}
