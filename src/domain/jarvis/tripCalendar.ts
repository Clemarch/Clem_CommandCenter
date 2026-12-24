/**
 * Un itinéraire arrive (V0.51) : par le trombone de Jarvis, une note ou une phrase (« génère les événements de la v12 »).
 * Il est rangé comme un voyage, son programme se pose dans le Cockpit, et seuls les trajets et réservations
 * sont proposés pour le Calendrier de l'iPhone, à cocher. V0.68 : une nouvelle version met le Calendrier à jour toute seule.
 */
import { format } from 'date-fns'
import { stripAccents } from '../../lib/text'
import { currentDb, setMeta } from '../actions'
import { getCalSettings } from '../calendar'
import { tripOn } from '../program'
import { tripDiff, type DiffStep } from '../tripDiff'
import { parseTrip } from '../trip'
import { getTrips, importTrip, withPdf, type TripRecord } from '../tripImport'
import { importTripPdf } from '../tripPdf'
import { attachmentText } from './noteText'
import { executePlan, getAutonomy, journaled, OPT_NO, OPT_YES, validated, type JarvisResult } from './run'

const nameOf = (t: TripRecord) => `« ${t.title} »${t.version ? ` v${t.version}` : ''}`

/**
 * Le message de Jarvis : ce qui est fait, puis ce qui change dans le Calendrier.
 * V0.68 : `act` (nouvelle version d'un voyage déjà suivi dans le Calendrier, ou ordre clair) : Jarvis le fait lui-même
 * (Annuler reste possible) et ne demande que ce dont il n'est pas sûr. Sinon, ou si tu as choisi de tout valider : à cocher.
 */
async function proposal(lead: string, trip: TripRecord, now: Date, act: 'order' | 'update' | false = false): Promise<JarvisResult> {
  const { sure, doubt, followed } = await tripDiff(trip, now)
  const screen = { kind: 'project' as const, id: trip.projectId }
  if (!sure.length && !doubt.length) return { ok: true, message: `${lead}\nPas de nouveau trajet ni de réservation à mettre dans ton Calendrier : il est à jour.`, screen }
  const free = (await getAutonomy()) !== 'suggest' && (act === 'order' || (act === 'update' && followed && !(await getCalSettings()).ask))
  if (!free) return ask(lead, sure, doubt, screen)
  const r = sure.length ? await executePlan({ commands: validated(sure.map((x) => x.command)) }) : null
  // Une action refusée (script trop ancien, événement disparu) est dite, jamais comptée comme faite
  const failed = r && (r.parts?.length ?? (r.ok ? 1 : 0)) < sure.length ? (await tripDiff(trip, now)).sure : []
  const done = sure.filter((x) => !failed.some((f) => f.line === x.line))
  const said = [
    lead,
    done.length ? `J’ai mis ton Calendrier à jour :\n${done.map((x) => `• ${x.line}`).join('\n')}` : '',
    failed.length ? `Je n’ai pas réussi :\n${failed.map((x) => `• ${x.line}`).join('\n')}${r && !r.ok ? `\n${r.message}` : ''}` : '',
  ].filter(Boolean).join('\n')
  const base = { ...(r?.ok && r.undo ? { undo: r.undo } : {}), kinds: done.map((x) => x.command.kind) }
  return doubt.length ? { ...ask(said, [], doubt, screen), ...base } : { ok: !failed.length || done.length > 0, message: said, screen, ...base }
}

function ask(lead: string, sure: DiffStep[], doubt: DiffStep[], screen: JarvisResult['screen']): JarvisResult {
  const list = [...sure, ...doubt]
  const lines = [...sure.map((x) => x.line), ...doubt.map((x) => `${x.line} (à vérifier : semble venir d’une ancienne version)`)]
  const many = list.length > 1
  return {
    ok: true, screen,
    message: `${lead}\nPour ton Calendrier, je propose${many ? ` ces ${list.length} changements` : ''} (le reste du programme s’affiche seulement dans le Cockpit) :\n${lines.map((l) => `• ${l}`).join('\n')}`,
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
    const p = await proposal(`${r.message}.\n${PLACED}`, trip, now, trip.old?.length ? 'update' : false)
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
  const p = await proposal(`${r.message}.\n${PLACED}`, trip, now, trip.old?.length ? 'update' : false)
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

/**
 * « Génère les événements de la v12 », « mets mon itinéraire dans le calendrier » : sans IA, depuis l'itinéraire rangé
 * ou un PDF déjà dans une note. null : la phrase parle d'autre chose, elle suit le chemin normal.
 */
export async function tripEventsFromPhrase(text: string, now: Date = new Date()): Promise<JarvisResult | null> {
  const t = plain(text)
  const update = UPDATE.test(t)
  if ((!VERB.test(t) && !update) || !WHERE.test(t) || !ABOUT.test(t)) return null
  // « v11… v12 je voulais dire » : la dernière version nommée est la bonne
  const asked = Number([...t.matchAll(/\bv(?:ersion)?\s?(\d{1,3})\b/g)].at(-1)?.[1]) || undefined
  const trips = Object.values(await getTrips()).filter((x) => x.days?.length)
  // Un voyage nommé (« itinéraire Japon ») passe devant celui du moment
  const named = <X extends { title: string }>(list: X[]) => list.filter((x) => plain(x.title).split(/[^a-z0-9]+/).some((w) => w.length >= 5 && t.split(/[^a-z0-9]+/).some((q) => q.length >= 5 && (w.startsWith(q) || q.startsWith(w)))))
  const right = asked ? trips.filter((x) => x.version === asked) : trips

  // Un PDF d'itinéraire gardé dans une note, jamais rangé (ou plus récent) : c'est lui qu'on attend
  const stored: StoredTrip[] = []
  const notes = await currentDb().notes.filter((n) => !n.deletedAt && Boolean(n.attachmentIds?.length)).toArray()
  for (const n of notes) { const s = await tripInNote(n.id); if (s) stored.push(s) }
  const near = named(stored.map((s) => ({ ...s, title: s.trip.title })))
  const pool = asked ? stored.filter((s) => s.trip.version === asked) : near.length ? near : right.length ? [] : stored
  const pdf = [...pool].sort((a, b) => (b.trip.version ?? 0) - (a.trip.version ?? 0))[0]
  if (pdf) return adopt(pdf, now)

  const trip = best(named(right).length ? named(right) : right, now)
  if (trip) return proposal(`Je pars de ${nameOf(trip)}.`, trip, now, update && 'order')
  const other = trips.length ? best(named(trips).length ? named(trips) : trips, now) : undefined
  if (!other) return null
  return proposal(`Je n’ai pas de v${asked}. Je pars de ${nameOf(other)}, la dernière que tu m’as donnée.`, other, now)
}
