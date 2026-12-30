/**
 * Les billets et réservations au service de la journée (V0.65), sans IA :
 * - `ticketsNow` : le billet à montrer, de deux heures avant le départ jusqu'à la fin ;
 * - `findShifts` : le billet dit 9h45, le programme du voyage 8h : l'heure est corrigée et la suite de la journée décalée,
 *   après ton accord. Une autre réservation ne bouge jamais ; ce qui ne tient plus est dit.
 */
import { addDays, format } from 'date-fns'
import { stripAccents } from '../lib/text'
import { currentDb, getMeta, setMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { knownEvents } from './calendar'
import type { DocDate } from './docRead'
import type { DocEntry } from './docs'
import { isTransport, sameMoment, tripOn, tripProgram, type DayMoment, type ProgramTrip } from './program'
import { getTrips } from './tripImport'

const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5)
const at = (day: string, m: number) => { const [y, mo, d] = day.split('-').map(Number); return new Date(y, mo - 1, d, Math.floor(m / 60), m % 60) }
export const clockOf = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`
const plain = (s: string) => stripAccents(s.toLowerCase())

const isPass = (d: DocEntry) => !d.trip && !d.card.done && (d.type === 'ticket' || d.type === 'booking' || Boolean(d.card.about))

/** L'heure où le billet a été acheté ou émis n'est pas celle du départ. */
const ADMIN = /\b(?:emis|emission|reserve le|achete|achat|paye|paiement|commande|issued|booked|booking date|paid|payment|purchased?|ordered|created|printed)\b/
const useful = (x: DocDate) => Boolean(x.time) && !x.deadline && !ADMIN.test(plain(x.text))

// ─── Le billet au bon moment ─────────────────────────────────────────────────

export const TICKET_LEAD = 120
export interface TicketNow { doc: DocEntry; start: Date; end?: Date; text: string; /** Minutes avant le départ ; négatif : en cours. */ in: number }

/** Les billets à avoir sous la main : dans les deux heures, ou en cours (30 min après le début si la fin est inconnue). */
export function ticketsNow(docs: DocEntry[], now: Date): TicketNow[] {
  return docs.filter(isPass).flatMap((doc) => {
    const near = doc.dates.filter(useful).map((x) => {
      const start = at(x.day, mins(x.time!))
      let end = x.end ? at(x.day, mins(x.end)) : undefined
      // Un trajet de nuit arrive le lendemain
      if (end && end <= start) end = addDays(end, 1)
      return { doc, start, ...(end ? { end } : {}), text: x.text, in: Math.round((start.getTime() - now.getTime()) / 60_000) }
    }).filter((t) => t.in <= TICKET_LEAD && now <= (t.end ?? new Date(t.start.getTime() + 30 * 60_000)))
    return near.slice(0, 1)
  }).sort((a, b) => a.start.getTime() - b.start.getTime())
}

const HIDDEN = 'ticketHidden'
export const ticketKey = (t: Pick<TicketNow, 'doc' | 'start'>) => `${t.doc.id}:${t.start.toISOString()}`
/** « Masquer » : ce billet, pour ce départ seulement. */
export async function hideTicket(t: Pick<TicketNow, 'doc' | 'start'>): Promise<Undo> {
  const log = new UndoLog()
  await log.track(currentDb().meta as never, HIDDEN)
  await setMeta(HIDDEN, [...((await getMeta<string[]>(HIDDEN)) ?? []), ticketKey(t)].slice(-40))
  return () => log.undo()
}
export const hiddenTickets = async () => new Set((await getMeta<string[]>(HIDDEN)) ?? [])

// ─── Le billet corrige le programme ──────────────────────────────────────────

export interface ShiftRow { id: string; title: string; from: number; to: number; end: number }
export interface Shift {
  key: string
  day: string
  tripKey: string
  ride: { id: string; title: string; from: number; to: number; end: number }
  /** Le document qui donne la bonne heure ; absent : tu as corrigé l'heure toi-même. */
  doc?: { id: string; title: string }
  rows: ShiftRow[]
  /** Ce qui ne tient plus et que le Cockpit ne déplace pas : à toi de voir. */
  stuck: string[]
}

/** Au plus 1h30 gardée entre deux moments : au-delà, le temps libre absorbe le retard. */
const MAX_GAP = 90
const DAY_END = 23 * 60
const SEEN = 'shiftSeen'

const VAGUE = new Set(['hotel', 'gare', 'station', 'terminal', 'billet', 'ticket', 'reservation', 'booking', 'depart', 'arrivee', 'pour', 'vers', 'depuis', 'avec', 'chez', 'dans', 'puis', 'jusqu', 'confirmation', 'location'])
const MODES = /^(?:bus|car|train|tgv|vol|flight|avion|ferry|bateau|boat|speedboat|minivan|minibus|van|navette|hydravion)$/
const MODE_OF: Record<string, string> = { car: 'bus', minibus: 'van', minivan: 'van', flight: 'vol', avion: 'vol', tgv: 'train', boat: 'bateau', ferry: 'bateau', speedboat: 'bateau' }
const parts = (s: string) => {
  const w = plain(s).split(/[^a-z0-9]+/).filter(Boolean)
  return { places: new Set(w.filter((x) => x.length >= 3 && !VAGUE.has(x) && !MODES.test(x) && !/^\d+$/.test(x))), modes: new Set(w.filter((x) => MODES.test(x)).map((x) => MODE_OF[x] ?? x)) }
}

/** L'heure de départ que donne un document pour un jour ; rien si plusieurs heures se contredisent. */
function timeOf(doc: DocEntry, day: string): DocDate | undefined {
  const own = doc.card.about?.day === day && !doc.card.mine?.dates ? doc.card.about : undefined
  if (own?.time) return own
  const list = doc.dates.filter((x) => x.day === day && useful(x) && !/\bcheck[- ]?(?:in|out)\b|\benregistrement\b|\bembarquement\b|\bboarding\b/i.test(x.text))
  if (list.length < 2) return list[0]
  return list.find((x) => x.end) ?? list.find((x) => /→|->|\bdepart/.test(plain(x.text)))
}

/** Le moment du programme dont parle ce document. */
function momentFor(items: DayMoment[], doc: DocEntry, x: DocDate): DayMoment | undefined {
  const said = parts(`${doc.title} ${x.text}`)
  const ranked = items.filter((m) => m.kind !== 'free').map((m) => {
    const own = parts(m.title)
    const places = [...own.places].filter((w) => said.places.has(w)).length
    const ride = isTransport(m.title)
    // Un bus n'est pas un vol, même vers la même ville
    const clash = own.modes.size > 0 && said.modes.size > 0 && ![...own.modes].some((w) => said.modes.has(w))
    const same = [...own.modes].some((w) => said.modes.has(w))
    // Un trajet se reconnaît à un lieu ; le reste (visite, repas) demande deux mots communs, ou tout son titre
    const ok = !clash && (ride ? places >= 1 || (same && items.filter((y) => isTransport(y.title)).length === 1) : !said.modes.size && (places >= 2 || (places === 1 && own.places.size === 1)))
    return { m, ok, score: places + (same ? 1 : 0), far: Math.abs(m.start - mins(x.time!)) }
  }).filter((r) => r.ok && r.far <= 8 * 60).sort((a, b) => b.score - a.score || a.far - b.far)
  return ranked[0]?.m
}

/** La suite de la journée quand `ride` a lieu de `start` à `end` : les écarts du carnet sont gardés, les réservations ne bougent pas. */
export function cascade(items: DayMoment[], raw: DayMoment[], ride: DayMoment, start: number, end: number): { rows: ShiftRow[]; stuck: string[] } {
  const rawOf = new Map(raw.map((m) => [m.id, m]))
  const first = rawOf.get(ride.id) ?? ride
  const rows: ShiftRow[] = []
  const stuck: string[] = []
  const others = items.filter((m) => m.id !== ride.id && m.kind !== 'free')
  // Plus tôt que prévu : ce qui était avant peut déborder sur le départ
  for (const m of others) if (m.start < Math.min(ride.start, first.start) && m.start < end && m.end > start) stuck.push(`« ${m.title} » finit à ${clockOf(m.end)}, après le départ`)
  let prevEnd = end
  let prevRaw = first.end
  for (const m of others.filter((x) => x.start >= Math.min(ride.start, first.start)).sort((a, b) => a.start - b.start)) {
    const r = rawOf.get(m.id)
    const earliest = prevEnd + Math.min(MAX_GAP, r ? r.start - prevRaw : 0)
    let done = m.end
    if (m.start < earliest) {
      const s = Math.ceil(earliest / 5) * 5
      const e = s + (m.end - m.start)
      const next = others.find((x) => x.kind === 'fixed' && x.start > m.start && x.start < e)
      if (m.kind === 'fixed') {
        if (m.start < prevEnd) stuck.push(`« ${m.title} » est réservé à ${clockOf(m.start)}, avant ton arrivée à ${clockOf(prevEnd)}`)
      } else if (next || e > DAY_END) {
        stuck.push(next ? `« ${m.title} » ne tient plus avant « ${next.title} » (${clockOf(next.start)})` : `« ${m.title} » ne tient plus dans la journée`)
        done = prevEnd
      } else {
        rows.push({ id: m.id, title: m.title, from: m.start, to: s, end: e })
        done = e
      }
    }
    prevEnd = Math.max(prevEnd, done)
    prevRaw = Math.max(prevRaw, r?.end ?? prevRaw)
  }
  return { rows, stuck }
}

/** Les journées de voyage que tes billets, ou une heure que tu as corrigée, obligent à revoir. La plus proche d'abord. */
export async function findShifts(docs: DocEntry[], now: Date = new Date()): Promise<Shift[]> {
  const trips = Object.values(await getTrips())
  if (!trips.length) return []
  const seen = new Set((await getMeta<string[]>(SEEN)) ?? [])
  const out: Shift[] = []
  const check = (trip: ProgramTrip, day: string, items: DayMoment[], ride: DayMoment, start: number, end: number | undefined, doc?: DocEntry) => {
    const raw = tripProgram({ ...trip, edits: [] }, day)
    const was = raw.find((m) => m.id === ride.id) ?? ride
    const e = Math.min(end && end > start ? end : start + (was.end - was.start), 24 * 60 - 1)
    if (at(day, e) <= now) return
    const { rows, stuck } = cascade(items, raw, ride, start, e)
    // Quelques minutes d'écart ne valent pas une question
    const moved = Math.abs(ride.start - start) >= 10
    if (!moved && !stuck.length && !rows.some((x) => x.to - x.from >= 15)) return
    const key = `${ride.id}:${start}-${e}`
    if (seen.has(key) || out.some((x) => x.ride.id === ride.id)) return
    out.push({ key, day, tripKey: trip.key, ride: { id: ride.id, title: ride.title, from: moved ? ride.start : was.start, to: start, end: e }, ...(doc ? { doc: { id: doc.id, title: doc.title } } : {}), rows, stuck })
  }
  const today = ymd(now)
  for (const doc of docs.filter(isPass)) {
    for (const day of new Set(doc.dates.filter((x) => x.time && x.day >= today).map((x) => x.day))) {
      const trip = tripOn(trips, day)
      const x = timeOf(doc, day)
      if (!trip || !x?.time) continue
      const items = tripProgram(trip, day)
      const ride = momentFor(items, doc, x)
      if (ride) check(trip, day, items, ride, mins(x.time), x.end ? mins(x.end) : undefined, doc)
    }
  }
  // Une heure de trajet corrigée à la main (« le bus est à 9h45 ») : la suite est proposée aussi
  for (const day of new Set(trips.flatMap((t) => (t.edits ?? []).filter((e) => e.date >= today && !e.remove && !e.to && e.start !== undefined).map((e) => e.date)))) {
    const trip = tripOn(trips, day)
    if (!trip) continue
    const items = tripProgram(trip, day)
    for (const m of items.filter((y) => y.edited && isTransport(y.title))) check(trip, day, items, m, m.start, m.end)
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.ride.to - b.ride.to)
}

/** Ne plus proposer ce décalage. */
export async function dismissShift(key: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(currentDb().meta as never, SEEN)
  await setMeta(SEEN, [...((await getMeta<string[]>(SEEN)) ?? []).filter((k) => k !== key), key].slice(-60))
  return () => log.undo()
}

/** Applique le décalage : le trajet à la bonne heure, puis la suite. L'événement du Calendrier suit s'il existe. */
export async function applyShift(s: Shift): Promise<{ ok: boolean; message: string; undo: Undo }> {
  const { editProgram } = await import('./programEdit')
  const undos: Undo[] = []
  const undo = async () => { for (const u of [...undos].reverse()) await u() }
  const iso = (m: number) => at(s.day, m).toISOString()
  const cur = tripProgram((await getTrips())[s.tripKey] ?? { key: s.tripKey }, s.day).find((m) => m.id === s.ride.id)
  if (!cur) return { ok: false, message: 'Je ne retrouve plus ce trajet dans ton programme', undo }
  if (cur.start !== s.ride.to || cur.end !== s.ride.end) {
    // Le billet a déjà créé l'événement à la bonne heure : le Calendrier n'a pas à bouger
    const there = (await knownEvents()).some((e) => !e.allDay && Math.abs(Date.parse(e.start) - at(s.day, s.ride.to).getTime()) < 10 * 60_000 && sameMoment(e, { title: s.ride.title, start: iso(s.ride.to) }))
    const r = await editProgram(s.ride.id, { start: iso(s.ride.to), end: iso(s.ride.end) }, { calendar: !there })
    if (!r.ok) return { ok: false, message: r.message, undo }
    undos.push(r.undo)
  }
  for (const x of s.rows) {
    const r = await editProgram(x.id, { start: iso(x.to), end: iso(x.end) })
    if (!r.ok) { await undo(); return { ok: false, message: r.message, undo: async () => {} } }
    undos.push(r.undo)
  }
  undos.push(await dismissShift(s.key))
  const n = s.rows.length
  return { ok: true, message: `Journée à jour : ${s.ride.title} à ${clockOf(s.ride.to)}${n ? `, ${n} moment${n > 1 ? 's' : ''} décalé${n > 1 ? 's' : ''}` : ''}${s.stuck.length ? `, ${s.stuck.length} à revoir toi-même` : ''}`, undo }
}
