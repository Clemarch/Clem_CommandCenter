/**
 * Un itinéraire arrive (V0.51) : par le trombone de Jarvis, une note ou une phrase (« génère les événements de la v12 »).
 * Il est rangé comme un voyage, son programme se pose dans le Cockpit, et seuls les trajets et réservations
 * sont proposés pour le Calendrier de l'iPhone, à cocher.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../../lib/text'
import { currentDb, setMeta } from '../actions'
import { knownEvents } from '../calendar'
import { programEvents, sameMoment, tripOn } from '../program'
import { parseTrip } from '../trip'
import { getTrips, importTrip, withPdf, type TripRecord } from '../tripImport'
import { importTripPdf } from '../tripPdf'
import { attachmentText } from './noteText'
import type { Command } from './parse'
import { journaled, OPT_NO, OPT_YES, type JarvisResult } from './run'

const clock = (iso: string) => format(new Date(iso), "H'h'mm").replace(/h00$/, 'h')

/** Trajets et réservations à venir d'un voyage, sauf ceux déjà dans le Calendrier. */
export async function fixedMoments(trip: TripRecord, now: Date = new Date()): Promise<{ commands: Command[]; lines: string[] }> {
  const known = await knownEvents()
  const list = programEvents([trip]).filter((e) => e.program === 'fixed' && new Date(e.end) > now && !known.some((k) => sameMoment(k, e)))
  return {
    commands: list.map((e) => ({ kind: 'event', title: e.title, start: e.start, end: e.end, noAutoTasks: true })),
    lines: list.map((e) => `${format(new Date(e.start), 'EEE d MMM', { locale: fr })}, ${clock(e.start)} à ${clock(e.end)} : ${e.title}`),
  }
}

const nameOf = (t: TripRecord) => `« ${t.title} »${t.version ? ` v${t.version}` : ''}`

/** Le message de Jarvis : ce qui est fait, puis les moments fixes à cocher. */
async function proposal(lead: string, trip: TripRecord, now: Date): Promise<JarvisResult> {
  const { commands, lines } = await fixedMoments(trip, now)
  const screen = { kind: 'project' as const, id: trip.projectId }
  if (!commands.length) return { ok: true, message: `${lead}\nPas de nouveau trajet ni de réservation à mettre dans ton Calendrier.`, screen }
  const many = commands.length > 1
  return {
    ok: true, screen,
    message: `${lead}\nPour ton Calendrier, je propose ${many ? `ces ${commands.length} moments fixes` : 'ce moment fixe'} (le reste s’affiche seulement dans le Cockpit) :\n${lines.map((l) => `• ${l}`).join('\n')}`,
    clarify: { question: many ? 'Je les ajoute ?' : 'Je l’ajoute ?', options: [OPT_YES, OPT_NO], ...(many ? { review: lines } : {}) },
    pending: [{ summary: lines.join(' ; '), commands }],
  }
}

/** Bouton « Agenda et tâches » d'un itinéraire (V0.52). */
export const tripProposal = (trip: TripRecord, now: Date = new Date()): Promise<JarvisResult> => proposal(`Je pars de ${nameOf(trip)}.`, trip, now)

const PLACED = 'Le programme de chaque jour est dans ton agenda du Cockpit, et les créneaux libres en tiennent compte.'

/** Un PDF joint qui est un itinéraire : rangé, gardé, puis les moments fixes proposés. */
export async function receiveTrip(file: Blob, name: string, text: string, said: string, now: Date = new Date()): Promise<JarvisResult> {
  return journaled(said, { source: 'app', now }, async () => {
    const r = await importTripPdf(file, async () => text, now)
    const trip = r.tripKey ? (await getTrips())[r.tripKey] : undefined
    if (!r.ok || !trip) return { ok: false, message: r.message }
    const noteId = trip.notes['section:jour-par-jour'] ?? trip.notes.essentiel
    return { ...(await proposal(`${r.message}.\n${PLACED}`, trip, now)), undo: r.undo, attached: { kind: 'pdf', label: `PDF « ${name} »`, ...(noteId ? { noteId } : {}) } }
  })
}

interface StoredTrip { noteId: string; attachmentId: string; trip: NonNullable<ReturnType<typeof parseTrip>> }

/** L'itinéraire caché dans le PDF d'une note, pas encore rangé comme voyage (ou dans une version plus ancienne). */
export async function tripInNote(noteId: string): Promise<StoredTrip | null> {
  const note = await currentDb().notes.get(noteId)
  if (!note || note.deletedAt || !note.attachmentIds?.length) return null
  const trips = await getTrips()
  for (const attachmentId of note.attachmentIds) {
    const t = await attachmentText(attachmentId)
    const trip = t?.text ? parseTrip(t.text) : null
    if (!trip) continue
    const rec = trips[trip.key]
    if (rec && (!trip.version || !rec.version || trip.version <= rec.version)) continue
    return { noteId, attachmentId, trip }
  }
  return null
}

async function adopt(s: StoredTrip, now: Date): Promise<JarvisResult> {
  const r = await importTrip(s.trip, now)
  if (!r.ok) return { ok: false, message: r.message }
  const trips = await getTrips()
  const trip = withPdf(trips[s.trip.key], s.attachmentId)
  await setMeta('trips', { ...trips, [s.trip.key]: trip })
  return { ...(await proposal(`${r.message}.\n${PLACED}`, trip, now)), undo: r.undo }
}

/** Bouton « Ranger cet itinéraire » d'une note. */
export async function adoptTripNote(noteId: string, now: Date = new Date()): Promise<JarvisResult> {
  const s = await tripInNote(noteId)
  if (!s) return { ok: false, message: 'Pas d’itinéraire à ranger dans cette note' }
  return journaled(`Ranger l’itinéraire « ${s.trip.title} »`, { source: 'app', now }, () => adopt(s, now))
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const VERB = /\b(?:genere|cree|ajoute|mets|met|pose|propose|importe|inscris|envoie|synchronise)[a-z]*\b/
const WHERE = /\b(?:evenements?|calendrier|agenda)\b/
const ABOUT = /\b(?:itineraires?|carnet|voyage|programme|v(?:ersion)?\s?\d{1,3})\b/

/**
 * « Génère les événements de la v12 », « mets mon itinéraire dans le calendrier » : sans IA, depuis l'itinéraire rangé
 * ou un PDF déjà dans une note. null : la phrase parle d'autre chose, elle suit le chemin normal.
 */
export async function tripEventsFromPhrase(text: string, now: Date = new Date()): Promise<JarvisResult | null> {
  const t = plain(text)
  if (!VERB.test(t) || !WHERE.test(t) || !ABOUT.test(t)) return null
  // « v11… v12 je voulais dire » : la dernière version nommée est la bonne
  const asked = Number([...t.matchAll(/\bv(?:ersion)?\s?(\d{1,3})\b/g)].at(-1)?.[1]) || undefined
  const trips = Object.values(await getTrips()).filter((x) => x.days?.length)
  // Un voyage nommé (« itinéraire Japon ») passe devant celui du moment
  const named = <X extends { title: string }>(list: X[]) => list.filter((x) => plain(x.title).split(/[^a-z0-9]+/).some((w) => w.length >= 5 && t.split(/[^a-z0-9]+/).some((q) => q.length >= 5 && (w.startsWith(q) || q.startsWith(w)))))
  const today = format(now, 'yyyy-MM-dd')
  const best = (list: TripRecord[]) => tripOn(list, today) ?? [...list].sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0]
  const right = asked ? trips.filter((x) => x.version === asked) : trips

  // Un PDF d'itinéraire gardé dans une note, jamais rangé (ou plus récent) : c'est lui qu'on attend
  const stored: StoredTrip[] = []
  const notes = await currentDb().notes.filter((n) => !n.deletedAt && Boolean(n.attachmentIds?.length)).toArray()
  for (const n of notes) { const s = await tripInNote(n.id); if (s) stored.push(s) }
  const near = named(stored.map((s) => ({ ...s, title: s.trip.title })))
  const pool = asked ? stored.filter((s) => s.trip.version === asked) : near.length ? near : right.length ? [] : stored
  const pdf = [...pool].sort((a, b) => (b.trip.version ?? 0) - (a.trip.version ?? 0))[0]
  if (pdf) return adopt(pdf, now)

  const trip = best(named(right).length ? named(right) : right)
  if (trip) return proposal(`Je pars de ${nameOf(trip)}.`, trip, now)
  const other = trips.length ? best(named(trips).length ? named(trips) : trips) : undefined
  if (!other) return null
  return proposal(`Je n’ai pas de v${asked}. Je pars de ${nameOf(other)}, la dernière que tu m’as donnée.`, other, now)
}
