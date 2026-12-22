/**
 * Lire un document (V0.52), quel que soit son sujet : son type, ses dates utiles, son montant, sa référence.
 * Règles pures, sur l'iPhone, sans IA et hors ligne. Un doute donne « Document », jamais une invention.
 */
import { stripAccents } from '../lib/text'
import { monthIndex } from './tripLayout'
import { parseTrip } from './trip'

export type DocType = 'trip' | 'ticket' | 'booking' | 'invoice' | 'quote' | 'contract' | 'health' | 'admin' | 'manual' | 'planning' | 'other'
export const DOC_TYPES: Array<{ type: DocType; label: string; many: string; color: string }> = [
  { type: 'trip', label: 'Itinéraire', many: 'Voyages', color: '#007aff' },
  { type: 'ticket', label: 'Billet', many: 'Billets', color: '#ff9500' },
  { type: 'booking', label: 'Réservation', many: 'Réservations', color: '#34c759' },
  { type: 'invoice', label: 'Facture', many: 'Factures', color: '#af52de' },
  { type: 'quote', label: 'Devis', many: 'Devis', color: '#5856d6' },
  { type: 'contract', label: 'Contrat', many: 'Contrats', color: '#ff2d55' },
  { type: 'health', label: 'Santé', many: 'Santé', color: '#30b0c7' },
  { type: 'admin', label: 'Papier officiel', many: 'Papiers', color: '#a2845e' },
  { type: 'manual', label: 'Notice', many: 'Notices', color: '#8e8e93' },
  { type: 'planning', label: 'Planning', many: 'Plannings', color: '#5ac8fa' },
  { type: 'other', label: 'Document', many: 'Autres', color: '#8e8e93' },
]
export const docType = (t: DocType) => DOC_TYPES.find((x) => x.type === t) ?? DOC_TYPES.at(-1)!

/** Une date utile du document. `day` : AAAA-MM-JJ ; `time` : HH:MM ; `deadline` : à faire avant, pas un rendez-vous. */
export interface DocDate { day: string; time?: string; end?: string; text: string; deadline?: boolean }
export interface DocFacts { type: DocType; dates: DocDate[]; amount?: string; ref?: string }

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const p2 = (n: number) => String(n).padStart(2, '0')
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Mots qui désignent chaque type ; ceux du nom de fichier et du haut du document comptent triple. */
const SIGNS: Array<[DocType, RegExp]> = [
  ['ticket', /\b(?:e-?tickets?|billets?|boarding pass|carte d'embarquement|embarquement|passagers?|passenger|numero de vol|flight|siege|seat|voiture \d+|pnr|gate|porte d'embarquement|placement)\b/g],
  ['booking', /\b(?:confirmation de reservation|votre reservation|numero de reservation|booking|check-?in|check-?out|nuitees?|votre sejour|arrivee le|voyageurs?|chambre)\b/g],
  ['invoice', /\b(?:factures?|invoice|net a payer|montant du|total ttc|tva|quittance|recu de paiement|date d'echeance|reglement|prelevement|avis d'echeance)\b/g],
  ['quote', /\b(?:devis|estimation|proposition commerciale|offre valable|bon pour accord|quotation)\b/g],
  ['contract', /\b(?:contrat|bail|locataire|bailleur|avenant|conditions generales|signataires?|resiliation|assure|police d'assurance|clause|preavis)\b/g],
  ['health', /\b(?:ordonnance|laboratoire|analyses?|patient|docteur|dr|medecin|posologie|radiologie|vaccin|vaccination|compte rendu medical|hopital|clinique)\b/g],
  ['admin', /\b(?:passeport|passport|visa|attestation|certificat|avis d'imposition|impots?|prefecture|mairie|etat civil|numero fiscal|carte d'identite|convocation|declaration)\b/g],
  ['manual', /\b(?:notice|mode d'emploi|manuel|guide d'utilisation|user manual|installation|depannage|entretien|avertissement|bouton|appareil)\b/g],
  ['planning', /\b(?:planning|calendrier|programme|echeancier|retroplanning|semaine \d+|phase \d+|jalons?|seances?|agenda)\b/g],
]

function typeOf(text: string, name: string, dates: DocDate[]): DocType {
  if (parseTrip(text)) return 'trip'
  const file = ` ${plain(name).replace(/[_\-.]+/g, ' ')} `
  const head = plain(text.slice(0, 500))
  const body = plain(text.slice(0, 12_000))
  const count = (s: string, re: RegExp) => new Set(s.match(re) ?? []).size
  let best: DocType = 'other'
  let top = 0
  for (const [type, re] of SIGNS) {
    const score = 3 * count(file, re) + 2 * count(head, re) + count(body, re)
    if (score > top) { top = score; best = type }
  }
  if (top >= 3) return best
  return new Set(dates.map((d) => d.day)).size >= 5 ? 'planning' : top >= 2 ? best : 'other'
}

const YEAR = String.raw`(20[2-9]\d)`
const WRITTEN = String.raw`(\d{1,2})(?:er|st|nd|rd|th)?\s+(\p{L}{3,9}\.?)(?:\s+${YEAR})?`
const US = String.raw`(\p{L}{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,\s+${YEAR}`
const SLASH = String.raw`(\d{1,2})[/.](\d{1,2})(?:[/.](20[2-9]\d|\d{2}))?`
const ISO = String.raw`${YEAR}-(\d{2})-(\d{2})`
const ANY = new RegExp(`(?<![\\d/.,])(?:${ISO}|${SLASH}(?![\\d/]|[.,]\\d)|${US}|${WRITTEN})(?!\\p{L})`, 'giu')
const TIME = /(?<![\d/.,])([01]?\d|2[0-3])\s?(?:h|:)\s?([0-5]\d)?(?![\d/]|\p{L})/giu
const DEADLINE = /\b(?:echeances?|avant le|au plus tard|date limite|a payer|a regler|paiement (?:le|du|avant)|jusqu'au|valable|expire|expiration|fin de validite|due|deadline|delai|a rendre|a renvoyer|preavis)\b/
/** Des dates qui datent le document lui-même, ou une vie passée : rien à faire avec. */
const NOISE = /\b(?:fait (?:a|le)|edite|emise? le|date d'emission|date de facture|date d'edition|imprime|ne\(?e?\)? le|naissance|created|issued|version|mis a jour|copyright|siret|page|periode)\b/

/** Les dates utiles, avec la ligne qui les explique. Sans année : celle du document, sinon la prochaine occurrence. */
export function readDates(text: string, now: Date): DocDate[] {
  const lines = text.replace(/\r\n?|\f/g, '\n').split('\n').map(oneLine)
  const years = [...text.matchAll(/\b(20[2-9]\d)\b/g)].map((m) => +m[1])
  const docYear = years.length ? [...new Set(years)].sort((a, b) => years.filter((y) => y === b).length - years.filter((y) => y === a).length || b - a)[0] : undefined
  const out: DocDate[] = []
  for (let i = 0; i < lines.length && out.length < 80; i++) {
    const l = lines[i]
    if (!l) continue
    for (const m of l.matchAll(ANY)) {
      let y: number | undefined; let mo = -1; let d = 0
      if (m[1]) { y = +m[1]; mo = +m[2] - 1; d = +m[3] }
      else if (m[4]) {
        d = +m[4]; mo = +m[5] - 1; y = m[6] ? (m[6].length === 2 ? 2000 + +m[6] : +m[6]) : undefined
        // « 12/01 » sans année : seulement en tête de ligne (planning) ; « 3/4 » dans une phrase est une fraction
        if (!m[6] && (m.index! > 12 || /\.\d/.test(m[0]))) continue
      } else if (m[7]) { mo = monthIndex(m[7]); d = +m[8]; y = +m[9] }
      else { d = +m[10]; mo = monthIndex(m[11]); y = m[12] ? +m[12] : undefined }
      if (mo < 0 || mo > 11 || d < 1 || d > 31) continue
      if (y === undefined) {
        y = docYear ?? now.getFullYear()
        if (!docYear && new Date(y, mo, d).getTime() < now.getTime() - 45 * 864e5) y++
      }
      const date = new Date(y, mo, d)
      if (date.getMonth() !== mo) continue
      const rest = l.slice(m.index! + m[0].length)
      const before = l.slice(0, m.index!)
      if (NOISE.test(plain(before)) && !DEADLINE.test(plain(before))) continue
      const times = [...rest.matchAll(TIME)].filter((t) => /h/i.test(t[0]) || t[2])
      const clock = (t?: RegExpMatchArray) => (t ? `${p2(+t[1])}:${t[2] ?? '00'}` : undefined)
      const near = times[0] && times[0].index! < 60 ? times[0] : undefined
      const second = near && times[1] && /^\s*(?:-|–|à|a|au|jusqu'à|to|→)\s*$/i.test(rest.slice(near.index! + near[0].length, times[1].index)) ? times[1] : undefined
      // Le sens de la date : sa ligne sans la date ; une ligne vide de sens prend sa voisine
      let label = oneLine(l.replace(m[0], ' ').replace(near?.[0] ?? '', ' ').replace(second?.[0] ?? '', ' '))
        .replace(/\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/gi, ' ').replace(/\s+/g, ' ')
        .replace(/\([^)\d]*\)/g, ' ').replace(/\s+(?:avant\s+)?le\s*(?=[:;,(]|$)/gi, ' ').replace(/^[\s:;,.·•|–—→-]*(?:au )?plus tard\b/i, '')
        .replace(/^[\s:;,.·•|–—→-]+|[\s:;,.·•|–—→-]+$/g, '').replace(/\s+:/g, ' :').replace(/\s+/g, ' ').replace(/\s+(?:le|du|au|à|avant le|avant)$/i, '').replace(/^(?:le|du|au|à)\s+(?=\p{L})/iu, '').replace(/[\s:;,.–—-]+$/, '').trim()
      if ((label.match(/\p{L}/gu)?.length ?? 0) < 4) {
        const next = lines.slice(i + 1, i + 3).find((x) => /\p{L}{4}/u.test(x))
        const prev = lines.slice(Math.max(0, i - 2), i).reverse().find((x) => /\p{L}{4}/u.test(x))
        // « DATE D'ÉCHÉANCE » sur la ligne d'avant ; un en-tête de planning explique les lignes d'après
        const route = lines.slice(Math.max(0, i - 3), i + 3).find((x) => /→|->/.test(x))
        const pick = route ?? (DEADLINE.test(plain(prev ?? '')) ? prev : next ?? prev) ?? ''
        if (NOISE.test(plain(prev ?? '')) && !DEADLINE.test(plain(prev ?? ''))) continue
        label = oneLine(`${(label.match(/\p{L}/gu)?.length ?? 0) > 1 ? label : ''} ${pick.replace(ANY, ' ')}`)
      }
      if ((label.match(/\p{L}/gu)?.length ?? 0) < 4) continue
      const deadline = DEADLINE.test(plain(`${label} ${before}`))
      const day = `${y}-${p2(mo + 1)}-${p2(d)}`
      const clean = label.slice(0, 1).toUpperCase() + label.slice(1)
      const text1 = clean.length > 90 ? `${clean.slice(0, 87).replace(/\s+\S*$/, '')}…` : clean
      if (out.some((x) => x.day === day && (x.text === text1 || (!near && !x.time && x.deadline === deadline)))) continue
      out.push({ day, ...(near ? { time: clock(near) } : {}), ...(second ? { end: clock(second) } : {}), text: text1, ...(deadline ? { deadline: true } : {}) })
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? '').localeCompare(b.time ?? '')).slice(0, 40)
}

const MONEY = /(?:(€|\$|£|฿|USD|EUR|THB|LKR|LAK|MVR)\s?)?(\d{1,3}(?:[ .,\u202f\u00a0]\d{3})+(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?)\s?(€|\$|£|฿|euros?|EUR|USD|THB|LKR|LAK|MVR|CHF)?(?![\p{L}\d])/giu
/** Le montant qui compte : celui de la ligne « total », « net à payer », « montant dû ». */
export function readAmount(text: string): string | undefined {
  const lines = text.split('\n').map(oneLine)
  const rank = (l: string) => (/net a payer|total ttc|montant (?:total |ttc )?(?:du|a (?:payer|regler))|total a payer|amount due|grand total/.test(l) ? 3 : /\btotal\b/.test(l) && !/sous-total|total ht\b/.test(l) ? 2 : /\b(?:montant|prix|loyer|tarif)\b/.test(l) ? 1 : 0)
  let best: { r: number; s: string } | undefined
  lines.forEach((l, i) => {
    const r = rank(plain(l))
    if (!r || (best && best.r >= r)) return
    for (const src of [l, lines[i + 1] ?? '']) {
      const hit = [...src.matchAll(MONEY)].filter((m) => m[1] || m[3]).at(-1)
      if (hit) { best = { r, s: `${hit[2].trim()} ${(hit[3] ?? hit[1]).replace(/^euros?$/i, '€').replace(/^EUR$/i, '€')}` }; break }
    }
  })
  return best?.s
}

/** Référence de dossier, de réservation, de facture : un code avec au moins un chiffre. */
export function readRef(text: string): string | undefined {
  const m = text.slice(0, 8000).match(/\b(?:r[ée]f(?:[ée]rence)?|pnr|dossier|r[ée]servation|booking|facture|invoice|contrat|commande)\s*(?:n[°ºo]\.?|num[ée]ro|number|no\.?|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,19})\b/i)
  return m && /\d/.test(m[1]) && !/^\d{1,2}-\d{1,2}-/.test(m[1]) ? m[1].toUpperCase() : undefined
}

export function readDoc(text: string, name: string, now: Date = new Date()): DocFacts {
  const dates = readDates(text, now)
  const type = typeOf(text, name, dates)
  const amount = readAmount(text)
  const ref = readRef(text)
  return { type, dates: type === 'trip' ? [] : dates, ...(amount && type !== 'trip' ? { amount } : {}), ...(ref && type !== 'trip' ? { ref } : {}) }
}

/** Type nommé dans une phrase : « c'est une facture », « plutôt un contrat ». */
export function typeInWords(s: string): DocType | undefined {
  const t = plain(s)
  const W: Array<[RegExp, DocType]> = [[/\bitineraire|voyage\b/, 'trip'], [/\bbillets?\b/, 'ticket'], [/\breservations?\b/, 'booking'], [/\bfactures?\b/, 'invoice'], [/\bdevis\b/, 'quote'], [/\bcontrats?|bail\b/, 'contract'], [/\bordonnance|sante|medical\b/, 'health'], [/\bpapier|officiel|administrati\w+\b/, 'admin'], [/\bnotice|manuel|mode d'emploi\b/, 'manual'], [/\bplanning|calendrier|echeancier\b/, 'planning'], [/\b(?:simple )?document\b/, 'other']]
  return W.find(([re]) => re.test(t))?.[1]
}
