/**
 * Situations suivies (V0.33) : « où en est X ? » pour un projet (voyage, déménagement, dossier…).
 *
 * L'état se calcule à la demande à partir de ce que le Cockpit sait déjà : tâches (faites, en retard, à venir,
 * en attente d'un tiers), événements du Calendrier liés, notes et documents (billets, factures rangés depuis
 * les e-mails), étape en cours et date de fin. Toujours à jour, sans IA, à 0 €.
 */
import { differenceInCalendarDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Note, Project, Task } from '../db/types'
import { stripAccents } from '../lib/text'

/** Un événement du Calendrier, venu de l'iPhone ou créé par Jarvis. */
export interface SituationEvent { id: string; title: string; start: string; location?: string; notes?: string; taskIds?: string[] }

export interface SituationItem { kind: 'task' | 'event' | 'note'; id: string; title: string; at?: string; detail?: string }

export interface Situation {
  progress: { done: number; total: number }
  stage?: string
  /** Échéances dépassées, des plus anciennes aux plus récentes. */
  late: Task[]
  /** Ce qui vient : tâches datées et événements, dans l'ordre. */
  next: SituationItem[]
  /** Ce qui attend quelqu'un d'autre (réponse, livraison, remboursement). */
  waiting: Task[]
  /** Ce qui a bougé ces 14 derniers jours. */
  recent: SituationItem[]
  /** Notes avec un document joint (billet, facture, confirmation). */
  docs: Note[]
  /** Points d'attention, en une phrase chacun. */
  alerts: string[]
  /** Dernier mouvement (tâche faite, note, document), pour « rien n'a bougé depuis… ». */
  lastMove?: string
}

const WAITING = /^(attendre|relancer|en attente|attente d[eu']|recevoir)\b|\b(en attente|attendre la r[ée]ponse|attendre le retour)\b/i
const fold = (t: string) => stripAccents(t.toLowerCase())
const dueOf = (t: Task) => t.hardDeadline ?? t.dueAt
const STOP = new Set(['projet', 'voyage', 'dossier', 'pour', 'avec', 'dans', 'mon', 'mes', 'les', 'des', 'une'])

/** Mots qui désignent le projet dans un titre d'événement (« Thaïlande », « Lille », étapes). */
function keywordsOf(p: Project): string[] {
  const words = [p.name, ...(p.stages ?? []).map((s) => s.name)].flatMap((x) => fold(x).split(/[^a-z0-9]+/))
  return [...new Set(words.filter((w) => w.length >= 4 && !STOP.has(w)))]
}

/** L'événement concerne-t-il le projet ? Lié à l'une de ses tâches, ou son titre en reprend un mot clé. */
export function eventInProject(e: SituationEvent, p: Project, taskIds: Set<string>): boolean {
  if (e.taskIds?.some((id) => taskIds.has(id))) return true
  const hay = fold(`${e.title} ${e.location ?? ''}`)
  return keywordsOf(p).some((w) => new RegExp(`\\b${w}\\b`).test(hay))
}

export function situationOf(p: Project, data: { tasks: Task[]; notes: Note[]; events: SituationEvent[] }, now: Date = new Date()): Situation {
  const tasks = data.tasks.filter((t) => t.projectId === p.id && !t.deletedAt)
  const notes = data.notes.filter((n) => n.projectId === p.id && !n.deletedAt)
  const ids = new Set(tasks.map((t) => t.id))
  const open = tasks.filter((t) => t.status === 'active' || t.status === 'drift')
  const plain = tasks.filter((t) => t.kind === 'task')
  const done = plain.filter((t) => t.status === 'done')
  const waiting = open.filter((t) => WAITING.test(t.title) || t.tags.some((x) => /^(attente|waiting)$/i.test(x)))
  const late = open.filter((t) => !waiting.includes(t) && dueOf(t) && new Date(dueOf(t)!) < now)
    .sort((a, b) => dueOf(a)!.localeCompare(dueOf(b)!))
  const events = data.events.filter((e) => new Date(e.start) >= now && eventInProject(e, p, ids))
  const next: SituationItem[] = [
    ...open.filter((t) => !late.includes(t) && dueOf(t)).map((t) => ({ kind: 'task' as const, id: t.id, title: t.title, at: dueOf(t) })),
    ...events.map((e) => ({ kind: 'event' as const, id: e.id, title: e.title, at: e.start, detail: e.location })),
  ].sort((a, b) => a.at!.localeCompare(b.at!)).slice(0, 5)
  // Rien de daté : la tâche la plus importante reste « la suite »
  if (!next.length) {
    const top = [...open].filter((t) => !waiting.includes(t)).sort((a, b) => b.importance + b.urgency - a.importance - a.urgency)[0]
    if (top) next.push({ kind: 'task', id: top.id, title: top.title })
  }
  const since = new Date(now.getTime() - 14 * 864e5).toISOString()
  const docs = notes.filter((n) => n.attachmentIds.length > 0)
  const moves: SituationItem[] = [
    ...done.filter((t) => t.completedAt).map((t) => ({ kind: 'task' as const, id: t.id, title: t.title, at: t.completedAt, detail: 'faite' })),
    ...notes.map((n) => ({ kind: 'note' as const, id: n.id, title: n.title || n.body.split('\n')[0].slice(0, 60) || 'Note', at: n.updatedAt, detail: n.attachmentIds.length ? 'document' : 'note' })),
  ].sort((a, b) => b.at!.localeCompare(a.at!))
  const recent = moves.filter((m) => m.at! >= since).slice(0, 5)
  const stage = (p.stages ?? []).find((s) => s.start && s.end && new Date(s.start) <= now && new Date(s.end) >= now)?.name

  const alerts: string[] = []
  if (late.length) alerts.push(`${late.length} échéance${late.length > 1 ? 's' : ''} dépassée${late.length > 1 ? 's' : ''}`)
  if (p.targetDate && p.status !== 'done') {
    const left = differenceInCalendarDays(new Date(p.targetDate), now)
    if (left >= 0 && left <= 7 && open.length >= 3) alerts.push(`Fin dans ${left} jour${left > 1 ? 's' : ''} et encore ${open.length} tâches ouvertes`)
  }
  const lastMove = moves[0]?.at
  if (open.length && p.status === 'active' && (!lastMove || differenceInCalendarDays(now, new Date(lastMove)) >= 14) && differenceInCalendarDays(now, new Date(p.createdAt)) >= 14) {
    alerts.push(lastMove ? `Rien n’a bougé depuis ${differenceInCalendarDays(now, new Date(lastMove))} jours` : 'Rien n’a encore bougé')
  }
  return { progress: { done: done.length, total: plain.length }, stage, late, next, waiting, recent, docs, alerts, lastMove }
}

const when = (iso: string, now: Date) => {
  const d = new Date(iso)
  const n = differenceInCalendarDays(d, now)
  const day = n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : n === -1 ? 'hier' : n > 1 && n < 7 ? format(d, 'EEEE', { locale: fr }) : format(d, 'EEE d MMM', { locale: fr })
  return d.getHours() || d.getMinutes() ? `${day} ${format(d, "H'h'mm").replace(/h00$/, 'h')}` : day
}

/** « où en est X ? » en 2 à 4 phrases : avancement, retard, prochaine étape, attente, documents. */
export function describeSituation(p: Project, s: Situation, now: Date = new Date()): string {
  const parts: string[] = []
  const head = `${p.emoji ? `${p.emoji} ` : ''}${p.name}`
  const prog = s.progress.total ? `${s.progress.done}/${s.progress.total} tâches faites` : 'pas encore de tâche'
  parts.push(`${head} : ${prog}${s.stage ? `, étape en cours ${s.stage}` : ''}${p.targetDate ? `, fin ${when(p.targetDate, now)}` : ''}.`)
  if (s.late.length) parts.push(`En retard : ${s.late.slice(0, 2).map((t) => `« ${t.title} »`).join(', ')}${s.late.length > 2 ? ` et ${s.late.length - 2} autre${s.late.length > 3 ? 's' : ''}` : ''}.`)
  const n = s.next[0]
  if (n) parts.push(`Ensuite : ${n.kind === 'event' ? '📅 ' : ''}« ${n.title} »${n.at ? ` ${when(n.at, now)}` : ''}.`)
  else if (!s.late.length) parts.push('Plus rien à faire dessus.')
  if (s.waiting.length) parts.push(`En attente : ${s.waiting.slice(0, 2).map((t) => `« ${t.title} »`).join(', ')}.`)
  if (s.docs.length) parts.push(`${s.docs.length} document${s.docs.length > 1 ? 's' : ''} rangé${s.docs.length > 1 ? 's' : ''} (billets, factures…).`)
  return parts.join(' ')
}
