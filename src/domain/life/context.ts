/**
 * V0.44 : « Mon contexte », un petit fichier texte sur ta vie (proches, anniversaires, papiers, logement, santé,
 * préférences). Il reste sur l'iPhone, s'exporte en .txt, et il est relu tout seul :
 * - chaque jour, sans IA : les dates qu'il contient deviennent des échéances de vie et des anniversaires
 *   (rappel assez tôt pour agir, et un événement au Calendrier) ;
 * - chaque semaine, par Haiku (moins d'un centime) : jusqu'à 3 points d'attention que rien d'autre ne signale ;
 * - à chaque demande à Jarvis : un résumé court, pour qu'il te connaisse (« ma sœur », « la voiture »).
 *
 * Format libre. Les dates sont lues ligne par ligne : « - Maman : 12/03 », « - Passeport : expire le 10/05/2027 »,
 * « - Contrôle technique : 03/2027 », « - Assurance habitation : 01/09 chaque année (rappel 2 mois avant) ».
 * La rubrique (« ## Anniversaires », « ## Échéances ») dit de quoi il s'agit ; sinon les mots de la ligne.
 */
import { addDays, differenceInCalendarDays, startOfDay } from 'date-fns'
import { stripAccents } from '../../lib/text'

export const LIFE_KEY = 'lifeContext'
export const LIFE_MAX = 6000

export const LIFE_TEMPLATE = `# Mon contexte
Relu chaque jour par le Cockpit (dates) et chaque semaine par Jarvis (points d'attention).
Écris librement. Une date par ligne : 12/03, 12/03/1990, 03/2027, 12 mars, 2027-05-10.

## Moi
- Ville :
- Travail :

## Proches
-

## Anniversaires
- Inoushka :
- Maman :

## Échéances
- Passeport : expire le
- Carte d'identité : expire le
- Contrôle technique :
- Assurance habitation : chaque année le  (rappel 2 mois avant)
- Déclaration d'impôts : mi-mai chaque année

## Santé
-

## Logement
-

## À savoir sur moi
-
`

export type LifeKind = 'birthday' | 'deadline' | 'feast'

export interface LifeDate {
  /** Clé stable (sorte + libellé + date de l'occurrence), pour ne rien créer deux fois. */
  key: string
  kind: LifeKind
  label: string
  /** Prochaine occurrence (aujourd'hui compris), à minuit. */
  on: Date
  /** Jours d'avance pour le rappel. */
  leadDays: number
  /** Revient chaque année. */
  yearly: boolean
  /** Âge atteint ce jour-là (anniversaire avec l'année de naissance). */
  age?: number
  /** La ligne d'origine, pour les détails. */
  line: string
}

const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
const s0 = (x: string) => stripAccents(x.toLowerCase()).replace(/[’]/g, "'")

/** Avance du rappel selon la chose : un passeport demande des mois, un dentiste deux semaines. */
const LEADS: Array<[RegExp, number]> = [
  [/passeport|titre de sejour/, 120],
  [/carte d'identite|\bcni\b|permis/, 90],
  [/\bbail\b|loyer|preavis|demenag/, 90],
  [/assurance|mutuelle|resili/, 60],
  [/visa/, 60],
  [/controle technique|revision|vidange|pneus/, 30],
  [/chaudiere|ramonage|entretien/, 30],
  [/vaccin|ophtalmo|gyneco|bilan sante|check-?up/, 30],
  [/carte bancaire|\bcb\b|abonnement|garantie|forfait/, 21],
  [/impot|declaration|taxe|urssaf|cfe/, 14],
  [/dentiste|medecin|rdv/, 14],
]
/** Le verbe d'action du rappel (« Renouveler le passeport »). */
const ACTIONS: Array<[RegExp, (label: string) => string]> = [
  [/passeport|carte d'identite|\bcni\b|permis|titre de sejour|visa|carte bancaire/, (l) => { const a = withArticle(l); return a ? `Renouveler ${a}` : `Renouveler : ${l}` }],
  [/controle technique/, () => 'Prendre rendez-vous pour le contrôle technique'],
  [/revision|vidange|pneus|chaudiere|ramonage|entretien/, (l) => `Prendre rendez-vous : ${l}`],
  [/assurance|mutuelle|abonnement|forfait/, (l) => `Revoir ou résilier : ${l}`],
  [/impot|declaration/, () => 'Faire la déclaration d’impôts'],
  [/taxe|urssaf|cfe/, (l) => `Payer : ${l}`],
  [/vaccin|dentiste|medecin|ophtalmo|gyneco|bilan sante/, (l) => `Prendre rendez-vous : ${l}`],
]

/** « Passeport » → « le passeport », « Carte d'identité » → « la carte d'identité » ; inconnu → null. */
export function withArticle(label: string): string | null {
  const t = s0(label)
  const low = label[0].toLowerCase() + label.slice(1)
  if (/^(?:le|la|les|l'|mon|ma|mes)\b/.test(t)) return low
  if (/^(?:passeport|permis|visa|titre|controle|bail)\b/.test(t)) return `le ${low}`
  if (/^(?:carte|cni|assurance|mutuelle|taxe|declaration|revision|vidange|chaudiere)\b/.test(t)) return `la ${low}`
  return null
}

export function leadFor(kind: LifeKind, label: string, line: string): number {
  const m = s0(line).match(/rappel\s+(\d{1,3})\s*(j|jours?|sem(?:aines?)?|mois)\s+avant/)
  if (m) return Math.min(365, Number(m[1]) * (m[2].startsWith('mois') ? 30 : m[2].startsWith('sem') ? 7 : 1))
  if (kind === 'birthday') return 7
  if (kind === 'feast') return 3
  const l = s0(label)
  return LEADS.find(([re]) => re.test(l))?.[1] ?? 14
}

export function actionFor(d: Pick<LifeDate, 'kind' | 'label' | 'age'>): string {
  if (d.kind === 'birthday') return `Préparer l’anniversaire de ${d.label}${d.age ? ` (${d.age} ans)` : ''}`
  if (d.kind === 'feast') return `Souhaiter : ${d.label}`
  const l = s0(d.label)
  const a = ACTIONS.find(([re]) => re.test(l))
  return a ? a[1](d.label) : `Préparer : ${d.label}`
}

export function eventTitleFor(d: Pick<LifeDate, 'kind' | 'label' | 'age'>): string {
  if (d.kind === 'birthday') return `🎂 Anniversaire de ${d.label}${d.age ? ` (${d.age} ans)` : ''}`
  if (d.kind === 'feast') return `🎉 ${d.label}`
  return `📌 ${d.label}`
}

interface RawDate { day: number; month: number; year?: number }

/** Une date dans une ligne : 12/03, 12/03/1990, 12.03.90, 2027-05-10, 03/2027, 12 mars 1990, mars 2027, mi-mai. */
export function dateIn(line: string): RawDate | null {
  const t = s0(line)
  let m = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/)
  if (m) return ok({ day: +m[3], month: +m[2], year: +m[1] })
  m = t.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/)
  if (m && +m[2] <= 12) return ok({ day: +m[1], month: +m[2], year: m[3] ? fullYear(+m[3]) : undefined })
  m = t.match(/\b(\d{1,2})[/.](\d{4})\b/)
  if (m && +m[1] <= 12) return ok({ day: 1, month: +m[1], year: +m[2] })
  const mn = MONTHS.join('|')
  m = t.match(new RegExp(`\\b(\\d{1,2}|1er)\\s+(${mn})(?:\\s+(\\d{4}))?\\b`))
  if (m) return ok({ day: m[1] === '1er' ? 1 : +m[1], month: MONTHS.indexOf(m[2]) + 1, year: m[3] ? +m[3] : undefined })
  m = t.match(new RegExp(`\\b(debut|mi|fin)[- ](${mn})(?:\\s+(\\d{4}))?\\b`))
  if (m) return ok({ day: m[1] === 'debut' ? 1 : m[1] === 'mi' ? 15 : 28, month: MONTHS.indexOf(m[2]) + 1, year: m[3] ? +m[3] : undefined })
  m = t.match(new RegExp(`\\b(?:en\\s+)?(${mn})\\s+(\\d{4})\\b`))
  if (m) return ok({ day: 1, month: MONTHS.indexOf(m[1]) + 1, year: +m[2] })
  return null
}
const fullYear = (y: number) => (y < 100 ? (y > 40 ? 1900 + y : 2000 + y) : y)
function ok(d: RawDate): RawDate | null {
  if (d.month < 1 || d.month > 12 || d.day < 1 || d.day > 31) return null
  return d
}

/** Rubrique « ## … » → sorte de date. */
function kindOfHeading(h: string): LifeKind | null {
  const t = s0(h)
  if (/anniv|naissance/.test(t)) return 'birthday'
  if (/fete|celebration/.test(t)) return 'feast'
  if (/echeance|papier|admin|renouvel|expire|deadline|a ne pas oublier|dates? importante/.test(t)) return 'deadline'
  return null
}

/** Toutes les dates du fichier, avec leur prochaine occurrence. */
export function parseLifeDates(text: string, now: Date = new Date()): LifeDate[] {
  const out: LifeDate[] = []
  const today = startOfDay(now)
  let section: LifeKind | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (/^#{1,6}\s/.test(line)) { section = kindOfHeading(line.replace(/^#+\s*/, '')); continue }
    if (!line || /^#/.test(line)) continue
    const body = line.replace(/^[-*•]\s*/, '')
    const d = dateIn(body)
    if (!d) continue
    // Libellé : ce qui précède « : » (ou la ligne sans la date)
    const head = body.split(/\s*:\s*/)[0]
    let label = (head !== body ? head : body.replace(/\d.*$/, '')).replace(/\s+/g, ' ').trim()
    if (!label || label.length < 2) continue
    const t = s0(body)
    const kind: LifeKind = section ?? (/anniv|\bne(e)? le\b|naissance/.test(t) ? 'birthday' : /\bfete\b/.test(t) ? 'feast' : 'deadline')
    if (kind === 'birthday') label = label.replace(/^anniv(?:ersaire)?\s+(?:de\s+|d')?/i, '')
    // Un anniversaire revient chaque année (l'année donnée est celle de naissance) ; une échéance seulement si on le dit
    // ou si l'année manque (« 01/09 » : chaque 1er septembre)
    const yearly = kind !== 'deadline' || !d.year || /chaque annee|tous les ans|annuel/.test(t)
    let on: Date
    if (yearly) {
      on = new Date(today.getFullYear(), d.month - 1, Math.min(d.day, daysIn(today.getFullYear(), d.month)))
      if (on < today) on = new Date(today.getFullYear() + 1, d.month - 1, Math.min(d.day, daysIn(today.getFullYear() + 1, d.month)))
    } else {
      on = new Date(d.year!, d.month - 1, Math.min(d.day, daysIn(d.year!, d.month)))
      if (on < today) continue
    }
    const age = kind === 'birthday' && d.year && d.year > 1900 && d.year < on.getFullYear() ? on.getFullYear() - d.year : undefined
    out.push({
      key: `${kind}|${s0(label).replace(/[^a-z0-9]+/g, '-')}|${on.getFullYear()}-${on.getMonth() + 1}-${on.getDate()}`,
      kind, label, on, leadDays: leadFor(kind, label, body), yearly, ...(age ? { age } : {}), line: body,
    })
  }
  return out.sort((a, b) => a.on.getTime() - b.on.getTime())
}
const daysIn = (y: number, m: number) => new Date(y, m, 0).getDate()

/** Dates dont le rappel est dû (fenêtre d'avance ouverte), de la plus proche à la plus lointaine. */
export function dueLifeDates(dates: LifeDate[], now: Date = new Date()): LifeDate[] {
  const today = startOfDay(now)
  return dates.filter((d) => d.on >= today && addDays(d.on, -d.leadDays) <= today)
}

export function daysUntil(d: LifeDate, now: Date = new Date()): number {
  return differenceInCalendarDays(d.on, now)
}

/** Ville déclarée dans « - Ville : Paris » (pour la météo des sorties sans lieu). */
export function homeCity(text: string): string | undefined {
  const m = text.match(/^\s*[-*•]?\s*(?:ville|j'habite(?: à)?|habite(?: à)?|domicile)\s*:?\s*([^\n,;]{2,60})$/im)
  const c = m?.[1]?.trim()
  return c && !/^\d/.test(c) ? c : undefined
}

/**
 * Ce que Jarvis reçoit avec chaque demande : le fichier sans les lignes vides ni les rubriques vides,
 * au plus 1 500 signes (environ 400 jetons, une fraction de centime avec Haiku).
 */
export function lifeForAi(text: string, max = 1500): string {
  const lines = text.split('\n').map((l) => l.trimEnd())
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!l || /^[-*•]\s*$/.test(l) || /^[-*•]?\s*[^:]{1,40}:\s*(?:expire le|chaque année le)?\s*(?:\(.*\))?\s*$/.test(l)) continue
    if (/^relu chaque jour|^écris librement/i.test(l)) continue
    if (/^#/.test(l)) {
      // Une rubrique sans contenu ne passe pas
      const next = lines.slice(i + 1).find((x) => x.trim() && !/^[-*•]\s*$/.test(x.trim()) && !/^[-*•]?\s*[^:]{1,40}:\s*(?:expire le|chaque année le)?\s*(?:\(.*\))?\s*$/.test(x.trim()))
      if (!next || /^#/.test(next.trim())) continue
    }
    kept.push(l)
  }
  const out = kept.join('\n')
  return out.length > max ? `${out.slice(0, max - 1)}…` : out
}
