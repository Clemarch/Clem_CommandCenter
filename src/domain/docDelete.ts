/**
 * Supprimer un document périmé (V0.84), quel que soit son genre, itinéraire compris. Ce que le Cockpit en avait tiré et qui
 * n'est pas encore fait (tâches, événements à venir) est montré d'abord : c'est toi qui dis ce qui part avec lui.
 * Un billet a sa propre preuve : son événement n'est jamais compté parmi ceux d'un itinéraire.
 */
import type { ID, Task } from '../db/types'
import { nowIso } from '../lib/ids'
import { stripAccents } from '../lib/text'
import { currentDb, deleteNote, setMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { getDrafts, knownEvents, pushCalendarSoon, removeAnyEvent } from './calendar'
import { getCards, type DocEntry } from './docs'
import { programEvents } from './program'
import type { CalEvent } from './rules/dashboard'
import { pastMoments, unseen } from './tripDiff'
import { getTrips } from './tripImport'
import { fromTicket } from './tripPlace'

export interface Leftovers { tasks: Task[]; events: CalEvent[] }

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
/** Posé d'après ce moment : même titre, même heure. Un événement que tu as déplacé ou renommé est à toi. */
const same = (a: CalEvent, b: CalEvent) => plain(a.title) === plain(b.title) && Math.abs(Date.parse(a.start) - Date.parse(b.start)) <= 10 * 60_000

/** Les tâches ouvertes nées du document. La tâche qui porte le fichier en pièce jointe n'en vient pas. */
export async function docTasks(doc: DocEntry): Promise<Task[]> {
  const others = new Set(doc.trip ? Object.values(await getTrips()).filter((t) => t.key !== doc.trip!.key).flatMap((t) => Object.values(t.tasks ?? {})) : [])
  const ids = new Set(Object.values(doc.trip?.tasks ?? {}).filter((id) => !others.has(id)))
  const line = `Document : ${doc.title}`
  return currentDb().tasks.filter((t) => !t.deletedAt && t.status !== 'done' && t.status !== 'ghost' && t.id !== doc.taskId
    && (ids.has(t.id) || (!doc.trip && ((Boolean(doc.own && doc.noteId) && t.sourceNoteId === doc.noteId) || Boolean(t.details?.split('\n').includes(line)))))).toArray()
}

/** Les événements à venir nés du document. */
async function docEvents(doc: DocEntry, now: Date): Promise<CalEvent[]> {
  const drafts = await getDrafts()
  const draftOf = (e: CalEvent) => drafts.find((d) => !d.taskId && (d.id === e.id || d.iosId === e.id))
  const all = [...await knownEvents(), ...await unseen()].filter((e, i, list) => new Date(e.end) > now && list.findIndex((x) => x.id === e.id) === i)
  if (!doc.trip) {
    const line = `Document : ${doc.title}`
    const about = doc.card.about
    const at = about?.time ? Date.parse(`${about.day}T${about.time}`) : NaN
    return all.filter((e) => draftOf(e)?.notes?.split('\n').includes(line) || (about && Date.parse(e.start) === at && plain(e.title) === plain(about.text)))
  }
  const mine = [...programEvents([doc.trip]), ...await pastMoments(doc.trip)]
  const others = programEvents(Object.values(await getTrips()).filter((t) => t.key !== doc.trip!.key))
  return all.filter((e) => !e.allDay && mine.some((m) => same(m, e)) && !others.some((m) => same(m, e)) && !fromTicket(draftOf(e)))
}

export async function leftovers(doc: DocEntry, now: Date = new Date()): Promise<Leftovers> {
  const [tasks, events] = await Promise.all([docTasks(doc), docEvents(doc, now)])
  return { tasks, events: events.sort((a, b) => a.start.localeCompare(b.start)) }
}

/** Retire le document de partout, avec les tâches et les événements choisis. Un seul Annuler remet tout. */
export async function removeDoc(doc: DocEntry, also: { tasks?: ID[]; events?: string[] } = {}): Promise<{ undo: Undo; refused: string[] }> {
  const db = currentDb()
  const log = new UndoLog()
  const undos: Undo[] = [() => log.undo()]
  const files = new Set([doc.id, ...(doc.trip?.old ?? []).map((o) => o.pdfId)])
  const stamp = { deletedAt: nowIso(), updatedAt: nowIso() }
  const refused: string[] = []

  for (const id of also.events ?? []) {
    const r = await removeAnyEvent(id)
    if (!r.ok) refused.push(id)
    else if (r.undo) undos.push(r.undo)
  }
  for (const id of also.tasks ?? []) {
    await log.track(db.tasks, id)
    await db.tasks.update(id, stamp)
  }
  if (doc.trip) {
    await log.track(db.meta as never, 'trips')
    const { [doc.trip.key]: _gone, ...rest } = await getTrips()
    await setMeta('trips', rest)
    // Ses notes sont une copie du carnet : elles vont à la corbeille
    for (const id of Object.values(doc.trip.notes ?? {})) if (await db.notes.get(id)) undos.push(await deleteNote(id))
  }
  for (const n of await db.notes.filter((x) => !x.deletedAt && Boolean(x.attachmentIds?.some((a) => files.has(a)))).toArray()) {
    if (!n.body.trim() && !n.notebook && n.attachmentIds.every((a) => files.has(a))) { undos.push(await deleteNote(n.id)); continue }
    await log.track(db.notes, n.id)
    await db.notes.update(n.id, { attachmentIds: n.attachmentIds.filter((a) => !files.has(a)), updatedAt: stamp.updatedAt })
  }
  for (const t of await db.tasks.filter((x) => Boolean(x.attachmentIds?.some((a) => files.has(a)))).toArray()) {
    await log.track(db.tasks, t.id)
    await db.tasks.update(t.id, { attachmentIds: t.attachmentIds!.filter((a) => !files.has(a)), updatedAt: stamp.updatedAt })
  }
  for (const i of await db.listItems.filter((x) => Boolean(x.attachmentId && files.has(x.attachmentId))).toArray()) {
    await log.track(db.listItems, i.id)
    await db.listItems.update(i.id, { attachmentId: undefined, updatedAt: stamp.updatedAt })
  }
  const cards = await getCards()
  if ([...files].some((id) => cards[id])) {
    await log.track(db.meta as never, 'docs')
    await setMeta('docs', Object.fromEntries(Object.entries(cards).filter(([id]) => !files.has(id))))
  }
  const after = () => { void pushCalendarSoon(); void import('./docIndex').then((m) => m.refreshDocs()).catch(() => {}) }
  after()
  return { refused, undo: async () => { for (const u of [...undos].reverse()) await u(); after() } }
}

/** Le bandeau : « Document supprimé, avec 3 tâches et 2 événements ». */
export function removedLine(tasks: number, events: number): string {
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k > 1 ? many : one}` : '')
  const what = [n(tasks, 'tâche', 'tâches'), n(events, 'événement', 'événements')].filter(Boolean).join(' et ')
  return `Document supprimé${what ? `, avec ${what}` : ''}`
}
