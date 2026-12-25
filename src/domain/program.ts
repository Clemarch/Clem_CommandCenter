/**
 * Programme du voyage dans la journée (V0.51) : chaque jour d'un carnet (voir trip.ts) devient une suite
 * de moments à l'heure, posés dans l'agenda du Cockpit pour que les créneaux libres soient justes.
 *
 * - fixe : transport ou réservation, proposé pour le Calendrier de l'iPhone ;
 * - souple : visite, repas, balade : occupe la journée, reste dans le Cockpit ;
 * - libre : « Après-midi libre » : montré, mais laisse la place aux tâches.
 *
 * Tout est lu sur l'iPhone, sans IA. Une durée absente du carnet est estimée, jamais au-delà du moment suivant.
 */
import { stripAccents } from '../lib/text'
import type { CalEvent } from './rules/dashboard'

export type ProgramKind = 'fixed' | 'soft' | 'free'
export interface ProgramItem { /** Minutes depuis minuit. */ start: number; end: number; /** V0.72 : la fin n'est pas écrite dans le document, elle est estimée. */ guess?: true; title: string; kind: ProgramKind }
export interface ProgramDay { date: string; title: string; body?: string; label?: string; sleep?: string }
/**
 * Retouche d'un moment (V0.52), dite à Jarvis : le PDF ne change pas, l'agenda si. `n` : rang du moment dans la journée
 * écrite ; -1 : moment ajouté. Les heures sont en minutes.
 */
export interface ProgramEdit { date: string; n: number; title: string; start?: number; end?: number; name?: string; remove?: boolean; to?: string }
/**
 * V0.73 : ce que tu as retiré du voyage, pour toutes les versions du carnet à venir : un lieu (« Mae Salong ne fait plus
 * partie du voyage », ou seulement un jour), ou un moment précis que la version du moment ne contient plus.
 */
export interface Gone { place?: string; title?: string; date?: string }
/** Ce que ce module lit d'un voyage rangé (TripRecord). */
export interface ProgramTrip { key: string; projectId?: string; start?: string; end?: string; importedAt?: string; days?: ProgramDay[]; edits?: ProgramEdit[]; gone?: Gone[] }

const T = '(\\d{1,2})\\s?h\\s?([0-5]\\d)?(?!\\w)'
const min = (h: string, m?: string) => +h * 60 + (m ? +m : 0)
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

const TRANSPORT = /^(?:le |la |l'|un |une )?(?:bus|car|train|tgv|vol|avion|hydravion|ferry|bateau|slow boat|speed ?boat|minivan|minibus|van prive|navette|flight|boat|seaplane)\b/
/** Un trajet réservé d'une ville à l'autre (bus, train, vol, bateau), pas un taxi. */
export const isTransport = (title: string) => TRANSPORT.test(plain(title))
const RIDE = /^(?:grab|uber|taxi|songthaew|tuk|dhoni|transition|a pied|marche|transfert|metro|scooter)\b/
const MEAL = /\b(?:petit-dejeuner|dejeuner|diner|brunch|reveillon|breakfast|lunch|dinner)\b/
/** « réservé à l'avance », « billet réservé » ; pas « à réserver », « rien de réservé », « non réservé ». */
const BOOKED = /(?<!\b(?:rien de|non|pas(?: encore)?) )\breservee?s?\b/
const FREE = /^(?:(?:apres-midi|matinee?|matin|soiree?|soir|journee|temps)\s+libre)\b/
const PERIOD: Array<[RegExp, number, number]> = [
  [/^(?:le )?matin(?:ee)?\b/, 9 * 60, 12 * 60],
  [/^(?:l')?apres-midi\b/, 14 * 60, 18 * 60],
  [/^(?:le )?soir(?:ee)?\b/, 19 * 60, 21 * 60],
]

/** « environ 1h30 à 2h », « 45 minutes à 1h », « environ 20 à 25 minutes » → la plus longue, en minutes. */
function durationOf(text: string): number | undefined {
  const t = plain(text)
  const one = '(?:\\d{1,2}\\s?h(?:\\s?\\d{2})?|\\d{1,3}\\s?(?:min(?:utes?)?|heures?))'
  const m = t.match(new RegExp(`(?:environ|pendant|compter)\\s+((?:\\d{1,3}\\s+a\\s+)?${one}(?:\\s+a\\s+${one})?)`)) ?? t.match(/(\d{1,3}\s?min(?:utes?)?(?:\s+a\s+\d{1,2}\s?h(?:\s?\d{2})?)?)/)
  if (!m) return undefined
  const all = [...m[1].matchAll(/(\d{1,3})\s?(h|min|heure)[a-z]*\s?(\d{2})?/g)].map((x) => (x[2] === 'min' ? +x[1] : +x[1] * 60 + (x[2] === 'h' && x[3] ? +x[3] : 0)))
  const d = Math.max(0, ...all)
  return d >= 5 && d <= 14 * 60 ? d : undefined
}

/** Le titre d'un moment, sans numéro, parenthèse d'horaires ni explication. */
function titleOf(raw: string): string {
  let t = oneLine(raw).replace(/^\d{1,2}\.\s+/, '')
  // « Matin : le pont aux neuf arches » : l'heure est déjà donnée, le titre est la suite
  t = t.replace(/^(?:(?:le )?matin(?:ée)?|(?:l['’])?après-midi|(?:le )?soir(?:ée)?)\s+:\s+(?=\p{L}{2})/iu, '')
  t = t.replace(/\s*\([^)]*\)?/g, '').split(/\s*;\s|\s:\s|\.\s/)[0]
  t = t.replace(/,?\s*(?:environ|vers)\s+\d.*$/i, '').replace(/,\s*(?:arrivée|retour)$/i, '').replace(/,\s*(?:déjà\s+)?réservée?s?(?:\s+(?:la veille|à l['’]avance))?$/i, '').replace(/[\s.,:;]+$/, '')
  return cap(t.length > 80 ? `${t.slice(0, 77).replace(/\s+\S*$/, '')}…` : t)
}

interface Raw { start?: number; end?: number; dur?: number; title: string; kind: ProgramKind; numbered: boolean }

const kindOf = (title: string, text: string): ProgramKind => {
  const p = plain(title)
  if (FREE.test(p)) return 'free'
  if (RIDE.test(p)) return 'soft'
  return TRANSPORT.test(p) || /^depart (?:de|du|d'|en|pour|vers)\b/.test(p) || BOOKED.test(plain(text)) ? 'fixed' : 'soft'
}

/** « Massage (18h30-20h) » : un titre court suivi d'un créneau, rien d'autre (« boutique (ouverte 9h-18h) » n'en est pas un). */
const SLOT_AT_END = new RegExp(`^[^(]{3,60}\\(${T}\\s*[-–]\\s*${T}\\)\\.?$`)

/** Une puce (« • 12h30 · Déjeuner… », « • 1. Tour de Belém (vers 13h30, 45 minutes à 1h) », « • Après-midi libre : … »). */
function readBullet(block: string): Raw | null {
  const text = block.replace(/^•\s*/, '')
  const flat = oneLine(text)
  // La première ligne porte le titre ; « Horaires : … », « Ce que c'est : … » viennent en dessous
  const first = oneLine(text.split('\n')[0])
  const lead = flat.match(new RegExp(`^(?:vers\\s+)?${T}(?:\\s*[-–]\\s*${T})?\\s*·\\s*(.+)$`, 'i'))
  if (lead) {
    // L'arrivée écrite dans le texte (« Départ, arrivée à Pinhão vers 17h ») vaut mieux qu'une durée estimée
    const start = min(lead[1], lead[2])
    const arr = lead[5].match(new RegExp(`\\b(?:arriv[ée]e?|retour)\\b[^.;:]{0,40}?\\bvers\\s+${T}`, 'i'))
    const end = lead[3] ? min(lead[3], lead[4]) : arr ? min(arr[1], arr[2]) : undefined
    const title = titleOf(first.replace(/^.*?·\s*/, ''))
    // « Massage de 2h » dure 2 h ; « Train de 9h » part à 9 h
    // V0.72 : « Bus Chiang Rai → Chiang Khong, 2h » : la durée du trajet, donnée à la fin
    const ride = TRANSPORT.test(plain(title)) || RIDE.test(plain(title)) ? plain(first).match(/[,(]\s*(\d{1,2})\s?h\s?(\d{2})?\)?\.?$|[,(]\s*(\d{1,3})\s?min(?:utes?)?\)?\.?$/) : null
    const rideMin = ride ? (ride[3] ? +ride[3] : min(ride[1], ride[2])) : undefined
    const lasts = TRANSPORT.test(plain(title)) ? null : plain(title).match(/^[a-z]+ de (\d)\s?h(\d{2})?\b/)
    return { start, ...(end && end > start ? { end } : {}), dur: durationOf(lead[5].split(/\.\s/)[0]) ?? (rideMin && rideMin <= 14 * 60 ? rideMin : undefined) ?? (lasts ? min(lasts[1], lasts[2]) : undefined), title, kind: kindOf(title, lead[5].split(/\.\s/)[0]), numbered: false }
  }
  const numbered = /^\d{1,2}\.\s/.test(flat)
  const title = titleOf(first)
  if (!title) return null
  const kind = kindOf(title, flat.split(/\.\s(?!\d)/).slice(0, numbered ? 2 : 1).join('. '))
  const paren = [...flat.slice(0, 260).matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).find((x) => new RegExp(T).test(x))
  if (paren && (numbered || /^(?:le |la |l['’])/i.test(flat) || MEAL.test(plain(title)) || PERIOD.some(([re]) => re.test(plain(flat))) || SLOT_AT_END.test(first))) {
    const range = paren.match(new RegExp(`${T}\\s*[-–]\\s*${T}`))
    if (range) return { start: min(range[1], range[2]), end: min(range[3], range[4]), title, kind, numbered }
    const until = paren.match(new RegExp(`\\bjusqu(?:'|’)?(?:[àa]|e|e vers)\\s+(?:vers\\s+)?${T}`, 'i'))
    // « environ 2h » seul est une durée, pas une heure de la journée
    const rest = paren.replace(/\b(?:environ|pendant)\s+[^,;)]*/gi, '').replace(/jusqu[^,;)]*/gi, '')
    const at = rest.match(new RegExp(T))
    const end = until ? min(until[1], until[2]) : undefined
    if (at) return { start: min(at[1], at[2]), ...(end ? { end } : {}), dur: durationOf(paren), title, kind, numbered }
    if (end) return { end, title, kind, numbered }
  }
  for (const [re, a, b] of PERIOD) if (re.test(plain(title))) return { start: a, dur: b - a, title, kind, numbered }
  return numbered ? { title, kind, numbered } : null
}

/** Avant les puces : le transport du jour ou la prise en charge, écrits en phrases (« prendre celui de 8h… Arrivée vers 11h »). */
function readIntro(intro: string, dayTitle: string): Raw[] {
  const out: Raw[] = []
  for (const para of intro.split(/\n+/).map(oneLine).filter(Boolean)) {
    // « Sinon : … », « Pourquoi pas en bus : … » : une autre option, pas le programme
    if (/^(?:sinon|autre option|pourquoi|en cas|si )/i.test(para)) continue
    const lead = para.match(new RegExp(`^${T}\\s*·\\s*(.+)$`))
    if (lead) {
      const title = titleOf(lead[3])
      out.push({ start: min(lead[1], lead[2]), dur: durationOf(lead[3]), title, kind: /^depart\b/.test(plain(title)) ? 'fixed' : kindOf(title, title), numbered: false })
      continue
    }
    const pick = para.match(new RegExp(`prise en charge[^.;]*?${T}[^.;]*?\\bretour (?:vers|à)\\s+${T}`, 'i'))
    if (pick) {
      out.push({ start: min(pick[1], pick[2]), end: min(pick[3], pick[4]), title: dayTitle, kind: 'soft', numbered: false })
      continue
    }
    if (!TRANSPORT.test(plain(para))) continue
    const at = para.match(new RegExp(`(?:celui de|celle de|d[ée]part (?:à|vers|de)|\\bpart\\b[^.;]{0,40}?(?:à|vers))\\s+${T}`, 'i'))
    if (!at) continue
    const arr = para.match(new RegExp(`\\barriv[ée]e?\\b[^.;]{0,40}?(?:vers|à)\\s+${T}`, 'i'))
    const start = min(at[1], at[2])
    const end = arr ? min(arr[1], arr[2]) : undefined
    out.push({ start, ...(end && end > start ? { end } : {}), dur: durationOf(para), title: titleOf(para.split(/,|\s+(?:vers|environ)\s+\d/)[0]).replace(/^(?:Le|La|L['’]|Un|Une)\s+/, '').replace(/\s+part de\s+/, ' depuis ').replace(/^./, (c) => c.toUpperCase()), kind: 'fixed', numbered: false })
  }
  // « Ferry de 9h30 pour Koh Lipe » : l'heure n'est que dans le titre du jour
  const inTitle = TRANSPORT.test(plain(dayTitle)) && dayTitle.match(new RegExp(`\\bde\\s+${T}`, 'i'))
  if (inTitle && !out.some((r) => r.kind === 'fixed')) out.push({ start: min(inTitle[1], inTitle[2]), title: dayTitle.replace(inTitle[0], '').replace(/\s+/g, ' '), kind: 'fixed', numbered: false })
  return out
}

/** Les moments d'une journée, dans l'ordre, sans trou inventé ni chevauchement. */
export function dayProgram(day: ProgramDay): ProgramItem[] {
  if (!day.body) return []
  const cut = day.body.search(/^•/m)
  const intro = cut < 0 ? day.body : day.body.slice(0, cut)
  const raws = readIntro(intro, day.title)
  if (cut >= 0) for (const b of day.body.slice(cut).split(/\n(?=•)/)) { const r = readBullet(b); if (r) raws.push(r) }

  // Un moment sans heure suit le précédent ; en tête de journée, il remplit la matinée jusqu'à la première heure connue
  const timed: Raw[] = []
  const head: Raw[] = []
  for (const r of raws) {
    const prev = timed.at(-1)
    if (r.start !== undefined) { timed.push({ ...r }); continue }
    if (r.end !== undefined && prev?.start !== undefined) { timed.push({ ...r, start: prev.end ?? Math.min(prev.start + (prev.dur ?? 90), r.end - 30) }); continue }
    if (!prev) { head.push(r); continue }
    // Déjà compris dans une plage longue (excursion à la journée) : la plage le contient
    if (prev.end !== undefined) continue
    prev.title = `${prev.title}, puis ${r.title}`
    prev.dur = undefined
    prev.end = undefined
    prev.numbered = true
  }
  if (head.length) {
    const first = Math.min(...timed.map((r) => r.start!), 18 * 60)
    if (first > 9 * 60) timed.push({ start: 9 * 60, end: first, title: day.title, kind: 'soft', numbered: true })
  }
  timed.sort((a, b) => a.start! - b.start!)

  // Le même départ écrit en phrase puis en puce (« Le bateau part vers 10h30 », « • 10h30 · Départ ») : un seul moment
  const merged: Raw[] = []
  for (const r of timed) {
    const same = merged.find((m) => m.start === r.start)
    if (!same) { merged.push(r); continue }
    const better = same.kind === 'fixed' ? same : r.kind === 'fixed' ? r : same
    const other = better === same ? r : same
    Object.assign(same, { ...better, end: better.end ?? other.end, dur: better.dur ?? other.dur })
  }
  return merged.map((r, i): ProgramItem => {
    const next = merged.slice(i + 1).find((x) => x.start! > r.start!)?.start
    const p = plain(r.title)
    const guess = r.dur ?? (RIDE.test(p) ? 30 : MEAL.test(p) ? 90 : r.numbered && next !== undefined ? next - r.start! : 60)
    let end = r.end && r.end > r.start! ? r.end : r.start! + guess
    // Une heure écrite est gardée ; une durée estimée s'arrête au moment suivant
    if (r.end === undefined && next !== undefined) end = Math.min(end, next)
    return { start: r.start!, end: Math.min(Math.max(end, r.start! + 10), 24 * 60 - 1), title: r.title, kind: r.kind, ...(r.end === undefined && r.dur === undefined ? { guess: true as const } : {}) }
  }).filter((x) => x.start < 24 * 60)
}

/**
 * Le voyage qui décrit le mieux une date : parmi ceux qui la couvrent, un jour détaillé d'abord,
 * puis le dernier rangé (un carnet « Thaïlande » tiré du guide général passe devant lui).
 */
export function tripOn<X extends ProgramTrip>(trips: X[], date: string): X | null {
  return trips.filter((t) => t.start && t.end && t.start <= date && date <= t.end)
    .sort((a, b) => Number(!!b.days?.some((d) => d.date === date)) - Number(!!a.days?.some((d) => d.date === date)) || (b.importedAt ?? '').localeCompare(a.importedAt ?? ''))[0] ?? null
}

const asWords = (s: string) => ` ${plain(s).replace(/[^a-z0-9]+/g, ' ').trim()} `
/** Ce titre parle-t-il de ce lieu ? Le nom entier, pas un morceau de mot (« Pai » n'est pas dans « paiement »). */
export const namesPlace = (title: string, place: string): boolean => asWords(place).trim() !== '' && asWords(title).includes(asWords(place))
/** Le lieu retiré du voyage que ce titre nomme, s'il y en a un pour ce jour. */
export const goneFor = (gone: Gone[] | undefined, title: string, date?: string): Gone | undefined =>
  gone?.find((g) => g.place && (!g.date || g.date === date) && namesPlace(title, g.place))

export interface DayMoment extends ProgramItem { id: string; edited?: boolean }

/** Le programme d'une date, retouches comprises. */
export function tripProgram(trip: ProgramTrip, date: string): DayMoment[] {
  const edits = trip.edits ?? []
  const raw = (d: string) => { const day = trip.days?.find((x) => x.date === d); return day ? dayProgram(day) : [] }
  const id = (d: string, n: number | string) => `${PROGRAM_PREFIX}${trip.key}:${d}:${n}`
  const apply = (p: ProgramItem, e?: ProgramEdit): ProgramItem => (e ? { ...p, ...(e.start !== undefined ? { start: e.start } : {}), ...(e.end !== undefined ? { end: e.end } : {}), ...(e.name ? { title: e.name } : {}) } : p)
  const out: DayMoment[] = raw(date).flatMap((p, n) => {
    const e = edits.find((x) => x.date === date && x.n === n)
    return e?.remove || (e?.to && e.to !== date) ? [] : [{ ...apply(p, e), id: id(date, n), ...(e ? { edited: true } : {}) }]
  })
  // Déplacés depuis un autre jour
  for (const e of edits.filter((x) => x.n >= 0 && x.to === date && x.date !== date && !x.remove)) {
    const p = raw(e.date)[e.n]
    if (p) out.push({ ...apply(p, e), id: id(e.date, e.n), edited: true })
  }
  edits.filter((x) => x.n < 0 && x.date === date && !x.remove).forEach((e) => out.push({ start: e.start ?? 9 * 60, end: e.end ?? (e.start ?? 9 * 60) + 60, title: e.name ?? e.title, kind: 'soft', id: id(date, `a${-e.n}`), edited: true }))
  // V0.73 : un lieu retiré du voyage ne revient pas, sauf un moment que tu as ajouté toi-même
  return out.filter((p) => /:a\d+$/.test(p.id) || !goneFor(trip.gone, p.title, date)).sort((a, b) => a.start - b.start)
}

/** Une nouvelle version arrive : les retouches suivent leur moment (même jour, même titre) ; les autres sont rendues.
 * V0.73 : un moment retiré le reste, même si le carnet le décale de quelques jours ; s'il n'y est plus, `gone` s'en souvient. */
export function carryEdits(edits: ProgramEdit[], days: ProgramDay[], was: Gone[] = []): { kept: ProgramEdit[]; lost: ProgramEdit[]; gone: Gone[] } {
  const kept: ProgramEdit[] = []
  const lost: ProgramEdit[] = []
  const gone: Gone[] = was.filter((g) => !g.title)
  const removed = [...edits.filter((e) => e.remove && e.n >= 0), ...was.filter((g) => g.title && g.date).map((g): ProgramEdit => ({ date: g.date!, n: 0, title: g.title!, remove: true }))]
  for (const e of removed) {
    const found = days.flatMap((d) => dayProgram(d).flatMap((p, n) => (plain(p.title) === plain(e.title) && Math.abs(Date.parse(d.date) - Date.parse(e.date)) <= 3 * 864e5 ? [{ date: d.date, n }] : [])))
    // Un titre qui revient plusieurs fois (« Déjeuner ») ne se suit que le même jour
    const hit = found.find((x) => x.date === e.date) ?? (found.length === 1 ? found[0] : undefined)
    if (hit && !kept.some((k) => k.date === hit.date && k.n === hit.n)) kept.push({ ...e, ...hit })
    else if (!hit) gone.push({ title: e.title, date: e.date })
  }
  for (const e of edits) {
    if (e.n < 0) { kept.push(e); continue }
    if (e.remove) continue
    const day = days.find((d) => d.date === e.date)
    const n = day ? dayProgram(day).findIndex((p) => plain(p.title) === plain(e.title)) : -1
    if (n >= 0) kept.push({ ...e, n })
    else lost.push(e)
  }
  return { kept, lost, gone }
}

const clockOf = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`
/** Ce qui change d'une version à l'autre, à partir d'aujourd'hui : nuits, heures, moments ajoutés ou retirés. */
export function diffDays(before: ProgramDay[], after: ProgramDay[], today: string): string[] {
  const out: string[] = []
  const short = (d: ProgramDay) => d.label ?? d.date
  for (const a of after.filter((d) => d.date >= today)) {
    const b = before.find((d) => d.date === a.date)
    if (!b) { out.push(`+ ${short(a)} : ${a.title}`); continue }
    if (a.body === b.body && a.title === b.title && a.sleep === b.sleep) continue
    const at = out.length
    if (a.title !== b.title) out.push(`~ ${short(a)} : ${a.title}`)
    if (a.sleep && b.sleep && a.sleep.replace(/\s*\(.*/, '') !== b.sleep.replace(/\s*\(.*/, '')) out.push(`~ ${short(a)}, nuit : ${a.sleep}`)
    const old = dayProgram(b); const now = dayProgram(a)
    for (const p of now) {
      const o = old.find((x) => plain(x.title) === plain(p.title))
      if (!o) out.push(`+ ${short(a)}, ${clockOf(p.start)} : ${p.title}`)
      else if (o.start !== p.start) out.push(`~ ${short(a)}, ${p.title} : ${clockOf(p.start)} au lieu de ${clockOf(o.start)}`)
    }
    for (const o of old) if (!now.some((p) => plain(p.title) === plain(o.title))) out.push(`− ${short(a)} : ${o.title}`)
    if (out.length === at) out.push(`~ ${short(a)} : détails modifiés`)
  }
  for (const b of before.filter((d) => d.date >= today)) if (!after.some((d) => d.date === b.date)) out.push(`− ${short(b)} : ${b.title}`)
  return out.slice(0, 20)
}

export const PROGRAM_PREFIX = 'trip:'
export const isProgram = (id: string) => id.startsWith(PROGRAM_PREFIX)
/** « trip:thailande:2026-12-24:3 » ; un moment ajouté a le rang « a1 » (n = -1). */
export function parseProgramId(id: string): { key: string; date: string; n: number } | null {
  const m = id.match(/^trip:(.+):(\d{4}-\d{2}-\d{2}):(a?)(\d+)$/)
  return m ? { key: m[1], date: m[2], n: m[3] ? -+m[4] : +m[4] } : null
}
/** Le projet du voyage auquel appartient un moment du programme. */
export async function projectOfProgram(id: string): Promise<string | undefined> {
  const { getMeta } = await import('./actions')
  const p = parseProgramId(id)
  return p ? (await getMeta<Record<string, ProgramTrip>>('trips'))?.[p.key]?.projectId : undefined
}

const atMin = (date: string, m: number) => { const [y, mo, d] = date.split('-').map(Number); return new Date(y, mo - 1, d, Math.floor(m / 60), m % 60).toISOString() }

/** Les moments fixes et souples de tous les jours détaillés, au format de l'agenda (les moments libres ne bloquent rien). */
export function programEvents(trips: ProgramTrip[]): CalEvent[] {
  const dates = [...new Set(trips.flatMap((t) => [...(t.days ?? []).map((d) => d.date), ...(t.edits ?? []).map((e) => e.to ?? e.date)]))].sort()
  return dates.flatMap((date) => {
    const trip = tripOn(trips, date)
    if (!trip) return []
    return tripProgram(trip, date).flatMap((p) => (p.kind === 'free' ? [] : [{ id: p.id, title: p.title, start: atMin(date, p.start), end: atMin(date, p.end), program: p.kind, ...(p.guess ? { guess: true as const } : {}) }]))
  })
}

const words = (s: string) => new Set(plain(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4))
/** Le même moment est déjà dans le Calendrier : un mot en commun et une heure de début proche. */
export function sameMoment(a: Pick<CalEvent, 'title' | 'start' | 'allDay'>, b: Pick<CalEvent, 'title' | 'start' | 'allDay'>): boolean {
  if (a.allDay || b.allDay) return false
  // Même titre le même jour : le même moment, même déplacé de plusieurs heures
  if (plain(a.title).trim() === plain(b.title).trim() && new Date(a.start).toDateString() === new Date(b.start).toDateString()) return true
  if (Math.abs(Date.parse(a.start) - Date.parse(b.start)) > 60 * 60_000) return false
  const w = words(a.title)
  return [...words(b.title)].some((x) => w.has(x))
}

/**
 * V0.73 : le même trajet ou la même réservation, le même jour, mais à une autre heure (un billet et le carnet) : 10 min à
 * 8 h d'écart. Un aller n'est pas son retour, et un seul mot en commun ne suffit qu'entre deux transports.
 */
export function disagrees(mine: CalEvent, guide: CalEvent): boolean {
  if (mine.allDay || guide.program !== 'fixed' || new Date(mine.start).toDateString() !== new Date(guide.start).toDateString()) return false
  const g = Math.abs(Date.parse(mine.start) - Date.parse(guide.start)) / 60_000
  if (g < 10 || g > 8 * 60) return false
  if (plain(mine.title).trim() === plain(guide.title).trim()) return true
  const a = [...words(mine.title)]
  const b = [...words(guide.title)]
  const shared = a.filter((x) => b.includes(x) && !TRANSPORT.test(x))
  if (shared.join() !== b.filter((x) => shared.includes(x)).join()) return false
  return shared.length >= 2 || (shared.length === 1 && isTransport(mine.title) && isTransport(guide.title))
}

/** Agenda complet : les événements connus, plus le programme du voyage qui n'y est pas déjà. */
export function withProgram(events: CalEvent[], trips: ProgramTrip[]): CalEvent[] {
  const prog = programEvents(trips)
  if (!prog.length) return events
  // V0.73 : le billet passe devant l'heure du carnet, sauf s'il correspond déjà à un autre moment
  const loose = events.filter((e) => !e.allDay && !prog.some((p) => sameMoment(e, p)))
  return [...events, ...prog.filter((p) => !events.some((e) => sameMoment(e, p)) && !loose.some((e) => disagrees(e, p)))]
}
