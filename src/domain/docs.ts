/**
 * Documents (V0.52) : tous les PDF du Cockpit au même endroit, quel que soit leur sujet (billet, facture, contrat,
 * planning de projet, itinéraire). Chaque PDF a une fiche, lue une fois sur l'iPhone (voir docRead.ts) et gardée dans
 * meta « docs » { pièce jointe → fiche }. Ce que tu corriges passe toujours devant ce qui a été lu.
 */
import { differenceInCalendarDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { ID } from '../db/types'
import { tokenize } from '../lib/text'
import { currentDb, getMeta, saveNote, setMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { docType, readDoc, type DocDate, type DocFacts, type DocType } from './docRead'
import { attachmentText } from './jarvis/noteText'
import { getTrips, type TripRecord } from './tripImport'

export const VERSION = 1
export interface DocCard extends DocFacts {
  v: number
  /** Le PDF n'a pas de texte (scan) : seul le fichier est là. */
  scan?: boolean
  /** Tes corrections. */
  mine?: Partial<Pick<DocFacts, 'type' | 'dates' | 'amount' | 'ref'>>
  summary?: string
  /** V0.64 : l'e-mail d'où il vient. */
  mail?: { subject: string; at: string; from?: string }
  /** V0.65 : le trajet ou rendez-vous que Jarvis en a tiré : l'heure est sûre même si le document se lit mal. */
  about?: DocDate
  /** V0.65 : billet ou reçu en image, pas en PDF. */
  image?: boolean
  /** V0.71 : un autre format (Word, tableur, billet Wallet…). */
  file?: boolean
  /** Payée, traitée. */
  done?: boolean
  /** Le texte n'est jamais envoyé à l'IA. */
  locked?: boolean
}
export type DocCards = Record<ID, DocCard>

export interface DocEntry {
  id: ID
  title: string
  card: DocCard
  type: DocType
  dates: DocDate[]
  amount?: string
  ref?: string
  bytes: number
  addedAt: string
  projectId?: ID
  noteId?: ID
  /** La note ne fait que porter ce PDF : son titre et son projet sont ceux du document. */
  own?: boolean
  taskId?: ID
  trip?: TripRecord
  /** La prochaine date utile (ou la dernière échéance d'une facture pas payée). */
  next?: DocDate
  badge?: { text: string; tone: 'soon' | 'late' | 'ok' | 'info' }
}

const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
/** Un fichier qui est un document : PDF, ou fiche d'une image ou d'un autre format. */
const isDoc = (mime: string, card?: DocCard) => /pdf/i.test(mime) || Boolean(card?.image || card?.file)
const cleanName = (n?: string) => (n ?? '').replace(/\.[a-z][a-z0-9]{1,7}$/i, '').replace(/_+/g, ' ').trim()
export const getCards = async (): Promise<DocCards> => (await getMeta<DocCards>('docs')) ?? {}

/** Les dates lues, complétées par le trajet que Jarvis en a tiré. */
function withAbout(c: DocCard): DocDate[] {
  const a = c.about
  if (!a || c.dates.some((d) => d.day === a.day && d.time === a.time)) return c.dates
  return [...c.dates.filter((d) => d.day !== a.day || d.time), a].sort((x, y) => x.day.localeCompare(y.day) || (x.time ?? '').localeCompare(y.time ?? ''))
}

/** Une note sans texte qui ne porte que des PDF : c'est un document, pas une note à relire. */
export const isJustDoc = (n: { body: string; pinned?: boolean; attachmentIds: ID[] }, cards: Set<ID>): boolean =>
  !n.body.trim() && !n.pinned && n.attachmentIds.length > 0 && n.attachmentIds.every((id) => cards.has(id))

/** Fiches manquantes (PDF arrivés avant la V0.52, ou par un autre chemin) : lues maintenant. Rend le nombre lu. */
export async function readMissing(now: Date = new Date(), only?: ID[]): Promise<number> {
  const db = currentDb()
  const cards = await getCards()
  const keys = (only ?? (await linkedFiles()).map((x) => x.id)).filter((id) => cards[id]?.v !== VERSION)
  let n = 0
  for (const id of keys) {
    const a = await db.attachments.get(id)
    if (!a || !isDoc(a.mime, cards[id])) continue
    const t = await attachmentText(id)
    const facts = t?.text ? readDoc(t.text, a.name ?? '', now) : { type: 'other' as const, dates: [] }
    // Une image pas encore lue : sa fiche tient à son nom et à ce que Jarvis en a tiré, rien à relire
    if (cards[id]?.image && !t?.text) continue
    // Relu juste avant d'écrire : une correction faite entre-temps est gardée
    const cur = await getCards()
    await setMeta('docs', { ...cur, [id]: { ...cur[id], v: VERSION, ...facts, ...(t?.text ? {} : { scan: true }) } })
    n++
  }
  return n
}

interface Linked { id: ID; title: string; projectId?: ID; noteId?: ID; own?: boolean; taskId?: ID; trip?: TripRecord; at: string }

/** Les fichiers rattachés à un voyage, une note, une tâche ou un élément de liste (un fichier orphelin n'apparaît pas). */
async function linkedFiles(): Promise<Linked[]> {
  const db = currentDb()
  const [trips, notes, tasks, items, lists] = await Promise.all([
    getTrips(), db.notes.filter((n) => !n.deletedAt && n.attachmentIds?.length > 0).toArray(), db.tasks.filter((t) => !t.deletedAt && Boolean(t.attachmentIds?.length)).toArray(),
    db.listItems.filter((i) => !i.deletedAt && Boolean(i.attachmentId)).toArray(), db.lists.toArray(),
  ])
  const out = new Map<ID, Linked>()
  const old = new Set(Object.values(trips).flatMap((t) => (t.old ?? []).map((o) => o.pdfId)))
  const put = (x: Linked) => { if (!old.has(x.id) || x.trip) out.set(x.id, { ...x, ...out.get(x.id) }) }
  for (const t of Object.values(trips)) if (t.pdfId) put({ id: t.pdfId, title: t.title, projectId: t.projectId, noteId: t.notes['section:jour-par-jour'] ?? t.notes.essentiel, trip: t, at: t.importedAt })
  for (const n of notes) for (const id of n.attachmentIds) { const own = n.attachmentIds.length === 1 && !n.body.trim() && !n.notebook; put({ id, title: own ? n.title : '', ...(own ? { own } : {}), projectId: n.projectId, noteId: n.id, at: n.createdAt }) }
  for (const t of tasks) for (const id of t.attachmentIds ?? []) put({ id, title: '', projectId: t.projectId, taskId: t.id, at: t.createdAt })
  for (const i of items) put({ id: i.attachmentId!, title: i.text, projectId: lists.find((l) => l.id === i.listId)?.projectId, at: i.createdAt })
  return [...out.values()]
}

const inDays = (n: number) => (n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : `dans ${n} j`)
function badgeOf(type: DocType, card: DocCard, next: DocDate | undefined, now: Date): DocEntry['badge'] {
  if (card.done) return { text: type === 'invoice' ? 'payée' : 'traité', tone: 'ok' }
  if (!next) return type === 'invoice' && card.dates.length ? { text: 'à vérifier', tone: 'info' } : undefined
  const d = differenceInCalendarDays(new Date(`${next.day}T12:00`), now)
  if (d < 0) return { text: 'échéance passée', tone: 'late' }
  if (type === 'invoice' && next.deadline) return { text: d <= 7 ? `à payer ${inDays(d)}` : 'à payer', tone: d <= 7 ? 'soon' : 'info' }
  return d <= 14 ? { text: inDays(d), tone: d <= 3 ? 'soon' : 'info' } : undefined
}

/** Tous les documents, du plus utile maintenant au plus ancien. */
export async function listDocs(now: Date = new Date()): Promise<DocEntry[]> {
  const db = currentDb()
  const [files, cards] = await Promise.all([linkedFiles(), getCards()])
  const atts = await db.attachments.bulkGet(files.map((f) => f.id))
  const today = ymd(now)
  const out = files.flatMap((f, i): DocEntry[] => {
    const a = atts[i]
    if (!a || !isDoc(a.mime, cards[f.id])) return []
    const card: DocCard = cards[f.id] ?? { v: 0, type: 'other', dates: [] }
    const type = f.trip ? 'trip' : card.mine?.type ?? card.type
    const dates = card.mine?.dates ?? withAbout(card)
    const upcoming = dates.filter((d) => d.day >= today)
    const lateBill = type === 'invoice' && !card.done ? dates.filter((d) => d.deadline && d.day < today).at(-1) : undefined
    const next = card.done ? undefined : upcoming.find((d) => d.deadline && type === 'invoice') ?? upcoming[0] ?? lateBill
    const live = f.trip?.start && f.trip.end && f.trip.start <= today && today <= f.trip.end
    const badge = f.trip ? (live ? { text: 'en cours', tone: 'ok' as const } : f.trip.start && f.trip.start > today ? { text: inDays(differenceInCalendarDays(new Date(`${f.trip.start}T12:00`), now)), tone: 'info' as const } : undefined) : badgeOf(type, { ...card, dates }, next, now)
    const amount = card.mine?.amount ?? card.amount
    const ref = card.mine?.ref ?? card.ref
    return [{ id: f.id, title: f.title || cleanName(a.name) || 'Document', card, type, dates, bytes: a.bytes, addedAt: a.createdAt, ...(amount ? { amount } : {}), ...(ref ? { ref } : {}), ...(f.projectId ? { projectId: f.projectId } : {}), ...(f.noteId ? { noteId: f.noteId } : {}), ...(f.own ? { own: true } : {}), ...(f.taskId ? { taskId: f.taskId } : {}), ...(f.trip ? { trip: f.trip } : {}), ...(next ? { next } : {}), ...(badge ? { badge } : {}) }]
  })
  return out.sort((a, b) => b.addedAt.localeCompare(a.addedAt))
}

/** Utile maintenant : voyage en cours, ou une date dans les 7 jours (échéance passée comprise). */
export function usefulNow(d: DocEntry, now: Date): boolean {
  if (d.trip) return Boolean(d.trip.start && d.trip.end && d.trip.start <= ymd(now) && ymd(now) <= d.trip.end)
  if (!d.next) return false
  const n = differenceInCalendarDays(new Date(`${d.next.day}T12:00`), now)
  return n <= 7 && (n >= 0 || d.badge?.tone === 'late') && n > -60
}

/** « Échéance jeu. 5 janv. · 84,20 € » : une ligne sous le titre. */
export function docLine(d: DocEntry): string {
  if (d.trip) return `${d.trip.version ? `v${d.trip.version} · ` : ''}${d.trip.days?.length ?? 0} jours`
  const date = d.next ? `${d.next.deadline ? 'Avant le ' : ''}${format(new Date(`${d.next.day}T12:00`), 'EEE d MMM', { locale: fr })}${d.next.time ? `, ${d.next.time.replace(':', 'h').replace(/^0/, '').replace(/h00$/, 'h')}` : ''}` : ''
  return [date, d.amount].filter(Boolean).join(' · ') || (d.card.scan && !d.card.image ? (d.card.file ? 'Fichier gardé, sans texte lisible' : 'Scan, sans texte lisible') : `Ajouté le ${format(new Date(d.addedAt), 'd MMM', { locale: fr })}`)
}

export interface DocPatch { type?: DocType; amount?: string; done?: boolean; locked?: boolean; summary?: string; /** Remplace la date utile (ou celle nommée par `from`). */ date?: { from?: string; day: string; time?: string } }

/** Corrige une fiche ; annulable. */
export async function patchDoc(id: ID, patch: DocPatch, now: Date = new Date()): Promise<Undo> {
  const log = new UndoLog()
  await log.track(currentDb().meta as never, 'docs')
  const cards = await getCards()
  const c: DocCard = cards[id] ?? { v: 0, type: 'other', dates: [] }
  const mine = { ...c.mine }
  if (patch.type) mine.type = patch.type
  if (patch.amount) mine.amount = patch.amount
  if (patch.date) {
    const dates = [...(mine.dates ?? withAbout(c))]
    const today = ymd(now)
    const { from, day, time } = patch.date
    const i = from ? dates.findIndex((d) => d.day === from) : Math.max(dates.findIndex((d) => d.deadline && d.day >= today), dates.findIndex((d) => d.deadline))
    const j = i >= 0 ? i : dates.findIndex((d) => d.day >= today)
    const old = j >= 0 ? dates[j] : undefined
    const next: DocDate = { day, ...(time ? { time } : old?.time && !time ? { time: old.time } : {}), text: old?.text ?? 'Échéance', ...(old ? (old.deadline ? { deadline: true } : {}) : { deadline: true }) }
    if (j >= 0) dates[j] = next
    else dates.push(next)
    mine.dates = dates.sort((a, b) => a.day.localeCompare(b.day))
  }
  await setMeta('docs', { ...cards, [id]: { ...c, ...(Object.keys(mine).length ? { mine } : {}), ...(patch.done !== undefined ? { done: patch.done } : {}), ...(patch.locked !== undefined ? { locked: patch.locked } : {}), ...(patch.summary ? { summary: patch.summary } : {}) } })
  return () => log.undo()
}

/** Renomme un document : la note qui ne porte que lui, sinon le fichier (le titre d'une vraie note ne bouge pas). */
export async function renameDoc(d: Pick<DocEntry, 'id' | 'noteId' | 'own' | 'title'>, title: string): Promise<Undo> {
  const db = currentDb()
  const log = new UndoLog()
  const n = d.own && d.noteId ? await db.notes.get(d.noteId) : undefined
  if (n) await saveNote({ id: n.id, title, body: n.body, projectId: n.projectId }, log)
  // Le fichier aussi : si tu écris ensuite dans la note, le document garde ce nom
  const before = (await db.attachments.get(d.id))?.name
  await db.attachments.update(d.id, { name: title })
  return async () => { await log.undo(); await db.attachments.update(d.id, { name: before }) }
}

/** Le document dont parle une phrase : nommé par son titre, sinon le dernier de la conversation. */
export function docInWords(text: string, docs: DocEntry[], thread?: ID): DocEntry | undefined {
  const words = new Set(tokenize(text))
  const named = docs.map((d) => { const t = [...new Set(tokenize(d.title))]; return { d, s: t.filter((w) => words.has(w)).length, n: t.length } })
    .filter((x) => x.s > 0 && x.s / x.n >= 0.5).sort((a, b) => b.s - a.s || b.d.addedAt.localeCompare(a.d.addedAt))[0]?.d
  return named ?? (thread ? docs.find((d) => d.noteId === thread || d.id === thread) : undefined)
}

/** Une ligne par document, pour l'IA : son nom, son type, sa date utile, son montant (rien d'autre s'il est verrouillé). */
export const docForAi = (d: DocEntry): string => (d.card.locked ? `${d.title} (${docType(d.type).label}, verrouillé)` : `${d.title} (${[docType(d.type).label, d.next ? `${d.next.deadline ? 'échéance ' : ''}${d.next.day}${d.next.time ? ` ${d.next.time}` : ''}` : '', d.amount ?? '', d.card.done ? 'traité' : ''].filter(Boolean).join(', ')})`)


/** Les documents que Jarvis peut corriger, les plus utiles d'abord (12 au plus : le coût de l'IA reste bas). */
export async function docsForAi(now: Date): Promise<Array<{ id: ID; title: string; line: string }>> {
  const all = await listDocs(now)
  // Réglage « l'IA peut lire mes notes » coupé : les titres seulement
  const allowed = (await getMeta<boolean>('aiReadNotes')) !== false
  return [...all.filter((d) => usefulNow(d, now)), ...all.filter((d) => !usefulNow(d, now))].slice(0, 12).map((d) => ({ id: d.id, title: d.title, line: allowed ? docForAi(d) : d.title }))
}
