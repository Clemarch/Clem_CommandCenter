/**
 * « Crée une seule tâche pour tout cet après-midi, afin de réserver le bateau et l'hébergement » (V0.20).
 * Une demande de bloc de temps : une tâche (nouvelle, ou celle qu'on cite) posée sur une plage
 * (matin, après-midi, soir, journée), avec sa durée. La consigne (« crée une tâche ») ne finit jamais dans le titre.
 */
import { addDays, setHours, setMinutes, startOfDay } from 'date-fns'
import { stripAccents } from '../../lib/text'

export interface BlockRequest {
  /** Ce qu'il y a à faire, sans la consigne ni la plage ; vide si la phrase ne le dit pas. */
  title: string
  start: Date
  end: Date
  /** « une seule tâche » : regrouper en une. */
  single: boolean
  /** Plage dite, pour la réponse (« cet après-midi »). */
  label: string
}

const s0 = (s: string) => stripAccents(s.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/** La consigne : « crée / mets / bloque / prévois (moi) une (seule) tâche / un créneau / un bloc… ». */
const ORDER = /\b(?:(?:je (?:veux|voudrais)|il me faut|j'ai besoin d')\s+|(?:cree[rz]?|creer|crees|ajoute[rz]?|fai[st]|faire|mets?|mettre|programme[rz]?|planifie[rz]?|bloque[rz]?|reserve[rz]?|garde[rz]?|prevoi[rst]?|cale[rz]?|transforme[rz]?|regroupe[rz]?)(?:[- ]?(?:moi|la|le|les|en|nous))*\s+(?:tout\s+)?(?:en\s+)?)(?:une?\s+|1\s+|mon\s+|ma\s+|le\s+|la\s+|l')?(?:seule?\s+|nouvelle\s+|grosse\s+|grande\s+|petite\s+|unique\s+)?(?:tache|creneau|bloc|moment|plage|session|apres-?midi|aprem|matin(?:ee)?|soir(?:ee)?|journee)\b(?:\s+(?:unique|seule))?/

const WINDOWS: Array<{ re: RegExp; from: [number, number]; to: [number, number]; label: string }> = [
  { re: /\b(?:tout(?:e)? (?:l'|la |le )?|toute cette |tout cet |toute cet |cet |cette |ce |mon |l')(?:apres-?midi|aprem)\b/, from: [14, 0], to: [18, 0], label: 'cet après-midi' },
  { re: /\b(?:tout(?:e)? (?:la |le )|toute cette |tout ce |ce |cette |ma |mon |la |le )(?:matin(?:ee)?)\b/, from: [9, 0], to: [12, 0], label: 'ce matin' },
  { re: /\b(?:tout(?:e)? (?:la |le )|toute cette |tout ce |ce |cette |ma |mon |la |le )(?:soir(?:ee)?)\b/, from: [19, 0], to: [21, 0], label: 'ce soir' },
  { re: /\b(?:toute (?:la |cette )journee|aujourd'hui toute la journee)\b/, from: [9, 0], to: [18, 0], label: 'toute la journée' },
  { re: /\bdemain (?:tout(?:e)? (?:l'|la |le ))?(?:apres-?midi|aprem)\b/, from: [14, 0], to: [18, 0], label: 'demain après-midi' },
  { re: /\bdemain (?:tout(?:e)? (?:la |le ))?matin(?:ee)?\b/, from: [9, 0], to: [12, 0], label: 'demain matin' },
  { re: /\bdemain (?:tout(?:e)? (?:la |le ))?soir(?:ee)?\b/, from: [19, 0], to: [21, 0], label: 'demain soir' },
  { re: /\bdemain toute la journee\b/, from: [9, 0], to: [18, 0], label: 'demain toute la journée' },
]

/** « de 14h à 16h », « entre 9h30 et 11h », « demain de 14h à 16h ». */
function rangeIn(s: string): (typeof WINDOWS)[number] | undefined {
  const m = /\b(demain )?(?:le creneau )?(?:de|entre) (\d{1,2}) ?h ?(\d{2})? (?:a|et|jusqu'a) (\d{1,2}) ?h ?(\d{2})?\b/.exec(s)
  if (!m) return undefined
  const from: [number, number] = [Number(m[2]), Number(m[3] ?? 0)]
  const to: [number, number] = [Number(m[4]), Number(m[5] ?? 0)]
  if (from[0] > 23 || to[0] > 24 || to[0] * 60 + to[1] <= from[0] * 60 + from[1]) return undefined
  const p = (x: [number, number]) => `${x[0]}h${x[1] ? String(x[1]).padStart(2, '0') : ''}`
  const mm = (x?: string) => (x ? x : '(?:00)?')
  const re = new RegExp(`\\b(?:de|entre) ${m[2]} ?h ?${mm(m[3])} (?:a|et|jusqu'a) ${m[4]} ?h ?${mm(m[5])}`)
  return { re, from, to, label: `${m[1] ? 'demain ' : ''}de ${p(from)} à ${p(to)}` }
}

const at = (d: Date, [h, m]: [number, number]) => setMinutes(setHours(startOfDay(d), h), m)

export function parseBlockRequest(raw: string, now: Date = new Date()): BlockRequest | null {
  const text = raw.replace(/[’‘]/g, "'").trim()
  const s = s0(text)
  const order = ORDER.exec(s)
  const win = rangeIn(s) ?? WINDOWS.find((w) => w.re.test(s))
  if (!order || !win) return null
  const day = win.label.startsWith('demain') || /\bdemain\b/.test(s) ? addDays(now, 1) : now
  let start = at(day, win.from)
  const end = at(day, win.to)
  // Déjà dans la plage : on part du prochain quart d'heure
  if (start < now && end > now) {
    start = new Date(Math.ceil(now.getTime() / 900_000) * 900_000)
  }
  if (end <= now) return null
  // Le contenu : ce qui reste une fois la consigne et la plage retirées (sur le texte d'origine, accents compris)
  const cut = (str: string, re: RegExp) => {
    // Même longueur que le texte d'origine (accents retirés, apostrophes uniformisées) : les positions correspondent
    const m = re.exec(stripAccents(str.normalize('NFC').toLowerCase()).replace(/[’‘]/g, "'"))
    if (!m) return str
    return `${str.slice(0, m.index)} ${str.slice(m.index + m[0].length)}`
  }
  let rest = text.normalize('NFC').replace(/\s+/g, ' ')
  rest = cut(rest, ORDER)
  rest = cut(rest, win.re)
  rest = cut(rest, /\bdemain\b/)
  // Les mots de liaison laissés devant (« pour , afin de », « pour me rappeler de ») tombent
  const LEAD = /^[\s,;:.!-]*(?:pour|afin|de|d'|du|qui|me|m'|que|qu'|a|à|dire|rappeler|penser|faire penser|consacr[ée]e?|d[ée]di[ée]e?|servant)(?=[\s,'’]|$)'?/i
  for (let i = 0; i < 8 && LEAD.test(rest); i++) rest = rest.replace(LEAD, '')
  rest = rest.replace(/^[\s,;:.!-]+|[\s,;:.!]+$/g, '').trim()
  rest = rest.replace(/^(?:le|la|les|l')\s*(?=\S)/i, '')
  const title = rest ? rest[0].toUpperCase() + rest.slice(1) : ''
  const label = day !== now && !win.label.startsWith('demain') ? `demain ${win.label.replace(/^(?:cet|ce|cette) /, '')}` : win.label
  return { title, start, end, single: /\b(?:seule?|unique|une seule fois|regroupe\w*)\b/.test(s), label }
}
