/**
 * Situations suivies (V0.33) : « où en est X ? » pour un projet (voyage, déménagement, dossier…).
 *
 * L'état se calcule à la demande à partir de ce que le Cockpit sait déjà : tâches (faites, en retard, à venir,
 * en attente d'un tiers), événements du Calendrier liés, notes et documents (billets, factures rangés depuis
 * les e-mails), étape en cours et date de fin. Toujours à jour, sans IA, à 0 €.
 */
import { differenceInCalendarDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { stripAccents } from '../lib/text'

/** Un événement du Calendrier, venu de l'iPhone ou créé par Jarvis. */
export interface SituationEvent { id: string; title: string; start: string; allDay?: boolean; location?: string; notes?: string; taskIds?: string[] }

export interface SituationItem { kind: 'task' | 'event' | 'note'; id: string; title: string; at?: string; detail?: string; allDay?: boolean }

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
  /** V0.34 : ce dernier mouvement, pour le dire (« Réserver l'hôtel », faite le 10 déc.). */
  last?: SituationItem
  /** V0.34 : le reste à faire, sans date, par importance (ce qui n'est ni en retard, ni à venir, ni en attente). */
  rest: Task[]
  /** V0.34 : les listes du projet (recommandations, bagages…) et ce qu'il y reste. */
  lists: Array<{ id: string; name: string; open: number; total: number }>
  /** V0.34 : la date de fin est passée alors que le projet est encore actif. */
  ended?: boolean
  /** V0.34.1 : dernier rendez-vous prévu après la date de fin : la fin à proposer (« repousser au 24 déc. »). */
  suggestEnd?: string
}

/** V0.36 : tâche « en attente » (de quelqu'un d'autre) : par son titre ou le tag #attente ; V0.49 : ou délégation suivie. Partagé avec le widget. */
export const isWaitingTask = (t: Pick<Task, 'title' | 'tags'> & { waitingOn?: Task['waitingOn'] }) => Boolean(t.waitingOn) || WAITING.test(t.title) || t.tags.some((x) => /^(attente|waiting)$/i.test(x))
const WAITING = /^(attendre|relancer|en attente|attente d[eu']|recevoir)\b|\b(en attente|attendre la r[ée]ponse|attendre le retour)\b/i
const fold = (t: string) => stripAccents(t.toLowerCase())
const dueOf = (t: Task) => t.hardDeadline ?? t.dueAt
const STOP = new Set(['projet', 'voyage', 'dossier', 'pour', 'avec', 'dans', 'mon', 'mes', 'les', 'des', 'une'])

/** Mots qui désignent le projet dans un titre d'événement (« Finlande », « Lille », étapes). */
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

export function situationOf(p: Project, data: { tasks: Task[]; notes: Note[]; events: SituationEvent[]; lists?: List[]; listItems?: ListItem[] }, now: Date = new Date()): Situation {
  const tasks = data.tasks.filter((t) => t.projectId === p.id && !t.deletedAt)
  const notes = data.notes.filter((n) => n.projectId === p.id && !n.deletedAt)
  const ids = new Set(tasks.map((t) => t.id))
  const open = tasks.filter((t) => t.status === 'active' || t.status === 'drift')
  const plain = tasks.filter((t) => t.kind === 'task')
  const done = plain.filter((t) => t.status === 'done')
  const waiting = open.filter(isWaitingTask)
  const late = open.filter((t) => !waiting.includes(t) && dueOf(t) && new Date(dueOf(t)!) < now)
    .sort((a, b) => dueOf(a)!.localeCompare(dueOf(b)!))
  // Un même rendez-vous peut venir deux fois (iPhone + brouillon de Jarvis) : un seul par titre et par jour
  const seen = new Set<string>()
  const events = data.events.filter((e) => new Date(e.start) >= now && eventInProject(e, p, ids))
    .sort((a, b) => a.start.localeCompare(b.start))
    .filter((e) => { const k = `${fold(e.title).replace(/[^a-z0-9]/g, '')}|${e.start.slice(0, 10)}`; if (seen.has(k)) return false; seen.add(k); return true })
  const next: SituationItem[] = [
    ...open.filter((t) => !late.includes(t) && dueOf(t)).map((t) => ({ kind: 'task' as const, id: t.id, title: t.title, at: dueOf(t) })),
    ...events.map((e) => ({ kind: 'event' as const, id: e.id, title: e.title, at: e.start, detail: e.location, allDay: e.allDay })),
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

  const shown = new Set(next.slice(0, 3).map((x) => x.id))
  const rest = open.filter((t) => !late.includes(t) && !waiting.includes(t) && !shown.has(t.id))
    .sort((a, b) => b.importance + b.urgency - a.importance - a.urgency)
  const lists = (data.lists ?? []).filter((l) => l.projectId === p.id && !l.deletedAt).map((l) => {
    const items = (data.listItems ?? []).filter((i) => i.listId === l.id && !i.deletedAt)
    return { id: l.id, name: l.name, open: items.filter((i) => !i.done).length, total: items.length }
  })

  const alerts: string[] = []
  if (late.length) alerts.push(`${late.length} échéance${late.length > 1 ? 's' : ''} dépassée${late.length > 1 ? 's' : ''}`)
  let ended = false
  let suggestEnd: string | undefined
  if (p.targetDate && p.status !== 'done') {
    const left = differenceInCalendarDays(new Date(p.targetDate), now)
    if (left < 0) {
      ended = true
      const lastEvent = events.at(-1)?.start
      if (lastEvent) {
        suggestEnd = lastEvent
        alerts.push(`La date de fin (${format(new Date(p.targetDate), 'd MMM', { locale: fr })}) est passée mais des rendez-vous suivent jusqu’au ${format(new Date(lastEvent), 'd MMM', { locale: fr })} : repousse la fin`)
      } else alerts.push(open.length ? `Date de fin passée et encore ${open.length} tâche${open.length > 1 ? 's' : ''} ouverte${open.length > 1 ? 's' : ''} : repousse la fin ou termine le projet` : 'Date de fin passée : termine le projet ou repousse la fin')
    } else if (left <= 7 && open.length >= 3) alerts.push(`Fin dans ${left} jour${left > 1 ? 's' : ''} et encore ${open.length} tâches ouvertes`)
  }
  const lastMove = moves[0]?.at
  if (open.length && p.status === 'active' && (!lastMove || differenceInCalendarDays(now, new Date(lastMove)) >= 14) && differenceInCalendarDays(now, new Date(p.createdAt)) >= 14) {
    alerts.push(lastMove ? `Rien n’a bougé depuis ${differenceInCalendarDays(now, new Date(lastMove))} jours` : 'Rien n’a encore bougé')
  }
  return { progress: { done: done.length, total: plain.length }, stage, late, next, waiting, recent, docs, alerts, lastMove, last: moves[0], rest, lists, ended, suggestEnd }
}

/** « demain 14h », « mardi », « dim. 20 déc. » ; `dayOnly` pour une date de fin ou un événement sur la journée. */
const when = (iso: string, now: Date, dayOnly = false) => {
  const d = new Date(iso)
  const n = differenceInCalendarDays(d, now)
  const day = n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : n === -1 ? 'hier' : n > 1 && n < 7 ? format(d, 'EEEE', { locale: fr }) : format(d, 'EEE d MMM', { locale: fr })
  return !dayOnly && (d.getHours() || d.getMinutes()) ? `${day} ${format(d, "H'h'mm").replace(/h00$/, 'h')}` : day
}
/** Un titre trop long (« Réserver le lac pour sam. 12 déc. dans une agence du village — Lac Inari… ») coupé au mot. */
const short = (t: string, max = 160) => (t.length <= max ? t : `${t.slice(0, max).replace(/[\s,;:—–-]+\S*$/, '')}…`)
const quote = (xs: Array<{ title: string }>, max: number) =>
  `${xs.slice(0, max).map((t) => `« ${short(t.title)} »`).join(', ')}${xs.length > max ? ` et ${xs.length - max} autre${xs.length - max > 1 ? 's' : ''}` : ''}`
/** Une phrase se termine par un seul point, même si elle finit par « déc. ». */
const sentence = (t: string) => (/[.!?…]$/.test(t) ? t : `${t}.`)

/**
 * « où en est X ? » en quelques phrases : avancement et fin, retard, les 3 prochains rendez-vous ou échéances,
 * le reste à faire, l'attente, le dernier mouvement, les listes et documents du projet.
 */
export function describeSituation(p: Project, s: Situation, now: Date = new Date()): string {
  const parts: string[] = []
  const head = `${p.emoji ? `${p.emoji} ` : ''}${p.name}`
  const prog = s.progress.total ? `${s.progress.done}/${s.progress.total} tâches faites` : 'pas encore de tâche'
  const end = p.targetDate ? (s.ended ? `, date de fin passée (${when(p.targetDate, now, true)})` : `, fin ${when(p.targetDate, now, true)}`) : ''
  parts.push(`${head} : ${prog}${s.stage ? `, étape en cours ${s.stage}` : ''}${end}`)
  if (s.late.length) parts.push(`En retard : ${quote(s.late, 2)}`)
  const next = s.next.slice(0, 3)
  // 📅 seulement si le titre n'a pas déjà son emoji (« 📍 Vanha Rauma »)
  if (next.length) parts.push(`Ensuite : ${next.map((n) => `${n.kind === 'event' && !/^\p{Extended_Pictographic}/u.test(n.title) ? '📅 ' : ''}« ${short(n.title)} »${n.at ? ` ${when(n.at, now, n.allDay)}` : ''}`).join(', ')}`)
  if (s.rest.length) parts.push(`Reste à faire : ${quote(s.rest, 3)}`)
  if (!next.length && !s.late.length && !s.rest.length) parts.push(s.waiting.length ? 'Rien d’autre à faire' : 'Plus rien à faire dessus')
  if (s.waiting.length) parts.push(`En attente : ${quote(s.waiting, 2)}`)
  if (s.last?.at) parts.push(`Dernier mouvement : « ${short(s.last.title)} »${s.last.detail === 'faite' ? ', faite' : s.last.detail === 'document' ? ', document ajouté' : ', note modifiée'} ${differenceInCalendarDays(now, new Date(s.last.at)) <= 1 ? when(s.last.at, now, true) : `le ${format(new Date(s.last.at), 'd MMM', { locale: fr })}`}`)
  const lists = s.lists.filter((l) => l.total)
  if (lists.length) parts.push(`Liste${lists.length > 1 ? 's' : ''} : ${lists.slice(0, 3).map((l) => `${l.name} (${l.open === l.total ? `${l.total} élément${l.total > 1 ? 's' : ''}` : `${l.open} sur ${l.total} à voir`})`).join(', ')}`)
  if (s.docs.length) parts.push(`${s.docs.length} document${s.docs.length > 1 ? 's' : ''} rangé${s.docs.length > 1 ? 's' : ''} (billets, factures…)`)
  return parts.map(sentence).join(' ')
}
