/**
 * Le Calendrier face au carnet de voyage (V0.68), sans IA : ce qui manque, ce qui a changé d'heure, et ce qui vient d'une
 * ancienne version du carnet et n'a plus lieu d'être. Une ancienne trace se reconnaît à son titre et à son heure dans les
 * PDF d'avant ; un événement que tu as déplacé ou créé toi-même n'est jamais touché d'office.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../lib/text'
import { getMeta } from './actions'
import { getDrafts, knownEvents } from './calendar'
import type { Command } from './jarvis/parse'
import { attachmentText } from './jarvis/noteText'
import { programEvents, sameMoment } from './program'
import type { CalEvent } from './rules/dashboard'
import { parseTrip } from './trip'
import type { TripRecord } from './tripImport'

export interface DiffStep { command: Command; line: string }
export interface TripDiff {
  /** Sûr : à ajouter, déplacer ou retirer. */
  sure: DiffStep[]
  /** Ressemble à une ancienne version, sans certitude : à demander. */
  doubt: DiffStep[]
  /** Autres événements du Calendrier pendant le voyage, absents du carnet. */
  others: CalEvent[]
  /** Des moments de ce voyage sont déjà dans le Calendrier : tu l'y suis. */
  followed: boolean
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
const clock = (iso: string) => format(new Date(iso), "H'h'mm").replace(/h00$/, 'h')
const day = (iso: string) => format(new Date(iso), 'EEE d MMM', { locale: fr })
const gap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 60_000

/** Posés dans le Calendrier, mais absents de sa dernière copie : trop loin (elle couvre 35 jours), ou posés depuis. */
async function unseen(): Promise<CalEvent[]> {
  const [cal, drafts] = await Promise.all([getMeta<{ at?: string; events?: CalEvent[] }>('calendar'), getDrafts()])
  const at = Date.parse(cal?.at ?? '') || 0
  const there = new Set((cal?.events ?? []).map((e) => e.id))
  return drafts.filter((d) => d.status === 'added' && !d.taskId && !d.external && !(d.iosId && there.has(d.iosId)) && (Date.parse(d.updatedAt) > at || Date.parse(d.start) > at + 34 * 864e5))
    .map((d) => ({ id: d.id, title: d.title, start: d.start, end: d.end, ...(d.allDay ? { allDay: true } : {}) }))
}

/** Les moments que les versions d'avant annonçaient, lus dans leurs PDF. */
async function pastMoments(trip: TripRecord): Promise<CalEvent[]> {
  const out: CalEvent[] = (trip.before ?? []).flatMap((b) => programEvents([{ key: trip.key, start: b.start, end: b.end, days: b.days }]))
  for (const o of trip.old ?? []) {
    const text = (await attachmentText(o.pdfId).catch(() => null))?.text
    const t = text ? parseTrip(text) : null
    if (t) out.push(...programEvents([{ key: t.key, start: t.start, end: t.end, days: t.days }]))
  }
  return out
}

export async function tripDiff(trip: TripRecord, now: Date = new Date()): Promise<TripDiff> {
  const past = await pastMoments(trip)
  const program = programEvents([trip])
  const from = trip.start ? new Date(`${trip.start}T00:00`) : now
  const to = trip.end ? new Date(`${trip.end}T23:59:59`) : new Date(8.64e15)
  /** Posé d'après une ancienne version : même titre, même heure. */
  const traced = (k: CalEvent) => past.some((o) => plain(o.title) === plain(k.title) && gap(o.start, k.start) <= 10)
  // V0.71 : une version qui raccourcit ou décale le voyage laisse des traces hors de ses nouvelles dates
  const all = [...await knownEvents(), ...await unseen()].filter((k) => new Date(k.end) > now && ((new Date(k.end) > from && new Date(k.start) <= to) || (!k.allDay && traced(k))))
  const known = all.filter((k) => !k.allDay)
  const used = new Set<string>()
  const twin = new Map<string, CalEvent>()
  const fixed = program.filter((m) => m.program === 'fixed' && new Date(m.end) > now)
  // D'abord les titres identiques, ensuite les ressemblances : un minivan ne prend pas la place d'un autre
  for (const exact of [true, false]) {
    for (const m of fixed) {
      if (twin.has(m.id)) continue
      const k = known.filter((x) => !used.has(x.id) && sameMoment(m, x) && (!exact || plain(x.title) === plain(m.title))).sort((a, b) => gap(a.start, m.start) - gap(b.start, m.start))[0]
      if (k) { twin.set(m.id, k); used.add(k.id) }
    }
  }
  const sure: DiffStep[] = []
  const doubt: DiffStep[] = []
  const others: CalEvent[] = []
  for (const m of fixed) {
    const k = twin.get(m.id)
    if (!k) {
      sure.push({ command: { kind: 'event', title: m.title, start: m.start, end: m.end, noAutoTasks: true }, line: `Ajouter : ${m.title}, ${day(m.start)}, ${clock(m.start)} à ${clock(m.end)}` })
      continue
    }
    const renamed = plain(k.title) !== plain(m.title)
    if (!traced(k) || (!renamed && gap(k.start, m.start) < 5 && gap(k.end, m.end) < 15)) continue
    sure.push({
      command: { kind: 'eventEdit', eventId: k.id, ...(renamed ? { title: m.title } : {}), start: m.start, end: m.end },
      line: `Corriger : ${m.title}, ${day(m.start)}, ${clock(m.start)} à ${clock(m.end)} (était ${renamed ? `« ${k.title} », ` : ''}${clock(k.start)})`,
    })
  }
  for (const k of known) {
    if (used.has(k.id)) continue
    const line = `Retirer : ${k.title}, ${day(k.start)}, ${clock(k.start)}`
    const step: DiffStep = { command: { kind: 'eventDelete', eventId: k.id }, line }
    const now2 = program.filter((m) => sameMoment(m, k))
    if (traced(k) && !now2.some((m) => m.program !== 'fixed')) sure.push(step)
    else if (now2.length) continue
    else if (past.some((o) => sameMoment(o, k))) doubt.push(step)
    else others.push(k)
  }
  return { sure, doubt, others: [...others, ...all.filter((k) => k.allDay)], followed: used.size > 0 || known.some(traced) }
}
