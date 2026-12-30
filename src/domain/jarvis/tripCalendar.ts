/**
 * Un itinéraire arrive (V0.51) : par le trombone de Jarvis, une note ou une phrase (« génère les événements de la v12 »).
 * Il est rangé comme un voyage, son programme se pose dans le Cockpit, et seuls les trajets et réservations
 * sont proposés pour le Calendrier de l'iPhone, à cocher. V0.68 : une nouvelle version met le Calendrier à jour toute seule.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../../lib/text'
import { countriesIn } from '../countries'
import { currentDb, setMeta } from '../actions'
import { getCalendars, getCalSettings } from '../calendar'
import { tripOn } from '../program'
import { clashAsk, tripDiff, type DiffStep } from '../tripDiff'
import { voyageCalendar } from '../tripMirror'
import { parseTrip } from '../trip'
import { destinationOf, getTrips, importTrip, versionsOf, withPdf, type TripRecord } from '../tripImport'
import { importTripPdf } from '../tripPdf'
import { attachmentText } from './noteText'
import { executePlan, getAutonomy, journaled, OPT_NO, OPT_YES, validated, type JarvisResult } from './run'

const nameOf = (t: TripRecord) => `« ${t.title} »${t.version ? ` v${t.version}` : ''}`

/**
 * Le message de Jarvis : ce qui est fait, puis ce qui change dans le Calendrier.
 * V0.68 : `act` (nouvelle version d'un voyage déjà suivi dans le Calendrier, ou ordre clair) : Jarvis le fait lui-même
 * (Annuler reste possible) et ne demande que ce dont il n'est pas sûr. Sinon, ou si tu as choisi de tout valider : à cocher.
 */
async function changes(lead: string, trip: TripRecord, now: Date, act: 'order' | 'update' | false = false, only?: string): Promise<JarvisResult> {
  const diff = await tripDiff(trip, now)
  const onDay = only ? await daysOf(only) : () => true
  const { followed } = diff
  const sure = diff.sure.filter(onDay)
  const doubt = diff.doubt.filter(onDay)
  const screen = { kind: 'project' as const, id: trip.projectId }
  if (!sure.length && !doubt.length) return { ok: true, message: `${lead}\nPas de nouveau trajet ni de réservation à mettre dans ton Calendrier${only ? ` pour le ${dayName(only)}` : ''} : il est à jour.`, screen }
  const free = (await getAutonomy()) !== 'suggest' && (act === 'order' || (act === 'update' && followed && !(await getCalSettings()).ask))
  const rest = voyageCalendar(await getCalendars()) ? 'les visites et les repas vont dans ton calendrier « Voyage »' : 'le reste du programme s’affiche seulement dans le Cockpit'
  if (!free) return ask(lead, sure, doubt, screen, rest)
  const r = sure.length ? await executePlan({ commands: validated(sure.map((x) => x.command)) }) : null
  // Une action refusée (script trop ancien, événement disparu) est dite, jamais comptée comme faite
  const failed = r && (r.parts?.length ?? (r.ok ? 1 : 0)) < sure.length ? (await tripDiff(trip, now)).sure.filter(onDay) : []
  const done = sure.filter((x) => !failed.some((f) => f.line === x.line))
  const said = [
    lead,
    done.length ? `J’ai mis ton Calendrier à jour :\n${done.map((x) => `• ${x.line}`).join('\n')}` : '',
    failed.length ? `Je n’ai pas réussi :\n${failed.map((x) => `• ${x.line}`).join('\n')}${r && !r.ok ? `\n${r.message}` : ''}` : '',
  ].filter(Boolean).join('\n')
  const base = { ...(r?.ok && r.undo ? { undo: r.undo } : {}), kinds: done.map((x) => x.command.kind) }
  return doubt.length ? { ...ask(said, [], doubt, screen, rest), ...base } : { ok: !failed.length || done.length > 0, message: said, screen, ...base }
}

/** V0.73 : le même, avec la question du billet et du guide quand ils ne disent pas la même heure. */
async function proposal(lead: string, trip: TripRecord, now: Date, act: 'order' | 'update' | false = false, only?: string): Promise<JarvisResult> {
  const r = await changes(lead, trip, now, act, only)
  const clash = (await tripDiff(trip, now)).clash.filter((c) => !only || format(new Date(c.mine.start), 'yyyy-MM-dd') === only)
  if (!clash.length) return r
  const { text, question, options, pending } = clashAsk(clash)
  // Une seule question à la fois : celle des changements d'abord, le billet gagne en attendant
  return { ...r, message: `${r.message}\n${text}`, ...(r.clarify ? {} : { clarify: { question, options }, pending }) }
}

const dayName = (d: string) => format(new Date(`${d}T12:00`), 'd MMMM', { locale: fr })
/** V0.71 : « les événements du 27 décembre » : seulement ce qui touche ce jour. */
async function daysOf(only: string): Promise<(x: DiffStep) => boolean> {
  const { agendaEvents } = await import('../calendar')
  const events = await agendaEvents()
  const on = (iso?: string) => Boolean(iso && format(new Date(iso), 'yyyy-MM-dd') === only)
  return ({ command: c }) => (c.kind === 'event' && on(c.start)) || (c.kind === 'eventEdit' && on(c.start)) || ((c.kind === 'eventEdit' || c.kind === 'eventDelete') && on(events.find((e) => e.id === c.eventId)?.start))
}

function ask(lead: string, sure: DiffStep[], doubt: DiffStep[], screen: JarvisResult['screen'], rest: string): JarvisResult {
  const list = [...sure, ...doubt]
  const lines = [...sure.map((x) => x.line), ...doubt.map((x) => `${x.line} (à vérifier : semble venir d’une ancienne version)`)]
  const many = list.length > 1
  return {
    ok: true, screen,
    message: `${lead}\nPour ton Calendrier, je propose${many ? ` ces ${list.length} changements` : ''} (${rest}) :\n${lines.map((l) => `• ${l}`).join('\n')}`,
    clarify: { question: many ? 'Je le fais ?' : 'Je m’en occupe ?', options: [OPT_YES, OPT_NO], ...(many ? { review: lines } : {}) },
    pending: [{ summary: lines.join(' ; '), commands: list.map((x) => x.command) }],
  }
}

/** Le voyage du moment : celui d'aujourd'hui, sinon le dernier rangé. */
const best = (list: TripRecord[], now: Date) => tripOn(list, format(now, 'yyyy-MM-dd')) ?? [...list].sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0]

/** « Mets le Calendrier à jour avec le guide » : fait tout de suite. */
export async function syncTrip(now: Date = new Date()): Promise<JarvisResult> {
  const trip = best(Object.values(await getTrips()).filter((x) => x.days?.length), now)
  return trip ? { ...(await proposal(`Je pars de ${nameOf(trip)}.`, trip, now, 'order')), command: { kind: 'tripSync' } } : { ok: false, message: 'Je n’ai pas encore de carnet de voyage' }
}

/** Combien de changements attendent dans le Calendrier pour le voyage du moment (0 : à jour). */
export async function tripLate(now: Date = new Date()): Promise<number> {
  const trip = best(Object.values(await getTrips()).filter((x) => x.days?.length && (!x.end || x.end >= format(now, 'yyyy-MM-dd'))), now)
  if (!trip) return 0
  const d = await tripDiff(trip, now)
  return d.sure.length + d.doubt.length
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
    const p = await proposal(`${r.message}.\n${PLACED}`, trip, now, trip.old?.length || trip.before?.length ? 'update' : false)
    return { ...p, undo: both(p.undo, r.undo), attached: { kind: 'pdf', label: `PDF « ${name} »`, ...(noteId ? { noteId } : {}) } }
  })
}

const both = (a?: () => Promise<void>, b?: () => Promise<void>) => async () => { await a?.(); await b?.() }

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
    const rec = versionsOf(trips, trip)[0]
    // Déjà le PDF de ce voyage, ou une de ses anciennes versions
    if (rec && (rec.pdfId === attachmentId || rec.old?.some((o) => o.pdfId === attachmentId))) continue
    if (rec && (!trip.version || !rec.version || trip.version <= rec.version)) continue
    return { noteId, attachmentId, trip }
  }
  return null
}

async function adopt(s: StoredTrip, now: Date, only?: string): Promise<JarvisResult> {
  const r = await importTrip(s.trip, now)
  if (!r.ok) return { ok: false, message: r.message }
  const trips = await getTrips()
  const key = r.tripKey ?? s.trip.key
  const trip = withPdf(trips[key], s.attachmentId)
  await setMeta('trips', { ...trips, [key]: trip })
  const p = await proposal(`${r.message}.\n${PLACED}`, trip, now, trip.old?.length || trip.before?.length ? 'update' : false, only)
  return { ...p, undo: both(p.undo, r.undo) }
}

/** Bouton « Ranger cet itinéraire » d'une note. */
export async function adoptTripNote(noteId: string, now: Date = new Date()): Promise<JarvisResult> {
  const s = await tripInNote(noteId)
  if (!s) return { ok: false, message: 'Pas d’itinéraire à ranger dans cette note' }
  return journaled(`Ranger l’itinéraire « ${s.trip.title} »`, { source: 'app', now }, () => adopt(s, now))
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const VERB = /\b(?:genere|cree|ajoute|mets|met|pose|propose|importe|inscris|envoie|synchronise)[a-z]*\b/
/** Un ordre de mise à jour : Jarvis agit, au lieu de proposer. */
const UPDATE = /\b(?:met[a-z]* (?:bien )?(?:le |mon |tout )?(?:le |mon )?(?:calendrier |agenda )?a jour|actualise[a-z]*|synchronise[a-z]*|nettoie[a-z]*|corrige[a-z]* (?:tout )?(?:le |mon |l')?(?:calendrier|agenda))\b/
const WHERE = /\b(?:evenements?|calendrier|agenda)\b/
const ABOUT = /\b(?:itineraires?|carnet|guide|voyage|programme|v(?:ersion)?\s?\d{1,3})\b/
const FILE = /\b(?:pdf|document|fichier)\b/

/** Le titre d'un voyage est-il nommé dans la phrase ? Son pays, ou un mot propre à sa destination. */
function names(t: string, title: string): boolean {
  const said = countriesIn(t)
  if (said.length) { const own = countriesIn(title); if (own.length) return own.some((c) => said.includes(c)) }
  const words = t.split(/[^a-z0-9]+/)
  return destinationOf(title).split('-').some((w) => w.length >= 3 && words.some((q) => q === w || (q.length >= 5 && w.length >= 5 && (w.startsWith(q) || q.startsWith(w)))))
}

const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
/** « du 27 décembre » : le prochain, ou celui d'il y a peu. */
function dayIn(t: string, now: Date): string | undefined {
  const m = new RegExp(`\\b(\\d{1,2})(?:er)?\\s+(${MONTHS.join('|')})(?:\\s+(20\\d{2}))?\\b`).exec(t)
  if (!m) return undefined
  const at = (y: number) => new Date(y, MONTHS.indexOf(m[2]), Number(m[1]), 12)
  const d = m[3] ? at(Number(m[3])) : at(now.getFullYear()).getTime() < now.getTime() - 60 * 864e5 ? at(now.getFullYear() + 1) : at(now.getFullYear())
  return format(d, 'yyyy-MM-dd')
}

/**
 * « Génère les événements de la v12 », « mets mon itinéraire dans le calendrier » : sans IA, depuis l'itinéraire rangé
 * ou un PDF déjà dans une note. null : la phrase parle d'autre chose, elle suit le chemin normal.
 */
export async function tripEventsFromPhrase(text: string, now: Date = new Date()): Promise<JarvisResult | null> {
  const t = plain(text)
  const update = UPDATE.test(t)
  if ((!VERB.test(t) && !update) || !WHERE.test(t) || (!ABOUT.test(t) && !FILE.test(t))) return null
  // « v11… v12 je voulais dire » : la dernière version nommée est la bonne
  const asked = Number([...t.matchAll(/\bv(?:ersion)?\s?(\d{1,3})\b/g)].at(-1)?.[1]) || undefined
  const trips = Object.values(await getTrips()).filter((x) => x.days?.length)
  // Un voyage nommé (« itinéraire Japon », « le PDF du Maroc ») est le seul possible : jamais un autre à sa place
  const countries = countriesIn(t)
  const named = <X extends { title: string; days?: Array<{ title: string; place?: string; sleep?: string }>; trip?: { days: Array<{ title: string; place?: string; sleep?: string }> } }>(list: X[]): X[] => {
    const byTitle = list.filter((x) => names(t, x.title))
    // « Europe, la suite » passe par le Maroc : son titre ne le dit pas, ses jours oui
    return byTitle.length || !countries.length ? byTitle : list.filter((x) => countriesIn((x.days ?? x.trip?.days ?? []).map((d) => `${d.title} ${d.place ?? ''} ${d.sleep ?? ''}`).join('\n')).some((c) => countries.includes(c)))
  }
  const right = asked ? trips.filter((x) => x.version === asked) : trips

  // Un PDF d'itinéraire gardé dans une note, jamais rangé (ou plus récent) : c'est lui qu'on attend
  const stored: StoredTrip[] = []
  const notes = await currentDb().notes.filter((n) => !n.deletedAt && Boolean(n.attachmentIds?.length)).toArray()
  for (const n of notes) { const s = await tripInNote(n.id); if (s) stored.push(s) }
  const only = dayIn(t, now)
  const near = named(stored.map((s) => ({ ...s, title: s.trip.title })))
  const known = named(trips)
  // « D'après le PDF » d'autre chose qu'un voyage : le chemin des documents
  if (!ABOUT.test(t) && !near.length && !known.length && !countries.length) return null
  if (countries.length && !near.length && !known.length) {
    // Un document en parle sans être un itinéraire reconnu : Jarvis le lira
    if (!trips.length || (await (await import('../docs')).listDocs(now)).some((d) => countriesIn(d.title).some((c) => countries.includes(c)))) return null
    const have = [...trips.map((x) => x.title), ...stored.map((s) => s.trip.title)]
    return { ok: false, message: `Je n’ai pas d’itinéraire pour : ${countries.join(', ')}. ${have.length ? `J’ai : ${[...new Set(have)].slice(0, 4).map((x) => `« ${x} »`).join(', ')}. ` : ''}Ajoute son PDF dans Documents et je m’en sers, je ne prends pas un autre voyage à la place.` }
  }
  const pool = asked ? stored.filter((s) => s.trip.version === asked) : near.length ? near : known.length || right.length ? [] : stored
  const pdf = [...pool].sort((a, b) => (b.trip.version ?? 0) - (a.trip.version ?? 0))[0]
  if (pdf) return adopt(pdf, now, only)

  const trip = best(named(right).length ? named(right) : right, now)
  if (trip) return proposal(`Je pars de ${nameOf(trip)}.`, trip, now, update && 'order', only)
  const other = trips.length ? best(named(trips).length ? named(trips) : trips, now) : undefined
  if (!other) return null
  return proposal(`Je n’ai pas de v${asked}. Je pars de ${nameOf(other)}, la dernière que tu m’as donnée.`, other, now)
}
