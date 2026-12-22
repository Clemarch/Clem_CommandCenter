/**
 * Tableau de bord (V0.5) : règles pures, testées, sans base de données.
 * Répond à « quoi faire, quoi dérape, où j'en suis » à partir des tâches, projets et suivis.
 */
import { addDays, differenceInCalendarDays, differenceInMinutes, endOfDay, format, isSameDay, startOfDay } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Project, Resolution, ResolutionEntry, Task, ThreadSession } from '../../db/types'
import { isCritical, pressure, sectionOf, threadIsDue } from './matrix'
import { taskHasClock } from './clock'
import { computeStreak, type StreakState } from './streak'
import { findDuplicates } from './duplicates'
import { goalProgress } from './goals'
import { blockingCount, depIndex, notActionable } from './deps'

export type DayPart = 'morning' | 'day' | 'evening'

/** Matin jusqu'à 11 h 59, journée jusqu'à 17 h 59, soir ensuite (et la nuit). */
export function dayPart(now: Date): DayPart {
  const h = now.getHours()
  if (h >= 4 && h < 12) return 'morning'
  if (h >= 12 && h < 18) return 'day'
  return 'evening'
}

const d = (iso?: string) => (iso ? new Date(iso) : undefined)
const open = (t: Task) => !t.deletedAt && t.status === 'active'

/** Score de priorité pour le focus : pression de la matrice + échéance proche + retard. */
export function focusScore(t: Task, now: Date): number {
  let s = pressure(t) + (isCritical(t) ? 6 : 0)
  const due = d(t.hardDeadline) ?? d(t.dueAt)
  if (due) {
    const days = differenceInCalendarDays(due, now)
    if (due < now) s += 4
    else if (days === 0) s += 3
    else if (days === 1) s += 1
  }
  if (t.hardDeadline && differenceInMinutes(new Date(t.hardDeadline), now) < 48 * 60) s += 3
  if (t.kind === 'thread') s = Math.min(s, 6) + 1
  return s
}

/** Trois choses, pas trente : les tâches qui comptent aujourd'hui (au plus un fil continu). */
export function focusOfDay(tasks: Task[], now: Date, n = 3): Task[] {
  const eod = endOfDay(now)
  // V0.22 : une tâche qui attend une autre, ou découpée en étapes, laisse la place
  const skip = notActionable(tasks)
  const idx = depIndex(tasks)
  const candidates = tasks.filter((t) => {
    if (skip.has(t.id)) return false
    // Critique (importance et urgence au max, ou « Immédiat » choisi) : toujours là, même reportée ou à la dérive
    if (!t.deletedAt && (t.status === 'active' || t.status === 'drift') && isCritical(t)) return true
    if (!open(t)) return false
    const due = d(t.dueAt)
    if (t.kind === 'thread') return threadIsDue(t, now) && (!due || due <= eod)
    if (due && due > eod) return Boolean(t.hardDeadline && new Date(t.hardDeadline) <= addDays(eod, 2))
    const s = sectionOf(t, now)
    return s === 'now' || s === 'today'
  })
  // Débloquer passe avant : +2 par tâche qui attend celle-ci (au plus +4)
  const score = (t: Task) => focusScore(t, now) + Math.min(4, 2 * blockingCount(t, idx))
  const sorted = candidates.sort((a, b) => score(b) - score(a) || a.createdAt.localeCompare(b.createdAt))
  const out: Task[] = []
  let thread = false
  for (const t of sorted) {
    if (t.kind === 'thread') { if (thread) continue; thread = true }
    out.push(t)
    if (out.length === n) break
  }
  return out
}

export interface AgendaItem { id: string; title: string; start: Date; end: Date; kind: 'task' | 'deadline' | 'event'; where?: string; /** V0.51 : moment du programme de voyage. */ program?: 'fixed' | 'soft' }
export interface FreeSlot { start: Date; end: Date; minutes: number }
export interface Agenda { items: AgendaItem[]; free: FreeSlot[]; dayStart: Date; dayEnd: Date; allDay: CalEvent[] }

/** Événement du calendrier de l'iPhone (envoyé par le script Cockpit Sync), en lecture seule. */
export interface CalEvent { id: string; title: string; start: string; end: string; allDay?: boolean; calendar?: string; location?: string; /** V0.51 : vient du programme de voyage, pas du Calendrier. */ program?: 'fixed' | 'soft' }


/**
 * Agenda du jour : tâches à heure précise (30 min par défaut) et deadlines du jour,
 * puis les créneaux libres d'au moins 1 h entre maintenant et 20 h.
 */
export function agendaOfDay(tasks: Task[], now: Date, opts: { startHour?: number; endHour?: number; slotMin?: number; durationMin?: number; events?: CalEvent[]; bufferMin?: number } = {}): Agenda {
  const { startHour = 8, endHour = 20, slotMin = 60, durationMin = 30, events = [], bufferMin = 0 } = opts
  // V0.42 : les créneaux libres laissent une marge autour des rendez-vous (l'agenda affiché, lui, ne change pas)
  const pad = bufferMin * 60_000
  const from = (it: AgendaItem) => (it.kind === 'event' ? new Date(it.start.getTime() - pad) : it.start)
  const to = (it: AgendaItem) => (it.kind === 'event' ? new Date(it.end.getTime() + pad) : it.end)
  const day0 = startOfDay(now)
  const dayStart = new Date(day0.getTime() + startHour * 3600_000)
  const dayEnd = new Date(day0.getTime() + endHour * 3600_000)
  const items: AgendaItem[] = []
  for (const t of tasks) {
    if (!open(t)) continue
    if (t.dueAt && isSameDay(new Date(t.dueAt), now) && taskHasClock(t)) {
      const start = new Date(t.dueAt)
      items.push({ id: t.id, title: t.title, start, end: new Date(start.getTime() + (t.durationMin ?? durationMin) * 60_000), kind: 'task' })
    } else if (t.hardDeadline && isSameDay(new Date(t.hardDeadline), now)) {
      const end = new Date(t.hardDeadline)
      items.push({ id: t.id, title: t.title, start: new Date(end.getTime() - durationMin * 60_000), end, kind: 'deadline' })
    }
  }
  const allDay: CalEvent[] = []
  const dayEnd0 = endOfDay(now)
  for (const e of events) {
    const start = new Date(e.start)
    const end = new Date(e.end)
    if (end <= day0 || start > dayEnd0) continue
    if (e.allDay) { allDay.push(e); continue }
    items.push({ id: e.id, title: e.title, start, end, kind: 'event', where: e.location || undefined, ...(e.program ? { program: e.program } : {}) })
  }
  items.sort((a, b) => a.start.getTime() - b.start.getTime())
  const free: FreeSlot[] = []
  let cursor = new Date(Math.max(now.getTime(), dayStart.getTime()))
  // Arrondi au quart d'heure suivant
  cursor = new Date(Math.ceil(cursor.getTime() / 900_000) * 900_000)
  for (const it of [...items, { start: dayEnd, end: dayEnd } as AgendaItem]) {
    const end = from(it) < dayEnd ? from(it) : dayEnd
    const minutes = differenceInMinutes(end, cursor)
    if (minutes >= slotMin) free.push({ start: cursor, end, minutes })
    if (to(it) > cursor) cursor = to(it)
    if (cursor >= dayEnd) break
  }
  return { items, free, dayStart, dayEnd, allDay }
}

export type RadarTone = 'alert' | 'warn' | 'calm'
export interface RadarItem {
  key: string
  label: string
  detail: string
  tone: RadarTone
  target: { kind: 'task' | 'project' | 'resolution' | 'drift' | 'inbox' | 'tidy'; id?: string }
}

export interface RadarInput {
  tasks: Task[]
  projects: Project[]
  resolutions: Resolution[]
  entries: ResolutionEntry[]
  sessions?: ThreadSession[]
  inboxOldest?: string
  now: Date
}

function relLabel(due: Date, now: Date): string {
  const days = differenceInCalendarDays(due, now)
  if (due < now) return days === 0 ? 'en retard' : days === -1 ? 'depuis hier' : `depuis ${-days} j`
  if (days === 0) return `aujourd'hui ${format(due, 'HH:mm')}`
  if (days === 1) return 'demain'
  return format(due, 'EEEE', { locale: fr })
}

/** Ce qui dérape : deadlines proches ou passées, retards importants, fils oubliés, projets figés, séries en danger. */
export function radar(input: RadarInput): RadarItem[] {
  const { tasks, projects, resolutions, entries, now } = input
  const out: RadarItem[] = []
  for (const t of tasks) {
    if (!open(t)) continue
    if (t.hardDeadline) {
      const dl = new Date(t.hardDeadline)
      const mins = differenceInMinutes(dl, now)
      if (mins < 72 * 60) out.push({ key: `dl:${t.id}`, label: t.title, detail: mins < 0 ? `deadline passée ${relLabel(dl, now)}` : `deadline ${relLabel(dl, now)}`, tone: mins < 24 * 60 ? 'alert' : 'warn', target: { kind: 'task', id: t.id } })
      continue
    }
    if (t.kind === 'task' && t.dueAt && t.importance >= 2) {
      const due = new Date(t.dueAt)
      if (differenceInCalendarDays(now, due) >= 1) out.push({ key: `late:${t.id}`, label: t.title, detail: `prévue ${relLabel(due, now)}`, tone: 'warn', target: { kind: 'task', id: t.id } })
    }
    if (t.kind === 'task' && t.snoozeCount >= 5 && t.importance >= 2) {
      out.push({ key: `snz:${t.id}`, label: t.title, detail: `reportée ${t.snoozeCount} fois`, tone: 'calm', target: { kind: 'task', id: t.id } })
    }
    if (t.kind === 'thread' && threadIsDue(t, now)) {
      const last = new Date(t.lastSessionAt ?? t.createdAt)
      const days = differenceInCalendarDays(now, last)
      if (days >= (t.nudgeEveryDays ?? 7) + 2) out.push({ key: `thr:${t.id}`, label: t.title, detail: t.lastSessionAt ? `${days} j sans séance` : 'jamais commencé', tone: 'calm', target: { kind: 'task', id: t.id } })
    }
  }
  // Projets actifs figés : rien de touché depuis 14 jours
  for (const p of projects) {
    if (p.deletedAt || p.status !== 'active') continue
    const own = tasks.filter((t) => t.projectId === p.id && !t.deletedAt)
    const last = [p.updatedAt, ...own.map((t) => t.updatedAt), ...own.map((t) => t.completedAt ?? '')].filter(Boolean).sort().pop()!
    const days = differenceInCalendarDays(now, new Date(last))
    if (days >= 14) out.push({ key: `prj:${p.id}`, label: p.name, detail: `projet figé depuis ${days} j`, tone: 'calm', target: { kind: 'project', id: p.id } })
    if (p.targetDate) {
      const left = differenceInCalendarDays(new Date(p.targetDate), now)
      const remaining = own.filter((t) => t.status === 'active').length
      if (left >= 0 && left <= 7 && remaining > 0) out.push({ key: `prjEnd:${p.id}`, label: p.name, detail: `fin dans ${left} j, ${remaining} tâche${remaining > 1 ? 's' : ''} ouverte${remaining > 1 ? 's' : ''}`, tone: 'warn', target: { kind: 'project', id: p.id } })
    }
  }
  // Séries en danger : vivantes, pas encore validées, et la limite tombe avant demain soir
  for (const r of resolutions) {
    if (r.deletedAt || !r.streak || r.autoTrack) continue
    const s = computeStreak(entries.filter((e) => e.resolutionId === r.id), r.streak, now)
    if (s.current >= 2 && !s.doneThisPeriod && s.dueBy && s.dueBy.getTime() - now.getTime() <= 36 * 3600_000) {
      out.push({ key: `stk:${r.id}`, label: r.name, detail: `série de ${s.current} à garder`, tone: 'warn', target: { kind: 'resolution', id: r.id } })
    }
  }
  // Objectif chiffré en retard, à 2 jours ou moins de la fin de la période
  for (const r of resolutions) {
    if (r.deletedAt || !r.goal) continue
    const g = goalProgress(entries.filter((e) => e.resolutionId === r.id), r.goal, now)
    if (g.status === 'behind' && g.daysLeft <= 2) out.push({ key: `goal:${r.id}`, label: r.name, detail: `objectif ${g.done}/${g.target}, ${g.daysLeft + 1} j pour le tenir`, tone: 'warn', target: { kind: 'resolution', id: r.id } })
  }
  const dupes = findDuplicates(tasks).reduce((n, g) => n + g.drop.length, 0)
  if (dupes) out.push({ key: 'dupes', label: 'Doublons', detail: `${dupes} tâche${dupes > 1 ? 's' : ''} en double · toucher pour ranger`, tone: 'warn', target: { kind: 'tidy' } })
  const drift = tasks.filter((t) => !t.deletedAt && t.status === 'drift').length
  if (drift >= 5) out.push({ key: 'drift', label: 'À la dérive', detail: `${drift} tâches à revoir`, tone: 'calm', target: { kind: 'drift' } })
  if (input.inboxOldest && differenceInCalendarDays(now, new Date(input.inboxOldest)) >= 3) {
    out.push({ key: 'inbox', label: 'Inbox', detail: `captures en attente depuis ${differenceInCalendarDays(now, new Date(input.inboxOldest))} j`, tone: 'calm', target: { kind: 'inbox' } })
  }
  const rank: Record<RadarTone, number> = { alert: 0, warn: 1, calm: 2 }
  return out.sort((a, b) => rank[a.tone] - rank[b.tone])
}

export interface ProjectCard {
  project: Project
  total: number
  done: number
  progress: number
  next?: Task
  stage?: string
}

/** Projets actifs : progression (tâches faites / toutes) et prochaine action. */
export function activeProjects(projects: Project[], tasks: Task[], now: Date): ProjectCard[] {
  return projects
    .filter((p) => !p.deletedAt && p.status === 'active')
    .map((p) => {
      const own = tasks.filter((t) => t.projectId === p.id && !t.deletedAt && t.kind === 'task' && t.status !== 'ghost')
      const done = own.filter((t) => t.status === 'done').length
      const next = own.filter((t) => t.status === 'active').sort((a, b) => focusScore(b, now) - focusScore(a, now))[0]
      const stage = p.stages?.find((s) => s.start && s.end && new Date(s.start) <= now && now <= endOfDay(new Date(s.end)))?.name
      return { project: p, total: own.length, done, progress: own.length ? done / own.length : 0, next, stage }
    })
    .sort((a, b) => (b.next ? focusScore(b.next, now) : -1) - (a.next ? focusScore(a.next, now) : -1) || a.project.order - b.project.order)
}

export interface StreakCard { resolution: Resolution; state?: StreakState; total: number; today: number }

export function streakCards(resolutions: Resolution[], entries: ResolutionEntry[], now: Date): StreakCard[] {
  return resolutions
    .filter((r) => !r.deletedAt)
    .sort((a, b) => a.order - b.order)
    .map((r) => {
      const own = entries.filter((e) => e.resolutionId === r.id)
      return {
        resolution: r,
        state: r.streak ? computeStreak(own, r.streak, now) : undefined,
        total: own.reduce((s, e) => s + e.delta, 0),
        today: own.filter((e) => isSameDay(new Date(e.at), now)).reduce((s, e) => s + e.delta, 0),
      }
    })
}

export interface DayReview { done: Task[]; snoozed: number; progressed: string[]; leftToday: Task[] }

/** Bilan du soir : fait aujourd'hui, reports du jour, suivis avancés, ce qui reste pour aujourd'hui. */
export function dayReview(tasks: Task[], resolutions: Resolution[], entries: ResolutionEntry[], now: Date): DayReview {
  const done = tasks.filter((t) => t.status === 'done' && t.completedAt && isSameDay(new Date(t.completedAt), now))
  const snoozed = tasks.filter((t) => t.lastSnoozedAt && isSameDay(new Date(t.lastSnoozedAt), now)).length
  const ids = new Set(entries.filter((e) => e.delta > 0 && isSameDay(new Date(e.at), now)).map((e) => e.resolutionId))
  const progressed = resolutions.filter((r) => ids.has(r.id) && !r.autoTrack).map((r) => r.name)
  return { done, snoozed, progressed, leftToday: leftForToday(tasks, now) }
}

/** Tâches encore prévues aujourd'hui (ou en retard) : celles que « Tout reporter à demain » déplace. */
export function leftForToday(tasks: Task[], now: Date): Task[] {
  // Après minuit (avant 4 h), « aujourd'hui » est fini : seules les tâches déjà passées restent ; celles du matin qui vient ne bougent pas.
  const eod = now.getHours() < 4 ? now : endOfDay(now)
  return tasks.filter((t) => open(t) && t.kind === 'task' && t.dueAt && new Date(t.dueAt) <= eod && !(t.hardDeadline && new Date(t.hardDeadline) <= eod))
}

export interface BriefingInput {
  part: DayPart
  focus: Task[]
  radar: RadarItem[]
  agenda: Agenda
  review: DayReview
  now: Date
}

const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s)
const n = (k: number, one: string, many: string) => `${k} ${k > 1 ? many : one}`

/** Briefing en une ou deux phrases, écrit localement (l'IA peut le reformuler). */
const at = (d: Date) => format(d, "H'h'mm").replace(/h00$/, 'h')
/** V0.51 : en voyage, où tu en es dans le programme : « En ce moment : … jusqu'à 14h30, puis … à 15h. » */
export function programLine(agenda: Agenda, now: Date): string {
  const items = agenda.items.filter((i) => i.program)
  const name = (i: AgendaItem) => i.title.split(',')[0]
  const cur = items.filter((i) => i.start <= now && i.end > now).at(-1)
  const next = items.find((i) => i.start > now)
  if (cur) return `En ce moment : ${name(cur)} jusqu’à ${at(cur.end)}${next ? `, puis ${name(next)} à ${at(next.start)}` : ''}.`
  return next ? `Prochaine étape : ${name(next)} à ${at(next.start)}.` : ''
}

export function localBriefing(input: BriefingInput): string {
  const line = programLine(input.agenda, input.now)
  return line ? `${line} ${briefingText({ ...input, agenda: { ...input.agenda, items: input.agenda.items.filter((i) => !i.program) } })}` : briefingText(input)
}

function briefingText({ part, focus, radar: r, agenda, review }: BriefingInput): string {
  const alert = r.find((x) => x.tone === 'alert')
  if (part === 'evening') {
    const parts = [review.done.length ? `${n(review.done.length, 'tâche faite', 'tâches faites')}` : 'Pas de tâche cochée']
    if (review.progressed.length) parts.push(`${review.progressed.join(', ')} avancé${review.progressed.length > 1 ? 's' : ''}`)
    const left = review.leftToday.length
    return `${parts.join(', ')} aujourd'hui.${left ? ` ${n(left, 'tâche reste', 'tâches restent')} : tu peux tout reporter à demain, sans culpabilité.` : ' Rien ne traîne pour ce soir.'}`
  }
  if (!focus.length && !r.length) return part === 'morning' ? 'Journée libre : rien ne presse. Un fil continu ou un suivi, peut-être ?' : 'Rien ne presse pour le reste de la journée.'
  const head = focus.length ? `${n(focus.length, 'chose compte', 'choses comptent')} aujourd'hui` : 'Peu de choses pressent aujourd’hui'
  const extra = alert ? `, dont ${lower(alert.label)} (${alert.detail})` : focus[0] ? `, à commencer par ${lower(focus[0].title)}` : ''
  const slot = agenda.free[0]
  const free = slot ? ` Prochain créneau libre : ${format(slot.start, 'H')} h–${format(slot.end, 'H')} h.` : ''
  if (part === 'day') return `${head}${extra}.${free}`
  const events = agenda.items.length ? ` ${n(agenda.items.length, 'rendez-vous', 'rendez-vous')} à l’agenda.` : ''
  return `${head}${extra}.${events}${free}`.replace(/\s+/g, ' ').trim()
}
