/**
 * Page projet vivante (V0.53) : ce qui compte maintenant d'abord, le reste derrière.
 *
 * Le haut de page (« présentation ») suit le contenu du projet et le moment :
 * - day : la journée heure par heure (voyage en cours, ou rendez-vous du projet aujourd'hui) ;
 * - ready : ce qu'il manque avant le départ ou l'échéance ;
 * - build : l'étape en cours et la prochaine chose utile ;
 * - thread : un fil sans fin, reprendre où on en était ;
 * - idea : ce qui est gardé, et ce qui manque pour en faire un projet.
 *
 * Tout est calculé sur l'iPhone par des règles : sans IA, hors ligne, à 0 €.
 */
import { addDays, differenceInCalendarDays, format, isSameDay, startOfWeek } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { List, ListItem, Note, Project, ProjectBlock, ProjectLook, ProjectStage, Task, ThreadSession } from '../db/types'
import { compareTasks } from './rules/matrix'
import { agendaOfDay, type CalEvent } from './rules/dashboard'
import { eventInProject, isWaitingTask } from './situation'
import { PROGRAM_PREFIX } from './program'
import { abroad, countriesIn, projectCountries } from './countries'
import type { TripRecord } from './tripImport'
import type { DocEntry } from './docs'

export interface PageDoc { id: string; title: string; line?: string; badge?: DocEntry['badge'] }

export interface PageData {
  project: Project
  /** Tâches et fils du projet, faits compris. */
  tasks: Task[]
  /** Toutes les tâches ouvertes du Cockpit : elles occupent aussi la journée. */
  allTasks: Task[]
  notes: Note[]
  lists: List[]
  items: ListItem[]
  /** Agenda complet, programme du voyage compris. */
  events: CalEvent[]
  trip?: TripRecord
  sessions: ThreadSession[]
  docs: PageDoc[]
  /** Images gardées dans les notes et les listes du projet, les plus récentes d'abord. */
  images: string[]
  /** Ce qui parle d'un autre pays que celui du projet (voir splitAbroad). */
  elsewhere?: Elsewhere[]
}

export const LOOKS: Array<{ id: ProjectLook; name: string; what: string }> = [
  { id: 'day', name: 'Au jour le jour', what: 'La journée heure par heure et tes créneaux libres' },
  { id: 'ready', name: 'Préparatifs', what: 'Ce qu’il manque, par date limite' },
  { id: 'build', name: 'Chantier', what: 'L’étape en cours et la prochaine chose utile' },
  { id: 'thread', name: 'Fil continu', what: 'Reprendre où tu en étais, à ton rythme' },
  { id: 'idea', name: 'Collection', what: 'Ce que tu as gardé, et par quoi commencer' },
]
export const lookName = (l: ProjectLook) => LOOKS.find((x) => x.id === l)!.name

export const BLOCK_NAME: Record<ProjectBlock, string> = {
  stages: 'Étapes', todo: 'À faire', waiting: 'En attente', rhythm: 'Ton rythme', threads: 'Fils continus', book: 'Carnet', lists: 'Listes', docs: 'Documents', notes: 'Notes',
}
/** Ordre des blocs sous le haut de page, selon la présentation. */
const ORDER: Record<ProjectLook, ProjectBlock[]> = {
  day: ['stages', 'todo', 'book', 'docs', 'lists', 'waiting', 'notes', 'threads', 'rhythm'],
  ready: ['waiting', 'lists', 'todo', 'stages', 'docs', 'book', 'notes', 'threads', 'rhythm'],
  build: ['waiting', 'todo', 'notes', 'book', 'lists', 'docs', 'stages', 'threads', 'rhythm'],
  thread: ['rhythm', 'threads', 'lists', 'todo', 'notes', 'book', 'docs', 'waiting', 'stages'],
  idea: ['lists', 'book', 'docs', 'todo', 'notes', 'waiting', 'stages', 'threads', 'rhythm'],
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`
const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const at = (iso: string) => new Date(iso)
export const dueOf = (t: Task) => t.hardDeadline ?? t.dueAt ?? t.windowEnd
export const isOpen = (t: Task) => t.status === 'active' || t.status === 'drift'
export const openTasks = (d: PageData) => d.tasks.filter((t) => t.kind === 'task' && isOpen(t)).sort(compareTasks)
export const openThreads = (d: PageData) => d.tasks.filter((t) => t.kind === 'thread' && isOpen(t)).sort((a, b) => (b.lastSessionAt ?? b.updatedAt).localeCompare(a.lastSessionAt ?? a.updatedAt))
export const waitingTasks = (d: PageData) => openTasks(d).filter(isWaitingTask)
/** Ce qui dépend de toi. */
export const doable = (d: PageData) => openTasks(d).filter((t) => !isWaitingTask(t))

/** Début et fin : ceux du projet, sinon ceux du voyage. */
export function spanOf(d: PageData): { start?: Date; end?: Date } {
  const day = (s?: string) => (s ? new Date(`${s}T00:00`) : undefined)
  return { start: d.project.startDate ? at(d.project.startDate) : day(d.trip?.start), end: d.project.targetDate ? at(d.project.targetDate) : day(d.trip?.end) }
}

export function projectEvents(d: PageData): CalEvent[] {
  const ids = new Set(d.tasks.map((t) => t.id))
  return d.events.filter((e) => (d.trip && e.id.startsWith(`${PROGRAM_PREFIX}${d.trip.key}:`)) || eventInProject(e, d.project, ids))
}
const onDay = (e: CalEvent, day: Date) => isSameDay(at(e.start), day) || (at(e.start) < day && at(e.end) > day)

// ─── La présentation ────────────────────────────────────────────────────────

/** La présentation qui convient le mieux, et pourquoi. */
export function autoLook(d: PageData, now: Date): { look: ProjectLook; why: string } {
  const { project: p } = d
  if (p.status === 'idea') return { look: 'idea', why: 'c’est encore une idée' }
  if (p.status === 'done') return { look: 'idea', why: 'le projet est terminé, il reste ce que tu as gardé' }
  const { start, end } = spanOf(d)
  const today = ymd(now)
  const started = !start || ymd(start) <= today
  const running = started && !!end && today <= ymd(end)
  if (d.trip?.start && d.trip.end && d.trip.start <= today && today <= d.trip.end) return { look: 'day', why: 'ton voyage est en cours' }
  if (running && projectEvents(d).some((e) => !e.allDay && onDay(e, now))) return { look: 'day', why: 'tu as des rendez-vous de ce projet aujourd’hui' }
  const tasks = openTasks(d)
  const threads = openThreads(d)
  if (start && !started) return { look: 'ready', why: `ça commence dans ${plural(differenceInCalendarDays(start, now), 'jour')}` }
  if (end && today <= ymd(end) && differenceInCalendarDays(end, now) <= 14 && tasks.length) return { look: 'ready', why: 'la date de fin approche' }
  if (tasks.filter((t) => { const n = t.hardDeadline ? daysLeft(t, now) : undefined; return n !== undefined && n >= 0 && n <= SOON }).length >= 2) return { look: 'ready', why: 'plusieurs dates limites approchent' }
  if (threads.length && threads.length >= tasks.length) return { look: 'thread', why: 'il avance par séances, sans date de fin' }
  if (tasks.length || p.stages?.length) return { look: 'build', why: 'il avance par tâches et par étapes' }
  if (threads.length) return { look: 'thread', why: 'il avance par séances' }
  return { look: 'idea', why: 'il garde des notes et des listes, sans rien à faire' }
}
export const lookOf = (d: PageData, now: Date): ProjectLook => d.project.look ?? autoLook(d, now).look

// ─── La journée ─────────────────────────────────────────────────────────────

export type DayRow =
  | { kind: 'item'; id: string; title: string; sub?: string; start: Date; end: Date; past: boolean; current: boolean; taskId?: string; program?: boolean }
  | { kind: 'now'; start: Date }
  | { kind: 'free'; start: Date; end: Date; task?: Task }

/** « Voyage Finlande · Cours de cuisine » → « Cours de cuisine » : sur sa propre page, le nom du projet est de trop. */
const ownTitle = (title: string, project: string) => (title.toLowerCase().startsWith(project.toLowerCase()) ? title.slice(project.length).replace(/^\s*[·:,–-]\s*/, '') || title : title)

/** La journée : rendez-vous, programme et tâches calées, puis les vrais créneaux libres avec une tâche qui y tient. */
export function dayRows(d: PageData, now: Date): DayRow[] {
  const a = agendaOfDay(d.allTasks, now, { events: d.events, slotMin: 45, endHour: 21 })
  const rows: DayRow[] = a.items.map((i) => ({
    kind: 'item', id: i.id, title: ownTitle(i.title, d.project.name), start: i.start, end: i.end, past: i.end <= now, current: i.start <= now && now < i.end,
    ...(i.kind === 'event' ? { sub: i.where, program: !!i.program } : { sub: i.kind === 'deadline' ? 'date limite' : undefined, taskId: i.id }),
  }))
  const placed = new Set(rows.flatMap((r) => (r.kind === 'item' && r.taskId ? [r.taskId] : [])))
  const waiting = doable(d).filter((t) => !placed.has(t.id))
  for (const f of a.free) {
    // La première tâche du projet qui tient dans le créneau, avec un peu de marge
    const i = waiting.findIndex((t) => (t.durationMin ?? 30) <= f.minutes - 15)
    rows.push({ kind: 'free', start: f.start, end: f.end, ...(i >= 0 ? { task: waiting.splice(i, 1)[0] } : {}) })
  }
  rows.sort((x, y) => x.start.getTime() - y.start.getTime())
  if (!rows.some((r) => r.kind === 'item')) return rows
  const n = rows.findIndex((r) => r.kind === 'free' || !(r as { past?: boolean }).past)
  rows.splice(n < 0 ? rows.length : n, 0, { kind: 'now', start: now })
  return rows
}

export interface DayInfo { title?: string; sleep?: string; tomorrow?: string }
export function dayInfo(d: PageData, now: Date): DayInfo {
  const of = (x: Date) => d.trip?.days?.find((y) => y.date === ymd(x))
  return { title: of(now)?.title, sleep: of(now)?.sleep, tomorrow: of(addDays(now, 1))?.title }
}

// ─── Les étapes ─────────────────────────────────────────────────────────────

export interface Step extends ProjectStage { state: 'done' | 'now' | 'next' }
const SHORT = 86_400_000

/** Les étapes du projet, ou, sans étape, les lieux successifs du voyage. */
export function stepsOf(d: PageData, now: Date): Step[] {
  let raw: ProjectStage[] = d.project.stages ?? []
  if (!raw.length && d.trip?.days?.length) {
    raw = []
    const home = projectCountries(d.project)
    for (const day of [...d.trip.days].sort((a, b) => a.date.localeCompare(b.date))) {
      // « Tafraout (Maroc) » dans un projet Finlande : le trajet dit simplement « Maroc »
      const place = abroad(day.sleep ?? day.place ?? '', home) ?? day.place?.replace(/\s*\(.*$/, '').trim()
      if (!place) continue
      const iso = new Date(`${day.date}T00:00`).toISOString()
      const last = raw.at(-1)
      if (last?.name === place) last.end = iso
      else raw.push({ id: `trip-${day.date}`, name: place, start: iso, end: iso })
    }
    if (raw.length < 2) return []
  }
  if (raw.some((s) => s.start)) {
    return raw.map((s) => {
      const from = s.start ? at(s.start) : undefined
      const to = s.end ?? s.start ? new Date(new Date(ymd(at((s.end ?? s.start)!)) + 'T00:00').getTime() + SHORT) : undefined
      return { ...s, state: to && to <= now ? 'done' : from && ymd(from) <= ymd(now) ? 'now' : 'next' }
    })
  }
  // Sans dates : une étape est finie quand toutes ses tâches le sont ; la première qui ne l'est pas est en cours
  let current = false
  return raw.map((s) => {
    const mine = d.tasks.filter((t) => t.stageId === s.id && t.kind === 'task')
    if (!current && mine.length && mine.every((t) => t.status === 'done')) return { ...s, state: 'done' }
    if (current) return { ...s, state: 'next' }
    current = true
    return { ...s, state: 'now' }
  })
}
export const currentStep = (d: PageData, now: Date) => stepsOf(d, now).find((s) => s.state === 'now')

// ─── Chantier, préparatifs, fil, idée ───────────────────────────────────────

/** La prochaine chose utile : d'abord dans l'étape en cours. */
export function nextUseful(d: PageData, now: Date, skip = 0): Task | undefined {
  const step = currentStep(d, now)
  const all = doable(d)
  const sorted = step ? [...all.filter((t) => t.stageId === step.id), ...all.filter((t) => t.stageId !== step.id)] : all
  return sorted.length ? sorted[skip % sorted.length] : undefined
}

/** Ce qu'il manque avant le début (ou la fin), les dates limites d'abord. */
export function missing(d: PageData): Task[] {
  const far = '9999'
  return doable(d).sort((a, b) => (dueOf(a) ?? far).localeCompare(dueOf(b) ?? far) || compareTasks(a, b))
}
export function progress(d: PageData): { done: number; total: number } {
  const all = d.tasks.filter((t) => t.kind === 'task' && t.status !== 'ghost')
  return { done: all.filter((t) => t.status === 'done').length, total: all.length }
}

/** « Au plus tard vendredi », « mardi 5 janv. » ; une date passée reste neutre : on reporte sans culpabilité. */
export function dueLine(t: Task, now: Date): string | undefined {
  const iso = dueOf(t)
  if (!iso) return undefined
  const date = at(iso)
  const n = differenceInCalendarDays(date, now)
  const day = n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : n === -1 ? 'hier' : n > 1 && n < 7 ? format(date, 'EEEE', { locale: fr }) : format(date, 'EEE d MMM', { locale: fr })
  if (n < 0) return `prévu ${n === -1 ? day : `le ${format(date, 'd MMM', { locale: fr })}`}`
  return t.hardDeadline ? `au plus tard ${day}` : day
}
export const daysLeft = (t: Task, now: Date) => { const iso = dueOf(t); return iso ? differenceInCalendarDays(at(iso), now) : undefined }

/** Séances par semaine, de la plus ancienne à celle en cours. */
export function rhythm(d: PageData, now: Date, weeks = 6): number[] {
  const first = startOfWeek(addDays(now, -7 * (weeks - 1)), { weekStartsOn: 1 })
  const out = Array.from({ length: weeks }, () => 0)
  for (const s of d.sessions) {
    const w = Math.floor(differenceInCalendarDays(at(s.at), first) / 7)
    if (w >= 0 && w < weeks) out[w]++
  }
  return out
}
export const lastSession = (d: PageData) => d.sessions.map((s) => s.at).sort().at(-1)

export interface Kept { type: 'item' | 'note' | 'doc'; id: string; title: string; sub: string; listId?: string }
/** Ce que le projet garde, le plus récent d'abord. */
export function keptThings(d: PageData): Kept[] {
  const listName = new Map(d.lists.map((l) => [l.id, l.name]))
  const rows = [
    ...d.items.filter((i) => !i.done).map((i) => ({ at: i.createdAt, k: { type: 'item', id: i.id, listId: i.listId, title: i.text, sub: listName.get(i.listId) ?? 'Liste' } as Kept })),
    ...d.notes.filter((n) => !n.notebook).map((n) => ({ at: n.updatedAt, k: { type: 'note', id: n.id, title: n.title || n.body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80) || 'Sans titre', sub: 'Note' } as Kept })),
  ]
  return rows.sort((a, b) => b.at.localeCompare(a.at)).map((x) => x.k)
}

// ─── Les blocs ──────────────────────────────────────────────────────────────

export function hasBlock(b: ProjectBlock, d: PageData, look: ProjectLook, now: Date): boolean {
  const n = doable(d).length
  switch (b) {
    case 'stages': return look !== 'build' && stepsOf(d, now).length > 0
    // Déjà montré en haut : le bloc n'apparaît que s'il en reste
    case 'todo': return look === 'ready' ? n > READY_MAX || progress(d).done > 0 : look === 'build' ? n > 1 || progress(d).done > 0 : n > 0 || progress(d).done > 0
    case 'waiting': return waitingTasks(d).length > 0
    case 'rhythm': return d.sessions.length > 0
    case 'threads': return openThreads(d).length > (look === 'thread' ? 1 : 0)
    case 'book': return d.notes.some((x) => x.notebook)
    case 'lists': return d.lists.length > 0
    case 'docs': return d.docs.length > 0
    // Une idée montre déjà ses trois dernières choses en haut
    case 'notes': return d.notes.some((x) => !x.notebook) && !(look === 'idea' && keptThings(d).length <= 3)
  }
}
/** Nombre de choses manquantes montrées dans le haut « Préparatifs ». */
export const READY_MAX = 4

export function blocksOf(d: PageData, look: ProjectLook, now: Date): ProjectBlock[] {
  const pinned = d.project.pinnedBlocks ?? []
  const hidden = new Set(d.project.hiddenBlocks ?? [])
  return [...pinned, ...ORDER[look].filter((b) => !pinned.includes(b))].filter((b) => !hidden.has(b) && hasBlock(b, d, look, now))
}

export type AddKind = 'task' | 'stage' | 'note' | 'list' | 'doc' | 'date'
/** Ce que le projet n'a pas encore : un petit bouton « + » chacun, au lieu d'une section vide. */
export function emptyAdds(d: PageData): AddKind[] {
  const { start, end } = spanOf(d)
  return [
    ...(d.project.stages?.length || d.trip?.days?.length ? [] : ['stage' as const]), ...(d.notes.length ? [] : ['note' as const]), ...(d.lists.length ? [] : ['list' as const]),
    ...(d.docs.length ? [] : ['doc' as const]), ...(start || end ? [] : ['date' as const]),
  ]
}

// ─── Les phrases ────────────────────────────────────────────────────────────

const hm = (x: Date) => format(x, "H' h 'mm").replace(/ 00$/, '')

/** La ligne sous le nom du projet. */
export function headline(d: PageData, look: ProjectLook, now: Date): string {
  const { start, end } = spanOf(d)
  if (d.project.status === 'done') return 'Projet terminé'
  if (d.project.status === 'paused') return 'En pause'
  if (start && ymd(start) > ymd(now)) { const n = differenceInCalendarDays(start, now); return n === 1 ? 'Ça commence demain' : `Ça commence dans ${n} jours` }
  if (look === 'idea') { const n = keptThings(d).length + d.docs.length; const what = n ? plural(n, 'chose gardée', 'choses gardées') : 'Rien pour l’instant'; return d.project.status === 'idea' && n ? `Une idée, ${what}` : what }
  if (look === 'thread') { const l = lastSession(d); if (l) { const n = differenceInCalendarDays(now, at(l)); return `Dernière séance ${n <= 0 ? 'aujourd’hui' : n === 1 ? 'hier' : `il y a ${n} jours`}` } return 'Un fil sans fin, à ton rythme' }
  if (start && end && ymd(now) <= ymd(end)) {
    const step = currentStep(d, now)
    return `Jour ${differenceInCalendarDays(now, start) + 1} sur ${differenceInCalendarDays(end, start) + 1}${step ? `, ${step.name}` : ''}`
  }
  if (end && ymd(now) <= ymd(end)) { const n = differenceInCalendarDays(end, now); return n === 0 ? 'Se termine aujourd’hui' : `Encore ${plural(n, 'jour')}` }
  const week = d.tasks.filter((t) => t.status === 'done' && t.completedAt && differenceInCalendarDays(now, at(t.completedAt)) < 7).length
  if (week) return `Ça avance : ${plural(week, 'chose finie', 'choses finies')} cette semaine`
  const n = openTasks(d).length
  return n ? `${plural(n, 'chose')} à faire` : 'Rien à faire pour l’instant'
}

/** Ce qui compte maintenant, en deux lignes (accueil des projets). */
export function nowLine(d: PageData, look: ProjectLook, now: Date): { title: string; detail?: string } {
  const n = doable(d).length
  const wait = waitingTasks(d).length
  const waitText = wait ? plural(wait, 'réponse attendue', 'réponses attendues') : undefined
  if (d.project.status === 'done') return { title: 'Terminé' }
  if (look === 'day') {
    const rows = dayRows(d, now)
    const cur = rows.find((r) => r.kind === 'item' && r.current)
    const next = rows.find((r) => r.kind === 'item' && r.start > now)
    const r = (cur ?? next) as Extract<DayRow, { kind: 'item' }> | undefined
    const info = dayInfo(d, now)
    const todo = n ? `${plural(n, 'chose')} à régler` : undefined
    if (r) return { title: cur ? `En ce moment : ${r.title}` : `${hm(r.start)}, ${r.title}`, detail: [cur && next ? `puis ${hm(next.start)}, ${(next as typeof r).title}` : undefined, todo].filter(Boolean).join(' · ') || undefined }
    return { title: info.tomorrow ? `Demain : ${info.tomorrow}` : info.title ?? 'Journée libre', detail: todo }
  }
  if (look === 'ready') { const m = missing(d)[0]; return m ? { title: `Il manque ${plural(n, 'chose')}`, detail: [m.title, dueLine(m, now)].filter(Boolean).join(', ') } : { title: 'Tout est prêt', detail: waitText } }
  if (look === 'thread') { const t = openThreads(d)[0]; return { title: t ? `Reprendre : ${t.title}` : headline(d, look, now), detail: t ? headline(d, look, now) : undefined } }
  if (look === 'build') { const t = nextUseful(d, now); return t ? { title: `À suivre : ${t.title}`, detail: waitText } : { title: waitText ?? headline(d, look, now) } }
  return { title: headline(d, 'idea', now) }
}

// ─── L'accueil des projets ──────────────────────────────────────────────────

/** now : une date approche ou c'est en cours ; going : des choses à faire, rien d'urgent ; kept : rien à faire. */
export type Tier = 'now' | 'going' | 'kept'
export interface Attention { tier: Tier; score: number; /** Pourquoi il est là, en quelques mots. */ why?: string; /** La chose datée qui presse, quand c'est elle qui décide. */ about?: string }
/** Jusqu'où une date compte comme proche. */
const SOON = 7, START_SOON = 14

/**
 * Ce que le projet demande maintenant. Seules les dates et le travail fait comptent : ranger une note ou un réel
 * dans « Loisir » ne le fait pas remonter (V0.53 le faisait).
 */
export function attention(d: PageData, now: Date): Attention {
  const { project: p } = d
  const found: Array<{ score: number; why: string; about?: string }> = []
  const { start, end } = spanOf(d)
  const today = ymd(now)
  if (p.pinned) found.push({ score: 5000, why: 'Épinglé par toi' })
  const over = p.status === 'done' || p.status === 'paused'
  if (!over) {
    const trip = d.trip?.start && d.trip.end && d.trip.start <= today && today <= d.trip.end
    if (trip) {
      const from = new Date(`${d.trip!.start}T00:00`), to = new Date(`${d.trip!.end}T00:00`)
      found.push({ score: 1000, why: `Voyage en cours, jour ${differenceInCalendarDays(now, from) + 1} sur ${differenceInCalendarDays(to, from) + 1}` })
    }
    const running = (!start || ymd(start) <= today) && !!end && today <= ymd(end)
    if (running && projectEvents(d).some((e) => !e.allDay && onDay(e, now) && at(e.end) > now)) found.push({ score: 900, why: 'Rendez-vous aujourd’hui' })
    if (start && ymd(start) > today) { const n = differenceInCalendarDays(start, now); if (n <= START_SOON) found.push({ score: 700 - 20 * n, why: n === 1 ? 'Commence demain' : `Commence dans ${n} jours` }) }
    if (end && today <= ymd(end) && !trip && openTasks(d).length) { const n = differenceInCalendarDays(end, now); if (n <= START_SOON) found.push({ score: 600 - 20 * n, why: n === 0 ? 'Se termine aujourd’hui' : n === 1 ? 'Se termine demain' : `Se termine dans ${n} jours` }) }
    // La tâche datée la plus pressante, celles mises à part comprises ; une date oubliée depuis plus de 3 jours ne presse plus
    for (const t of [...openTasks(d), ...(d.elsewhere ?? []).flatMap((x) => x.tasks.filter((y) => y.kind === 'task' && isOpen(y)))]) {
      const n = daysLeft(t, now)
      if (n === undefined || n > SOON || n < -3) continue
      found.push({ score: (n < 0 ? 450 : 750 - 50 * n) + (t.hardDeadline ? 100 : 0) + 10 * t.importance, about: t.title, why: n < 0 ? 'Une date vient de passer' : t.hardDeadline ? `À faire ${n === 0 ? 'aujourd’hui' : n === 1 ? 'd’ici demain' : `avant ${format(at(dueOf(t)!), 'EEEE', { locale: fr })}`}` : `Prévu ${dueLine(t, now)}` })
    }
  }
  const best = found.sort((a, b) => b.score - a.score)[0]
  if (best) return { tier: 'now', ...best }
  const worked = [...d.tasks.flatMap((t) => (t.completedAt ? [t.completedAt] : [])), ...d.sessions.map((s) => s.at)].sort().at(-1)
  const idle = worked ? Math.max(0, differenceInCalendarDays(now, at(worked))) : 60
  const open = openTasks(d)
  const score = Math.max(0, 60 - idle) + 10 * Math.max(0, ...open.map((t) => t.importance)) + Math.min(9, open.length)
  return { tier: p.status !== 'idea' && (open.length || openThreads(d).length || p.stages?.length) ? 'going' : 'kept', score }
}

// ─── Ce qui concerne un autre pays ──────────────────────────────────────────

/** Éléments du projet qui parlent d'un autre pays que le sien : montrés à part, jamais cachés. */
export interface Elsewhere { country: string; tasks: Task[]; notes: Note[]; lists: List[] }

export function splitAbroad(d: PageData): PageData {
  const home = projectCountries(d.project)
  if (!home.length) return d
  const out = new Map<string, Elsewhere>()
  const box = (c: string) => out.get(c) ?? out.set(c, { country: c, tasks: [], notes: [], lists: [] }).get(c)!
  // Le titre décide ; une note sans pays dans son titre est jugée sur son texte
  const tasks = d.tasks.filter((t) => { const c = abroad(t.title, home); if (c) box(c).tasks.push(t); return !c })
  const notes = d.notes.filter((n) => { const c = n.notebook ? undefined : abroad(countriesIn(n.title).length ? n.title : n.body.slice(0, 3000), home); if (c) box(c).notes.push(n); return !c })
  const lists = d.lists.filter((l) => { const c = abroad(l.name, home); if (c) box(c).lists.push(l); return !c })
  if (!out.size) return d
  const kept = new Set(lists.map((l) => l.id))
  return { ...d, tasks, notes, lists, items: d.items.filter((i) => kept.has(i.listId)), elsewhere: [...out.values()] }
}
/** Mis à part, mais avec une date proche : à montrer tout de suite sous le haut de page. */
export const abroadSoon = (d: PageData, now: Date): boolean => (d.elsewhere ?? []).some((x) => x.tasks.some((t) => { const n = isOpen(t) ? daysLeft(t, now) : undefined; return n !== undefined && n <= SOON }))
