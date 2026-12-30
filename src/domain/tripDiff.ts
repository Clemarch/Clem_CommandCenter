/**
 * Le Calendrier face au carnet de voyage (V0.68), sans IA : ce qui manque, ce qui a changé d'heure, et ce qui vient d'une
 * ancienne version du carnet et n'a plus lieu d'être. Une ancienne trace se reconnaît à son titre et à son heure dans les
 * PDF d'avant ; un événement que tu as déplacé ou créé toi-même n'est jamais touché d'office.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../lib/text'
import { getMeta } from './actions'
import { getDrafts, knownEvents, type CalDraft } from './calendar'
import type { Command } from './jarvis/parse'
import { attachmentText } from './jarvis/noteText'
import { disagrees, programEvents, sameMoment } from './program'
import type { CalEvent } from './rules/dashboard'
import { parseTrip } from './trip'
import type { TripRecord } from './tripImport'
import { fromTicket } from './tripPlace'

export interface DiffStep { command: Command; line: string }
/** V0.73 : le Calendrier (souvent un billet) et le carnet ne donnent pas la même heure pour le même trajet. */
export interface Clash { mine: CalEvent; guide: CalEvent; ticket: boolean }
export interface TripDiff {
  /** Sûr : à ajouter, déplacer ou retirer. */
  sure: DiffStep[]
  /** Ressemble à une ancienne version, sans certitude : à demander. */
  doubt: DiffStep[]
  /** Autres événements du Calendrier pendant le voyage, absents du carnet. */
  others: CalEvent[]
  /** Des moments de ce voyage sont déjà dans le Calendrier : tu l'y suis. */
  followed: boolean
  /** V0.73 : même trajet, autre heure : ton billet gagne, après une question. */
  clash: Clash[]
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
const clock = (iso: string) => format(new Date(iso), "H'h'mm").replace(/h00$/, 'h')
const day = (iso: string) => format(new Date(iso), 'EEE d MMM', { locale: fr })
const gap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 60_000

const clashOf = (mine: CalEvent, guide: CalEvent, drafts: CalDraft[]): Clash => ({ mine, guide, ticket: fromTicket(drafts.find((d) => d.id === mine.id || d.iosId === mine.id)) })

/** Un événement qui vient d'arriver contredit-il le carnet ? */
export async function guideClash(e: CalEvent, trips: TripRecord[], drafts: CalDraft[]): Promise<Clash | null> {
  const program = programEvents(trips)
  // Le guide dit déjà cette heure : rien à demander
  if (program.some((m) => sameMoment(e, m) && gap(e.start, m.start) < 10)) return null
  const guide = program.filter((m) => disagrees(e, m)).sort((a, b) => gap(a.start, e.start) - gap(b.start, e.start))[0]
  return guide ? clashOf(e, guide, drafts) : null
}

/** La question posée, et ce que fait chaque réponse. Sans réponse, le Calendrier garde ton billet. */
export function clashAsk(list: Clash[]): { text: string; question: string; options: string[]; pending: Array<{ summary: string; commands: Command[] }> } {
  const name = list.every((c) => c.ticket) ? (list.length > 1 ? 'mes billets' : 'le billet') : 'mon Calendrier'
  const said = list.map((c) => `${c.guide.title}, ${day(c.guide.start)} : ${c.ticket ? 'ton billet' : 'ton Calendrier'} dit ${clock(c.mine.start)}, le guide ${clock(c.guide.start)}.`)
  return {
    text: `${said.join('\n')}\nJe garde ${name === 'le billet' ? 'l’heure du billet' : name === 'mes billets' ? 'les heures de tes billets' : 'ce que dit ton Calendrier'}, sauf si tu préfères le guide.`,
    question: 'Quelle heure est la bonne ?', options: [`Garder ${name}`, 'Suivre le guide'],
    pending: [
      { summary: `Garder ${name}`, commands: list.map((c) => ({ kind: 'eventEdit', eventId: c.guide.id, start: c.mine.start, end: c.mine.end })) },
      { summary: 'Suivre le guide', commands: list.map((c) => ({ kind: 'eventEdit', eventId: c.mine.id, start: c.guide.start, end: c.guide.end })) },
    ],
  }
}

/** Effacés à la main dans l'app Calendrier : la dernière copie devrait les montrer et ne les a plus. Jamais remis d'office. */
async function wiped(): Promise<CalDraft[]> {
  const cal = await getMeta<{ at?: string; events?: CalEvent[] }>('calendar')
  const at = Date.parse(cal?.at ?? '') || 0
  if (!at || !cal?.events?.length) return []
  const there = new Set(cal.events.map((e) => e.id))
  return (await getDrafts()).filter((d) => d.status === 'added' && !d.taskId && !d.external && d.iosId && !there.has(d.iosId) && Date.parse(d.updatedAt) < at && Date.parse(d.start) < at + 34 * 864e5 && Date.parse(d.end) > at)
}

/** Posés dans le Calendrier, mais absents de sa dernière copie : trop loin (elle couvre 35 jours), ou posés depuis. */
export async function unseen(): Promise<CalEvent[]> {
  const [cal, drafts] = await Promise.all([getMeta<{ at?: string; events?: CalEvent[] }>('calendar'), getDrafts()])
  const at = Date.parse(cal?.at ?? '') || 0
  const there = new Set((cal?.events ?? []).map((e) => e.id))
  return drafts.filter((d) => d.status === 'added' && !d.taskId && !d.external && !(d.iosId && there.has(d.iosId)) && (Date.parse(d.updatedAt) > at || Date.parse(d.start) > at + 34 * 864e5))
    .map((d) => ({ id: d.id, title: d.title, start: d.start, end: d.end, ...(d.allDay ? { allDay: true } : {}) }))
}

/** Les moments que les versions d'avant annonçaient, lus dans leurs PDF. */
export async function pastMoments(trip: TripRecord): Promise<CalEvent[]> {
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
  // V0.73 : un billet à plus d'une heure de ce que dit le carnet : le même trajet, à une autre heure
  for (const m of fixed) {
    if (twin.has(m.id)) continue
    const k = known.filter((x) => !used.has(x.id) && !traced(x) && disagrees(x, m)).sort((a, b) => gap(a.start, m.start) - gap(b.start, m.start))[0]
    if (k) { twin.set(m.id, k); used.add(k.id) }
  }
  const sure: DiffStep[] = []
  const doubt: DiffStep[] = []
  const others: CalEvent[] = []
  const clash: Clash[] = []
  const drafts = await getDrafts()
  const erased = await wiped()
  for (const m of fixed) {
    const k = twin.get(m.id)
    if (!k) {
      if (erased.some((d) => plain(d.title) === plain(m.title) && gap(d.start, m.start) <= 10)) continue
      sure.push({ command: { kind: 'event', title: m.title, start: m.start, end: m.end, noAutoTasks: true }, line: `Ajouter : ${m.title}, ${day(m.start)}, ${clock(m.start)} à ${clock(m.end)}` })
      continue
    }
    if (!traced(k) && disagrees(k, m)) clash.push(clashOf(k, m, drafts))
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
  return { sure, doubt, others: [...others, ...all.filter((k) => k.allDay)], followed: used.size > 0 || known.some(traced), clash }
}
