import type { InboxKind, Suggestion } from '../../db/types'
import { normalizePhrase } from '../../lib/text'

export interface NamedRef { id: string; slug: string; name: string }

interface Rule {
  test: RegExp
  build: (ctx: { lists: NamedRef[]; resolutions: NamedRef[] }) => Suggestion | undefined
}

const toList = (slug: string, reason: string) => ({ lists }: { lists: NamedRef[] }) => {
  const l = lists.find((x) => x.slug === slug)
  return l ? { target: 'list' as const, refId: l.id, label: `→ ${l.name}`, reason } : undefined
}
const toResolution = (slug: string, reason: string) => ({ resolutions }: { resolutions: NamedRef[] }) => {
  const r = resolutions.find((x) => x.slug === slug)
  return r ? { target: 'resolution' as const, refId: r.id, label: `${r.name} +1`, reason } : undefined
}

/** Règles locales, dans l'ordre. Facile à enrichir : une ligne par règle. Le texte est normalisé (sans accents). */
export const INBOX_RULES: Rule[] = [
  { test: /^(acheter|racheter|prendre|courses?|il faut du|il faut des|plus de)\b/, build: toList('courses', 'commence par un verbe d’achat') },
  { test: /\b(lait|pain|oeufs?|beurre|fromage|pates|riz|cafe|the|fruits?|legumes?|yaourts?|papier toilette|lessive|savon)\b/, build: toList('courses', 'ressemble à un produit de courses') },
  { test: /\b(cadeau|offrir|idee pour|anniversaire|noel)\b/, build: toList('cadeaux', 'parle de cadeau') },
  { test: /\b(inoushka|croquettes|veto|veterinaire|litiere|vermifuge)\b/, build: toList('inoushka', 'concerne Inoushka') },
  { test: /\b(couru|course a pied|footing|running|escalade|grimpe|bloc|salle|sport|velo|natation|nage|yoga|seance)\b/, build: toResolution('sport', 'activité sportive') },
  { test: /\b(cinema|cine|film|theatre|musee|expo|exposition|concert|spectacle|opera)\b/, build: toResolution('culture', 'sortie culturelle') },
  { test: /\b(appele|eu au telephone|vu|revu|dine avec|dejeune avec|bu un verre avec|pris des nouvelles)\b/, build: toResolution('liens-proches', 'contact avec un proche') },
  { test: /\b(lu|fini le livre|termine le livre|lecture|chapitre)\b/, build: toResolution('lecture', 'lecture') },
]

export function suggestTriage(
  input: { kind: InboxKind; text?: string; url?: string },
  ctx: { lists: NamedRef[]; resolutions: NamedRef[] },
): Suggestion {
  const text = normalizePhrase(input.text ?? '')
  if (text) {
    for (const r of INBOX_RULES) {
      if (r.test.test(text)) {
        const s = r.build(ctx)
        if (s) return s
      }
    }
  }
  if (input.kind === 'link' || (input.url && text.split(' ').length <= 6)) {
    return { target: 'note', label: '→ Note', reason: 'lien à garder' }
  }
  if (input.kind === 'audio' || input.kind === 'photo') {
    return { target: 'note', label: '→ Note', reason: input.kind === 'audio' ? 'mémo vocal' : 'image à garder' }
  }
  if (text.length > 140) return { target: 'note', label: '→ Note', reason: 'texte long' }
  return { target: 'task', label: '→ Tâche', reason: 'par défaut' }
}
