/**
 * Itinéraires écrits autrement (V0.52) : « Jour 1 - Samedi 6 mars : Luang Prabang », « Day 2 - 5 March 2027: Galle »,
 * « 08:30 Petit-déjeuner »… Le texte est réécrit dans la mise en page que `parseTrip` connaît (voir trip.ts).
 * Il faut des jours datés ou numérotés ET du vocabulaire de voyage : un planning de chantier n'en est pas un
 * (ses dates sont lues par docs.ts).
 */
import { stripAccents } from '../lib/text'

const FR = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
const EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const UP = ['JANVIER', 'FÉVRIER', 'MARS', 'AVRIL', 'MAI', 'JUIN', 'JUILLET', 'AOÛT', 'SEPTEMBRE', 'OCTOBRE', 'NOVEMBRE', 'DÉCEMBRE']
const LOW = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const WEEK = ['DIMANCHE', 'LUNDI', 'MARDI', 'MERCREDI', 'JEUDI', 'VENDREDI', 'SAMEDI']
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")

/** « mars », « févr. », « Dec » → 0 à 11 ; -1 sinon. */
export function monthIndex(word: string): number {
  const w = plain(word).replace(/\.$/, '')
  if (w.length < 3) return -1
  const exact = FR.indexOf(w) >= 0 ? FR.indexOf(w) : EN.indexOf(w)
  if (exact >= 0) return exact
  if (w === 'jui') return -1
  const hit = (list: string[]) => (w.length <= 5 ? list.findIndex((m) => m.startsWith(w)) : -1)
  return hit(FR) >= 0 ? hit(FR) : w.length <= 4 ? hit(EN) : -1
}

const DATE = String.raw`(\d{1,2})(?:er|st|nd|rd|th)?\s+(\p{L}{3,9}\.?)(?:\s+(\d{4}))?`
const NUM = String.raw`(?:(?:jour|journée|day|j)\s*(\d{1,2}))`
const WD = String.raw`(?:(?:lun|mar|mer|jeu|ven|sam|dim|mon|tue|wed|thu|fri|sat|sun)\p{L}*\.?,?\s+)?`
const SEP = String.raw`\s*(?:[:·—–-]|\s)\s*`
const DAY_DATED = new RegExp(`^(?:${NUM}${SEP})?\\(?${WD}${DATE}\\)?(?:\\s*[:·—–-]\\s*(.*))?$`, 'iu')
const DAY_NUMBERED = new RegExp(`^${NUM}\\s*[:·—–-]\\s*(.+)$`, 'iu')
const TRAVEL = [/\bh[oô]tel|hostel|guest ?house|h[eé]bergement|airbnb|resort|bungalow|villa\b/i, /\bvol\b|\bflight\b|a[eé]roport|airport/i, /\bplages?\b|beach|snorkel|plong[eé]e/i, /\btemple|mus[eé]e|museum|cascade|waterfall|\bfort\b|randonn[eé]e/i, /\btrain\b|\bbus\b|ferry|bateau|boat|taxi|tuk|hydravion/i, /\bnuit\b|\bnight\b|on dort|check-?in/i, /voyage|itin[eé]raire|s[eé]jour|\btrip\b|week-?end|road ?trip/i]

interface Day { date: Date; title: string; lines: string[] }

/** Réécrit un itinéraire libre dans la mise en page connue, ou null si ce n'en est pas un. */
export function normalizeTrip(raw: string, now: Date = new Date()): string | null {
  if (TRAVEL.filter((re) => re.test(raw)).length < 3) return null
  const lines = raw.replace(/\r\n?/g, '\n').replace(/[\f\u2029]/g, '\n').replace(/\u00a0/g, ' ').split('\n').map((l) => l.trim())
  const head = lines.slice(0, 40).join('\n')
  // L'année : celle du haut du document, sinon la première écrite, sinon la prochaine occurrence
  const year = Number(head.match(/\b(20[2-9]\d)\b/)?.[1] ?? raw.match(/\b(20[2-9]\d)\b/)?.[1]) || undefined
  // Le premier jour, pour « Jour 1 », « Jour 2 » : « du 12 au 14 mars 2027 », « à partir du 3 mai »
  const range = head.match(/\b(?:du|from)\s+(?:\p{L}+\s+)?(\d{1,2})(?:er)?(?:\s+(\p{L}{3,9}))?(?:\s+\d{4})?\s+(?:au|to)\s+(?:\p{L}+\s+)?\d{1,2}(?:er)?\s+(\p{L}{3,9})/iu)
  const rm = range ? (monthIndex(range[2] ?? '') >= 0 ? monthIndex(range[2]) : monthIndex(range[3])) : -1
  const at = (d: number, m: number, y?: string): Date => {
    let yy = y ? +y : year ?? now.getFullYear()
    const prev = days.at(-1)?.date
    // Sans année écrite : on avance avec les jours (décembre puis janvier), jamais loin dans le passé
    if (!y && prev && new Date(yy, m, d) < new Date(prev.getTime() - 200 * 864e5)) yy++
    if (!y && !year && !prev && new Date(yy, m, d).getTime() < now.getTime() - 60 * 864e5) yy++
    return new Date(yy, m, d)
  }
  const days: Day[] = []
  let first = -1
  let base: Date | undefined
  lines.forEach((l, i) => {
    const m = l.length <= 160 ? l.match(DAY_DATED) : null
    const mo = m ? monthIndex(m[3]) : -1
    let title = m?.[5]?.trim() ?? ''
    let date: Date | undefined
    if (m && mo >= 0 && +m[2] >= 1 && +m[2] <= 31) date = at(+m[2], mo, m[4])
    else {
      const n = l.length <= 160 ? l.match(DAY_NUMBERED) : null
      if (n && (base || rm >= 0)) {
        base ??= at(+range![1], rm)
        date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + +n[1] - 1)
        title = n[2].trim()
      }
    }
    // Un jour qui recule est une date citée dans le texte, pas une nouvelle journée
    if (date && (!days.length || date > days.at(-1)!.date)) {
      if (m?.[1] === '1' || !base) base ??= m?.[1] ? new Date(date.getFullYear(), date.getMonth(), date.getDate() - (+m[1] - 1)) : undefined
      if (first < 0) first = i
      days.push({ date, title, lines: [] })
      return
    }
    if (days.length) days.at(-1)!.lines.push(l)
  })
  if (days.length < 2) return null
  // Des dates très écartées : un échéancier, pas un voyage au jour le jour
  const span = (days.at(-1)!.date.getTime() - days[0].date.getTime()) / 864e5
  if (span > days.length * 3) return null

  const top = lines.slice(0, first).filter(Boolean)
  const title = (top.find((l) => l.length <= 80 && !/^version\b/i.test(l)) ?? 'Voyage').split(/\s*[,:]\s*(?=du\b|from\b|\d)/i)[0]
  const version = top.map((l) => l.match(/\bv(?:ersion)?\.?\s?(\d{1,3})\b/i)?.[1]).find(Boolean)
  const long = (d: Date) => `${d.getDate()} ${LOW[d.getMonth()]} ${d.getFullYear()}`
  const out = [title.replace(/\s*[-–—,]?\s*\bv(?:ersion)?\.?\s?\d{1,3}\b/i, '').trim() || 'Voyage', `Du ${long(days[0].date)} au ${long(days.at(-1)!.date)}`]
  if (version) out.push(`Version ${version} du ${long(now)}`)
  out.push('')
  for (const d of days) {
    const body = d.lines.map((l) => {
      const night = l.match(/^(?:[-•*]\s*)?(?:nuit|nuit[ée]e|h[ée]bergement|h[ôo]tel|logement|dodo|hotel|stay|night|accommodation)(?:\s*:\s*|\s+(?:à|a|au|in|at)\s+)(.+)$/i)
      if (night) return `On dort : ${night[1]}`
      // « 08:30 Petit-déjeuner », « 10h00 - Temple », « - 14h : cascade », « 9h-11h : visite »
      const t = l.match(/^(?:[-•*]\s*)?(?:vers\s+|à\s+)?(\d{1,2})\s?(?:h|:)\s?(\d{2})?(?:\s*(?:-|–|à)\s*(\d{1,2})\s?(?:h|:)\s?(\d{2})?(?=\s|$|\s*[:·]))?\s*(?:[-–—:·]\s*)?(\p{L}.*)$/iu)
      if (t && +t[1] < 24) return `• ${+t[1]}h${t[2] && t[2] !== '00' ? t[2] : ''}${t[3] ? `-${+t[3]}h${t[4] && t[4] !== '00' ? t[4] : ''}` : ''} · ${englishTimes(t[5])}`
      return l.replace(/^[-*]\s+/, '• ')
    })
    const t = d.title || body.find((l) => /\p{L}/u.test(l) && !/^•|^On dort/.test(l) && l.length < 100) || 'Journée'
    // Le titre du jour se termine par une ligne vide : la suite ne s'y colle pas
    out.push(`${WEEK[d.date.getDay()]} ${d.date.getDate()} ${UP[d.date.getMonth()]} ${d.date.getFullYear()} — ${t.slice(0, 1).toUpperCase()}${t.slice(1)}`, '', ...body, '')
  }
  return out.join('\n')
}

/** « arrival around 17:00 » → « arrivée vers 17h » : le lecteur du programme parle français. */
const englishTimes = (s: string) => s.replace(/\b(?:arrival|arriving|arrives?)\s+(?:around|at|about)\s+/gi, 'arrivée vers ').replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h: string, m: string) => `${+h}h${m === '00' ? '' : m}`)
