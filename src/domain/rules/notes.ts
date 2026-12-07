/**
 * Notes, palier 1 (local, 0 €) : poids d'une note et actions repérées dans son texte.
 */
import { findDate } from '../jarvis/dates'
import { normalizePhrase } from '../../lib/text'

export interface WeightInput {
  updatedAt: string
  lastOpenedAt?: string
  openCount?: number
  /** Nombre de liens sortants (autres notes, tâches, listes…). */
  links: number
  /** Pression max (0–13) des tâches actives reliées. */
  taskPressure: number
  /** La note parle d'une date à venir. */
  hasUpcomingDate: boolean
}

/** Poids 0–1, jamais affiché tel quel : sert à trier et à faire remonter « À relire ». */
export function noteWeight(n: WeightInput, now: Date = new Date()): number {
  const last = Math.max(new Date(n.updatedAt).getTime(), n.lastOpenedAt ? new Date(n.lastOpenedAt).getTime() : 0)
  const days = Math.max(0, (now.getTime() - last) / 86_400_000)
  const recency = Math.exp(-days / 30) // une note d'un mois pèse ~37 % d'une note du jour
  const use = Math.min(1, Math.log1p(n.openCount ?? 0) / Math.log(20))
  const linked = Math.min(1, n.links / 5)
  const tasks = Math.min(1, n.taskPressure / 10)
  return 0.35 * recency + 0.15 * use + 0.15 * linked + 0.2 * tasks + (n.hasUpcomingDate ? 0.15 : 0)
}

export interface FoundAction {
  /** Clé stable (titre normalisé) pour « ignorer » ou détecter une tâche déjà créée. */
  key: string
  title: string
  dueAt?: string
  hardDeadline?: string
}

const VERBS = 'appeler|rappeler|acheter|reserver|envoyer|payer|prendre rdv|prendre rendez-vous|ecrire|contacter|relancer|commander|imprimer|rendre|reparer|renouveler|resilier|inscrire|m\'inscrire|telephoner|demander|verifier|planifier|organiser|preparer|faire'
const TRIGGERS = new RegExp(
  `^(?:[-*•]\\s*)?(?:\\[ \\]\\s*|todo\\s*:?\\s*|a faire\\s*:\\s*|il faut (?:que je |que j'|)|il faudrait (?:que je |)|penser a |pense a |ne pas oublier (?:de |d'|)|n'oublie pas (?:de |d'|)|je dois |(?=(?:${VERBS})\\b))(.{3,})$`,
  'i',
)

const simple = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’]/g, "'")

/** Repère les phrases qui ressemblent à une chose à faire (« - [ ] », « il faut », « penser à », « appeler … »). */
export function extractActions(body: string, now: Date = new Date()): FoundAction[] {
  const out: FoundAction[] = []
  const seen = new Set<string>()
  const pieces = body.split(/\n|(?<=[.!?;])\s+/).map((p) => p.trim()).filter(Boolean)
  for (const raw0 of pieces) {
    if (/^[-*•]?\s*\[x\]/i.test(raw0)) continue // case déjà cochée
    if (/^#{1,3}\s|^\||^```/.test(raw0)) continue // titres, tableaux, code : pas des choses à faire
    // sans les marques de mise en forme (**gras**, citation, bloc repliable…)
    const piece = raw0.replace(/^(?:>\s?|[▸▾▶▼]\s*)/, '').replace(/\*\*|~~|==|`/g, '').trim()
    if (!piece) continue
    const s = simple(piece)
    const m = s.match(TRIGGERS)
    if (!m) continue
    // Même position dans le texte d'origine (même longueur après simplification)
    let raw = piece.slice(piece.length - m[1].length).replace(/[.!?;]+$/, '').trim()
    const d = findDate(raw, now)
    if (d) raw = d.rest
    raw = raw.replace(/^(de |d')/i, '').trim()
    if (raw.length < 3 || raw.split(/\s+/).length > 14) continue
    const title = raw[0].toUpperCase() + raw.slice(1)
    const key = normalizePhrase(title)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, title, dueAt: d && !d.deadline ? d.date.toISOString() : undefined, hardDeadline: d?.deadline ? d.date.toISOString() : undefined })
  }
  return out.slice(0, 8)
}
