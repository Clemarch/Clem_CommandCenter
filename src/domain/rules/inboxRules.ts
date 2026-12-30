import type { InboxKind, Suggestion } from '../../db/types'
import { normalizePhrase } from '../../lib/text'
import { giftPerson, mentions } from './people'

export interface NamedRef { id: string; slug: string; name: string }

interface Rule {
  test: RegExp
  build: (ctx: { lists: NamedRef[]; resolutions: NamedRef[] }, text: string) => Suggestion | undefined
}

const toList = (slug: string, reason: string) => ({ lists }: { lists: NamedRef[] }) => {
  const l = lists.find((x) => x.slug === slug)
  return l ? { target: 'list' as const, refId: l.id, label: `→ ${l.name}`, reason } : undefined
}
const toResolution = (slug: string, reason: string) => ({ resolutions }: { resolutions: NamedRef[] }) => {
  const r = resolutions.find((x) => x.slug === slug)
  return r ? { target: 'resolution' as const, refId: r.id, label: `${r.name} +1`, reason } : undefined
}

/** V0.75 : la liste de cadeaux au nom de quelqu'un (« Cadeaux Camille ») n'accueille que ce qui nomme cette personne. */
const toGifts = ({ lists }: { lists: NamedRef[] }, text: string): Suggestion | undefined => {
  const l = lists.find((x) => x.slug.startsWith('cadeaux'))
  const who = l ? giftPerson(l.name) : undefined
  if (!l || (who && !mentions(text, who))) return undefined
  return { target: 'list', refId: l.id, label: `→ ${l.name}`, reason: who ? `idée de cadeau pour ${who}` : 'idée de cadeau' }
}

/**
 * Règles locales, dans l'ordre. Facile à enrichir : une ligne par règle. Le texte est normalisé (sans accents).
 * V0.47.2 : seulement des signaux nets. Parler d'un proche, de Noël ou d'un café ne fait pas une idée de cadeau
 * ni un produit de courses : sans signal net, pas de bouton bleu (les boutons Tâche, Note, Liste… restent là).
 * `max` : nombre de mots au-delà duquel la règle ne joue plus (une phrase longue n'est pas un article de courses).
 */
export const INBOX_RULES: (Rule & { max?: number })[] = [
  { test: /\b(idee (?:de )?cadeau|cadeaux?|offrir)\b/, build: toGifts, max: 14 },
  { test: /^(acheter|racheter|courses?|il faut du|il faut des|il manque|plus de)\b/, build: toList('courses', 'commence par un verbe d’achat'), max: 10 },
  { test: /\b(lait|pain|oeufs?|beurre|fromage|pates|riz|fruits?|legumes?|yaourts?|papier toilette|lessive|savon)\b/, build: toList('courses', 'ressemble à un produit de courses'), max: 4 },
  { test: /\b(couru|course a pied|footing|running|escalade|grimpe|velo|natation|nage|yoga)\b/, build: toResolution('sport', 'activité sportive'), max: 10 },
  { test: /\b(cinema|cine|theatre|musee|expo|exposition|concert|spectacle|opera)\b/, build: toResolution('culture', 'sortie culturelle'), max: 10 },
  { test: /\b(appele|eu au telephone|dine avec|dejeune avec|bu un verre avec|pris des nouvelles)\b/, build: toResolution('liens-proches', 'contact avec un proche'), max: 10 },
  { test: /\b(fini le livre|termine le livre|chapitre)\b/, build: toResolution('lecture', 'lecture'), max: 10 },
]

/** La capture nomme une liste (« … dans Recommandations Finlande », « courses : … ») : c'est elle. */
function namedList(text: string, lists: NamedRef[]): Suggestion | undefined {
  const hit = lists
    .map((l) => ({ l, n: normalizePhrase(l.name) }))
    // Un nom de plusieurs mots se reconnaît partout ; un seul mot (« Courses ») seulement en tête ou après « liste », « dans »…
    .filter(({ n }) => n.length >= 4 && new RegExp(n.includes(' ') ? `(^| )${n}( |$)` : `(^|liste |dans (?:la |les |le |ma |mes )?)${n}( |$)`).test(text))
    .sort((a, b) => b.n.length - a.n.length)[0]
  return hit ? { target: 'list', refId: hit.l.id, label: `→ ${hit.l.name}`, reason: 'la liste est nommée' } : undefined
}

/** Ce que la capture dit, sans l'en-tête « Jarvis … --- » ni la mention « lu sur l'image ». */
const bodyOf = (t: string) => t.replace(/^Jarvis [^\n]*\n---\n/, '').replace('\n— lu sur l’image —\n', '\n')

/** Le bouton bleu de l'Inbox : une suggestion seulement quand elle a du sens, sinon rien. */
export function suggestTriage(
  input: { kind: InboxKind; text?: string; url?: string },
  ctx: { lists: NamedRef[]; resolutions: NamedRef[] },
): Suggestion | undefined {
  const text = normalizePhrase(bodyOf(input.text ?? ''))
  const words = text ? text.split(' ').length : 0
  if (text) {
    const named = namedList(text, ctx.lists)
    if (named) return named
    for (const r of INBOX_RULES) {
      if ((r.max === undefined || words <= r.max) && r.test.test(text)) {
        const s = r.build(ctx, text)
        if (s) return s
      }
    }
  }
  if (input.kind === 'link' || (input.url && words <= 6)) {
    return { target: 'note', label: '→ Note', reason: 'lien à garder' }
  }
  if (input.kind === 'audio' || input.kind === 'photo') {
    return { target: 'note', label: '→ Note', reason: input.kind === 'audio' ? 'mémo vocal' : 'image à garder' }
  }
  if (text.length > 140) return { target: 'note', label: '→ Note', reason: 'texte long' }
  return undefined
}
