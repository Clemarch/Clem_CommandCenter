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
export interface ProgramItem { /** Minutes depuis minuit. */ start: number; end: number; title: string; kind: ProgramKind }
export interface ProgramDay { date: string; title: string; body?: string }
/** Ce que ce module lit d'un voyage rangé (TripRecord). */
export interface ProgramTrip { key: string; projectId?: string; start?: string; end?: string; importedAt?: string; days?: ProgramDay[] }

const T = '(\\d{1,2})\\s?h\\s?([0-5]\\d)?(?!\\w)'
const min = (h: string, m?: string) => +h * 60 + (m ? +m : 0)
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

const TRANSPORT = /^(?:le |la |l'|un |une )?(?:bus|car|train|tgv|vol|avion|ferry|bateau|slow boat|speed ?boat|minivan|minibus|navette)\b/
const RIDE = /^(?:grab|taxi|songthaew|tuk|transition|a pied|marche|transfert|metro|scooter)\b/
const MEAL = /\b(?:petit-dejeuner|dejeuner|diner|brunch|reveillon)\b/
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
  t = t.replace(/\s*\([^)]*\)?/g, '').split(/\s*;\s|\s:\s|\.\s/)[0]
  t = t.replace(/,?\s*(?:environ|vers)\s+\d.*$/i, '').replace(/[\s.,:;]+$/, '')
  return cap(t.length > 80 ? `${t.slice(0, 77).replace(/\s+\S*$/, '')}…` : t)
}

interface Raw { start?: number; end?: number; dur?: number; title: string; kind: ProgramKind; numbered: boolean }

const kindOf = (title: string, text: string): ProgramKind => {
  const p = plain(title)
  if (FREE.test(p)) return 'free'
  if (RIDE.test(p)) return 'soft'
  return TRANSPORT.test(p) || /^depart (?:de|du|d'|en|pour|vers)\b/.test(p) || BOOKED.test(plain(text)) ? 'fixed' : 'soft'
}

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
    const arr = lead[5].match(new RegExp(`\\barriv[ée]e?\\b[^.;:]{0,40}?\\bvers\\s+${T}`, 'i'))
    const end = lead[3] ? min(lead[3], lead[4]) : arr ? min(arr[1], arr[2]) : undefined
    const title = titleOf(first.replace(/^.*?·\s*/, ''))
    return { start, ...(end && end > start ? { end } : {}), dur: durationOf(lead[5].split(/\.\s/)[0]), title, kind: kindOf(title, lead[5].split(/\.\s/)[0]), numbered: false }
  }
  const numbered = /^\d{1,2}\.\s/.test(flat)
  const title = titleOf(first)
  if (!title) return null
  const kind = kindOf(title, flat.split(/\.\s(?!\d)/).slice(0, numbered ? 2 : 1).join('. '))
  const paren = [...flat.slice(0, 260).matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).find((x) => new RegExp(T).test(x))
  if (paren && (numbered || /^(?:le |la |l['’])/i.test(flat) || MEAL.test(plain(title)) || PERIOD.some(([re]) => re.test(plain(flat))))) {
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
    return { start: r.start!, end: Math.min(Math.max(end, r.start! + 10), 24 * 60 - 1), title: r.title, kind: r.kind }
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

export const PROGRAM_PREFIX = 'trip:'
export const isProgram = (id: string) => id.startsWith(PROGRAM_PREFIX)
/** Le projet du voyage auquel appartient un moment du programme. */
export async function projectOfProgram(id: string): Promise<string | undefined> {
  const { getMeta } = await import('./actions')
  const key = id.slice(PROGRAM_PREFIX.length).replace(/:\d{4}-\d{2}-\d{2}:\d+$/, '')
  return (await getMeta<Record<string, ProgramTrip>>('trips'))?.[key]?.projectId
}

const atMin = (date: string, m: number) => { const [y, mo, d] = date.split('-').map(Number); return new Date(y, mo - 1, d, Math.floor(m / 60), m % 60).toISOString() }

/** Les moments fixes et souples de tous les jours détaillés, au format de l'agenda (les moments libres ne bloquent rien). */
export function programEvents(trips: ProgramTrip[]): CalEvent[] {
  const dates = [...new Set(trips.flatMap((t) => (t.days ?? []).map((d) => d.date)))].sort()
  return dates.flatMap((date) => {
    const trip = tripOn(trips, date)
    const day = trip?.days?.find((d) => d.date === date)
    if (!trip || !day) return []
    return dayProgram(day).flatMap((p, i) => (p.kind === 'free' ? [] : [{ id: `${PROGRAM_PREFIX}${trip.key}:${date}:${i}`, title: p.title, start: atMin(date, p.start), end: atMin(date, p.end), program: p.kind }]))
  })
}

const words = (s: string) => new Set(plain(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4))
/** Le même moment est déjà dans le Calendrier : un mot en commun et une heure de début proche. */
export function sameMoment(a: Pick<CalEvent, 'title' | 'start' | 'allDay'>, b: Pick<CalEvent, 'title' | 'start' | 'allDay'>): boolean {
  if (a.allDay || b.allDay || Math.abs(Date.parse(a.start) - Date.parse(b.start)) > 60 * 60_000) return false
  const w = words(a.title)
  return [...words(b.title)].some((x) => w.has(x))
}

/** Agenda complet : les événements connus, plus le programme du voyage qui n'y est pas déjà. */
export function withProgram(events: CalEvent[], trips: ProgramTrip[]): CalEvent[] {
  const prog = programEvents(trips)
  return prog.length ? [...events, ...prog.filter((p) => !events.some((e) => sameMoment(e, p)))] : events
}
