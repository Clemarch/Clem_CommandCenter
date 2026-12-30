/**
 * Plan du jour et créneaux (V0.6) : règles pures.
 * - planDay : place les tâches qui comptent dans les trous de l'agenda (blocs horaires) ;
 * - findSlot : « trouve-moi 1 h » (aujourd'hui, demain ou un jour donné, sinon les jours suivants) ;
 * - weekReview : la revue de la semaine (fait, avancé, glissé, à venir).
 */
import { addDays, differenceInCalendarDays, endOfDay, isSameDay, startOfDay, startOfWeek, subDays } from 'date-fns'
import type { Note, Project, Resolution, ResolutionEntry, Task, ThreadSession } from '../../db/types'
import { agendaOfDay, focusOfDay, focusScore, type CalEvent, type FreeSlot } from './dashboard'
import { pressure, quietUntil } from './matrix'
import { taskHasClock } from './clock'
import { notActionable } from './deps'

export interface PlanBlock { taskId: string; title: string; start: Date; end: Date; minutes: number; why: string }
export interface DayPlan { day: Date; blocks: PlanBlock[]; left: Array<{ taskId: string; title: string }>; freeMinutes: number }

const STEP = 15 * 60_000
const ceil15 = (d: Date) => new Date(Math.ceil(d.getTime() / STEP) * STEP)

/** Durée estimée : un tag #30min / #2h l'emporte, sinon selon le type et l'importance. */
/** 90 → « 1 h30 ». */
export const fmtDuration = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`)

export function estimateMinutes(t: Pick<Task, 'kind' | 'importance' | 'tags' | 'title'> & { durationMin?: number }): number {
  if (t.durationMin) return Math.min(600, Math.max(5, t.durationMin))
  for (const tag of t.tags ?? []) {
    const m = tag.match(/^(\d+)(min|m|h)$/)
    if (m) return Math.min(240, Math.max(15, m[2] === 'h' ? +m[1] * 60 : +m[1]))
  }
  if (t.kind === 'thread') return 45
  if (/\b(appeler|envoyer|payer|réserver|reserver|commander|acheter|mettre|prendre rdv)\b/i.test(t.title)) return 15
  return t.importance >= 2 ? 60 : 30
}

/** Tâche de fond (V0.22) : importante et longue, ou marquée #deep / #focus. Les petites choses (appeler, payer…) n'en sont pas. */
export function isDeepTask(t: Pick<Task, 'kind' | 'importance' | 'tags' | 'title'> & { durationMin?: number }): boolean {
  if ((t.tags ?? []).some((x) => /^(deep|focus|fond)$/i.test(x))) return true
  return t.kind === 'task' && t.importance >= 2 && estimateMinutes(t) >= 45
}

/** Il y a une heure précise ce jour-là (pas 9 h pile, qui veut dire « dans la journée »). */
function hasClockOn(t: Task, day: Date): boolean {
  return Boolean(t.dueAt && isSameDay(new Date(t.dueAt), day) && taskHasClock(t))
}

/**
 * Propose des blocs horaires pour une journée : les tâches les plus pressantes (focus d'abord),
 * dans les créneaux libres entre `startHour` et `endHour`, avec 15 min d'air entre deux blocs.
 */
export interface PlanOpts {
  day?: Date; startHour?: number; endHour?: number; max?: number; events?: CalEvent[]; deep?: Array<{ start: Date; end: Date }>
  /** V0.42 : marge (minutes) gardée avant et après chaque rendez-vous */
  buffer?: number
  /** V0.42 : durée d'une tâche corrigée par ton rythme (sinon l'estimation) */
  minutesOf?: (t: Task) => number
  /** V0.42 : un créneau à tes meilleures heures, préféré pour le travail important */
  prime?: (at: Date) => boolean
}
export function planDay(tasks: Task[], now: Date, opts: PlanOpts = {}): DayPlan {
  const day = opts.day ?? now
  const { startHour = 8, endHour = 20, max = 5 } = opts
  const ref = isSameDay(day, now) ? now : startOfDay(day)
  const agenda = agendaOfDay(tasks, ref, { startHour, endHour, slotMin: 15, events: opts.events, bufferMin: opts.buffer })
  const minutesOf = opts.minutesOf ?? estimateMinutes
  // V0.22 : les plages de deep work sont réservées au travail de fond ; le reste va autour
  const deep = opts.deep ?? []
  const inDeep = (t: number) => deep.some((w) => t >= w.start.getTime() && t < w.end.getTime())
  const free: Array<FreeSlot & { deep?: boolean }> = []
  for (const f of agenda.free) {
    const cuts = [f.start.getTime(), f.end.getTime(), ...deep.flatMap((w) => [w.start.getTime(), w.end.getTime()]).filter((x) => x > f.start.getTime() && x < f.end.getTime())].sort((a, b) => a - b)
    for (let i = 0; i + 1 < cuts.length; i++) {
      const minutes = Math.round((cuts[i + 1] - cuts[i]) / 60_000)
      if (minutes >= 15) free.push({ start: new Date(cuts[i]), end: new Date(cuts[i + 1]), minutes, ...(inDeep(cuts[i]) ? { deep: true } : {}) })
    }
  }
  const freeMinutes = free.reduce((a, f) => a + f.minutes, 0)
  const focus = focusOfDay(tasks, ref, 3).map((t) => t.id)
  const skip = notActionable(tasks)
  const pool = tasks.filter((t) => !t.deletedAt && t.status === 'active' && !hasClockOn(t, day) && !skip.has(t.id))
    .filter((t) => {
      if (focus.includes(t.id)) return true
      const due = t.dueAt ? new Date(t.dueAt) : undefined
      if (t.kind === 'thread') return !due || due <= endOfDay(day)
      return (due && due <= endOfDay(day)) || (t.hardDeadline && differenceInCalendarDays(new Date(t.hardDeadline), day) <= 3) || (!due && pressure(t) >= 6 && !quietUntil(t, ref))
    })
    .sort((a, b) => Number(focus.includes(b.id)) - Number(focus.includes(a.id)) || focusScore(b, ref) - focusScore(a, ref))
  // Puis, s'il reste de la place, deux tâches sans date (les plus importantes, puis les plus anciennes)
  const extras = tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task' && !t.dueAt && !t.hardDeadline && !pool.includes(t) && !skip.has(t.id))
    .sort((a, b) => pressure(b) - pressure(a) || a.createdAt.localeCompare(b.createdAt)).slice(0, 2)
  const extraIds = new Set(extras.map((t) => t.id))
  pool.push(...extras)
  const blocks: PlanBlock[] = []
  const left: DayPlan['left'] = []
  let thread = false
  for (const t of pool) {
    if (blocks.length >= max) { if (!extraIds.has(t.id)) left.push({ taskId: t.id, title: t.title }); continue }
    if (t.kind === 'thread') { if (thread) continue; thread = true }
    const minutes = minutesOf(t)
    const wantsDeep = deep.length > 0 && isDeepTask(t)
    // V0.42 : le travail important va d'abord à tes meilleures heures, s'il y a la place
    const wantsPrime = Boolean(opts.prime) && (t.importance >= 2 || isDeepTask(t))
    const slot = (wantsDeep ? free.find((f) => f.deep && f.minutes >= minutes) : undefined)
      ?? (wantsPrime ? primeSlot(free, minutes, opts.prime!) : undefined)
      ?? free.find((f) => !f.deep && f.minutes >= minutes)
    if (!slot) { if (!extraIds.has(t.id)) left.push({ taskId: t.id, title: t.title }); continue }
    const start = slot.start
    const end = new Date(start.getTime() + minutes * 60_000)
    const why = slot.deep ? 'deep work' : wantsPrime && opts.prime!(slot.start) ? 'tes meilleures heures' : extraIds.has(t.id) ? 'si tu as le temps' : focus.includes(t.id) ? 'focus du jour' : t.hardDeadline ? 'date limite proche' : t.kind === 'thread' ? 'fil à faire avancer' : 'à faire aujourd’hui'
    blocks.push({ taskId: t.id, title: t.title, start, end, minutes, why })
    const next = ceil15(new Date(end.getTime() + STEP))
    slot.minutes = Math.round((slot.end.getTime() - next.getTime()) / 60_000)
    slot.start = next
  }
  blocks.sort((a, b) => a.start.getTime() - b.start.getTime())
  return { day, blocks, left, freeMinutes }
}

/**
 * V0.42 : le premier créneau (hors deep work) où la tâche peut commencer à une de tes meilleures heures. Si ce moment
 * tombe au milieu d'un trou, le trou est coupé : ce qui précède reste libre pour d'autres tâches.
 */
function primeSlot(free: Array<FreeSlot & { deep?: boolean }>, minutes: number, prime: (at: Date) => boolean): (FreeSlot & { deep?: boolean }) | undefined {
  for (let i = 0; i < free.length; i++) {
    const f = free[i]
    if (f.deep) continue
    for (let x = Math.ceil(f.start.getTime() / STEP) * STEP; x + minutes * 60_000 <= f.end.getTime(); x += STEP) {
      if (!prime(new Date(x))) continue
      if (x > f.start.getTime()) {
        const before = Math.round((x - f.start.getTime()) / 60_000)
        if (before >= 15) free.splice(i, 0, { start: f.start, end: new Date(x), minutes: before })
        f.start = new Date(x)
        f.minutes = Math.round((f.end.getTime() - x) / 60_000)
      }
      return f
    }
  }
  return undefined
}

/** Premier créneau libre d'au moins `minutes`, à partir d'un jour donné (7 jours au plus). */
export function findSlot(tasks: Task[], now: Date, minutes: number, from?: Date, opts: { startHour?: number; endHour?: number; events?: CalEvent[] } = {}): FreeSlot | null {
  const first = from && !isSameDay(from, now) && from > now ? startOfDay(from) : now
  for (let i = 0; i < 7; i++) {
    const day = i === 0 ? first : startOfDay(addDays(first, i))
    const a = agendaOfDay(tasks, day, { slotMin: minutes, ...opts })
    if (a.free.length) return { start: a.free[0].start, end: new Date(a.free[0].start.getTime() + minutes * 60_000), minutes }
  }
  return null
}

export interface WeekReview {
  from: Date
  to: Date
  done: Task[]
  /** Fait par projet (nom → nombre). */
  byProject: Array<{ name: string; count: number }>
  /** +N par suivi. */
  progress: Array<{ name: string; n: number }>
  sessions: number
  /** Reportées 3 fois ou plus cette semaine, ou passées à la dérive. */
  slipped: Task[]
  created: number
  notes: number
  /** Deadlines et heures précises des 7 prochains jours. */
  next: Task[]
  /** Une phrase de bilan. */
  headline: string
}

/** Revue des 7 derniers jours (ou de la semaine en cours, lundi → maintenant). */
export function weekReview(data: { tasks: Task[]; projects: Project[]; resolutions: Resolution[]; entries: ResolutionEntry[]; sessions?: ThreadSession[]; notes?: Note[] }, now: Date, mode: 'last7' | 'calendar' = 'last7'): WeekReview {
  const from = mode === 'calendar' ? startOfWeek(now, { weekStartsOn: 1 }) : startOfDay(subDays(now, 6))
  const inWeek = (iso?: string) => Boolean(iso && new Date(iso) >= from && new Date(iso) <= now)
  const done = data.tasks.filter((t) => !t.deletedAt && t.status === 'done' && inWeek(t.completedAt)).sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''))
  const pname = new Map(data.projects.map((p) => [p.id, p.name]))
  const bp = new Map<string, number>()
  for (const t of done) if (t.projectId && pname.has(t.projectId)) bp.set(pname.get(t.projectId)!, (bp.get(pname.get(t.projectId)!) ?? 0) + 1)
  const rname = new Map(data.resolutions.filter((r) => !r.deletedAt).map((r) => [r.id, r.name]))
  const auto = new Set(data.resolutions.filter((r) => r.autoTrack).map((r) => r.name))
  const pr = new Map<string, number>()
  for (const e of data.entries) if (inWeek(e.at) && rname.has(e.resolutionId)) pr.set(rname.get(e.resolutionId)!, (pr.get(rname.get(e.resolutionId)!) ?? 0) + e.delta)
  const sessions = (data.sessions ?? []).filter((s) => inWeek(s.at)).length
  const slipped = data.tasks.filter((t) => !t.deletedAt && ((t.status === 'active' && t.snoozeCount >= 3 && inWeek(t.lastSnoozedAt)) || (t.status === 'drift' && inWeek(t.updatedAt))))
  const created = data.tasks.filter((t) => inWeek(t.createdAt)).length
  const notes = (data.notes ?? []).filter((n) => !n.deletedAt && inWeek(n.createdAt)).length
  const horizon = endOfDay(addDays(now, 7))
  const next = data.tasks.filter((t) => !t.deletedAt && t.status === 'active' && ((t.hardDeadline && new Date(t.hardDeadline) > now && new Date(t.hardDeadline) <= horizon) || (t.dueAt && new Date(t.dueAt) > now && new Date(t.dueAt) <= horizon && pressure(t) >= 6)))
    .sort((a, b) => (a.hardDeadline ?? a.dueAt ?? '').localeCompare(b.hardDeadline ?? b.dueAt ?? '')).slice(0, 8)
  const progress = [...pr].filter(([, n]) => n > 0).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n)
  const bits = [
    done.length ? `${done.length} tâche${done.length > 1 ? 's' : ''} faite${done.length > 1 ? 's' : ''}` : 'Aucune tâche cochée',
    progress.filter((p) => !auto.has(p.name)).slice(0, 2).map((p) => `${p.name} +${p.n}`).join(', '),
    sessions ? `${sessions} séance${sessions > 1 ? 's' : ''} sur tes fils` : '',
  ].filter(Boolean)
  const headline = `${bits.join(' · ')}.${slipped.length ? ` ${slipped.length} chose${slipped.length > 1 ? 's' : ''} glisse${slipped.length > 1 ? 'nt' : ''} : à découper ou à lâcher.` : ''}`
  return { from, to: now, done, byProject: [...bp].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count), progress, sessions, slipped, created, notes, next, headline }
}

export interface Move { taskId: string; title: string; from: Date; to: Date; minutes: number; why: 'conflit' | 'passé'; tomorrow?: boolean }

/**
 * Replanification (V0.22) : les tâches calées aujourd'hui qui chevauchent un rendez-vous (ou une autre tâche),
 * ou dont le créneau est passé sans être fait, glissent au prochain trou libre de la journée ;
 * sans place, à demain matin. Les rendez-vous ne bougent jamais ; à chevauchement égal, la plus importante garde sa place.
 */
export function replanConflicts(tasks: Task[], events: CalEvent[], now: Date, opts: { startHour?: number; endHour?: number; buffer?: number; minutesOf?: (t: Task) => number } = {}): Move[] {
  const { startHour = 8, endHour = 20, buffer = 0 } = opts
  const minutesOf = opts.minutesOf ?? estimateMinutes
  const day0 = startOfDay(now)
  const dayEnd = new Date(day0.getTime() + endHour * 3600_000)
  const timed = tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task' && hasClockOn(t, now))
    .map((t) => ({ t, s: new Date(t.dueAt!).getTime(), m: t.durationMin ? estimateMinutes(t) : minutesOf(t) }))
    .sort((a, b) => b.t.importance - a.t.importance || a.s - b.s)
  const meetings = events.filter((e) => !e.allDay && isSameDay(new Date(e.start), now)).map((e) => [new Date(e.start).getTime(), new Date(e.end).getTime()] as [number, number])
  const busy: Array<[number, number]> = [...meetings]
  const overlaps = (s: number, e: number) => busy.some(([a, b]) => s < b && e > a)
  // V0.42 : une tâche déplacée garde la marge autour des rendez-vous (le conflit, lui, reste le vrai chevauchement)
  const pad = buffer * 60_000
  const hold: Array<[number, number]> = meetings.map(([a, b]) => [a - pad, b + pad])
  const kept: typeof timed = []
  const toMove: Array<(typeof timed)[number] & { why: Move['why'] }> = []
  for (const x of timed) {
    const e = x.s + x.m * 60_000
    // Passé : fini depuis plus de 15 min sans être coché
    if (e < now.getTime() - 15 * 60_000) { toMove.push({ ...x, why: 'passé' }); continue }
    if (x.s < now.getTime()) { busy.push([x.s, e]); kept.push(x); continue } // en cours : on n'y touche pas
    if (overlaps(x.s, e)) { toMove.push({ ...x, why: 'conflit' }); continue }
    busy.push([x.s, e])
    kept.push(x)
  }
  const moves: Move[] = []
  for (const x of toMove.sort((a, b) => b.t.importance - a.t.importance || a.s - b.s)) {
    const len = x.m * 60_000
    let cursor = Math.max(now.getTime(), day0.getTime() + startHour * 3600_000, x.why === 'conflit' ? x.s : 0)
    cursor = Math.ceil(cursor / STEP) * STEP
    let placed: number | null = null
    for (let guard = 0; guard < 200 && cursor + len <= dayEnd.getTime(); guard++) {
      const hit = [...busy, ...hold].filter(([a, b]) => cursor < b && cursor + len > a).sort((p, q) => q[1] - p[1])[0]
      if (!hit) { placed = cursor; break }
      cursor = Math.ceil(hit[1] / STEP) * STEP
    }
    if (placed !== null) {
      busy.push([placed, placed + len])
      moves.push({ taskId: x.t.id, title: x.t.title, from: new Date(x.s), to: new Date(placed), minutes: x.m, why: x.why })
    } else {
      const to = new Date(addDays(day0, 1).getTime() + 9 * 3600_000)
      moves.push({ taskId: x.t.id, title: x.t.title, from: new Date(x.s), to, minutes: x.m, why: x.why, tomorrow: true })
    }
  }
  return moves
}
