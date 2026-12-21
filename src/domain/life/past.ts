/**
 * V0.50 (vague 4) : mémoire et équilibre, sans IA.
 *
 * - Archive des rendez-vous passés : le Calendrier n'envoie que d'aujourd'hui à +35 jours ; chaque synchro garde
 *   ceux qui sont finis (13 mois), pour le journal et « quand suis-je allé chez le dentiste ? ».
 * - Journal de vie : une ligne par jour, tirée de ce qui s'est vraiment passé (rendez-vous, tâches faites, focus,
 *   suivis, notes, nuit et pas si le Raccourci Santé les envoie).
 * - Où va ton temps : minutes par projet et par suivi (focus, tâches faites avec leur durée, rendez-vous du projet).
 */
import { differenceInCalendarDays, format, isSameDay, startOfDay, subDays } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Note, Project, Resolution, ResolutionEntry, Task, ThreadSession } from '../../db/types'
import type { CalEvent } from '../rules/dashboard'
import { stripAccents } from '../../lib/text'

export const PAST_KEY = 'calPast'
const KEEP_DAYS = 400
const MAX = 4000

const fold = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const keyOf = (e: Pick<CalEvent, 'id' | 'start'>) => `${e.id}@${e.start.slice(0, 16)}`

/** Ajoute à l'archive les rendez-vous finis (dédoublonnés), garde 13 mois. Fonction pure. */
export function mergePast(archive: CalEvent[], events: CalEvent[], now: Date): CalEvent[] {
  const limit = subDays(now, KEEP_DAYS).toISOString()
  const by = new Map(archive.map((e) => [keyOf(e), e]))
  for (const e of events) {
    if (new Date(e.end) > now || e.id.startsWith('deep:') || e.id.startsWith('task:')) continue
    by.set(keyOf(e), { id: e.id, title: e.title, start: e.start, end: e.end, ...(e.allDay ? { allDay: true } : {}), ...(e.location ? { location: e.location } : {}), ...(e.calendar ? { calendar: e.calendar } : {}) })
  }
  return [...by.values()].filter((e) => e.end >= limit).sort((a, b) => a.start.localeCompare(b.start)).slice(-MAX)
}

export interface LifeData {
  tasks: Task[]
  past: CalEvent[]
  entries: ResolutionEntry[]
  resolutions: Resolution[]
  notes: Note[]
  projects: Project[]
  sessions: ThreadSession[]
  /** Séances de focus : fin, minutes réelles, tâche, sujet. */
  focus: Array<{ at: string; minutes: number; taskId?: string; title: string }>
  /** Nuit et pas par jour (« 2026-12-21 »). */
  health?: Record<string, { sleepMin?: number; steps?: number }>
}

export interface DayLog {
  day: Date
  /** Une phrase : « Point équipe, déjeuner avec Léa · 4 tâches faites (dont Payer le loyer) · 1 h 30 de focus · Sport +1 ». */
  line: string
  events: string[]
  done: string[]
  focusMin: number
  plus: string[]
  notes: string[]
  sleepMin?: number
  steps?: number
  empty: boolean
}

const h = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}` : `${m} min`)
const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const quote = (xs: string[], n: number) => xs.slice(0, n).join(', ') + (xs.length > n ? ` et ${xs.length - n} autre${xs.length - n > 1 ? 's' : ''}` : '')

/** Ce qui s'est passé un jour, en une ligne. */
export function dayLog(d: LifeData, day: Date): DayLog {
  const same = (iso?: string) => Boolean(iso && isSameDay(new Date(iso), day))
  const events = d.past.filter((e) => !e.allDay && same(e.start)).sort((a, b) => a.start.localeCompare(b.start)).map((e) => e.title)
  const allDay = d.past.filter((e) => e.allDay && same(e.start)).map((e) => e.title)
  const done = d.tasks.filter((t) => !t.deletedAt && t.status === 'done' && same(t.completedAt)).sort((a, b) => b.importance - a.importance).map((t) => t.title)
  const focusMin = d.focus.filter((f) => same(f.at)).reduce((x, f) => x + f.minutes, 0)
  const rname = new Map(d.resolutions.map((r) => [r.id, r.name]))
  const counts = new Map<string, number>()
  for (const e of d.entries) if (same(e.at) && rname.has(e.resolutionId)) counts.set(rname.get(e.resolutionId)!, (counts.get(rname.get(e.resolutionId)!) ?? 0) + e.delta)
  const plus = [...counts.entries()].filter(([, n]) => n > 0).map(([name, n]) => `${name} +${n}`)
  const notes = d.notes.filter((n) => !n.deletedAt && same(n.createdAt) && !n.inNotebook).map((n) => n.title).filter(Boolean)
  const hh = d.health?.[ymd(day)]
  const parts: string[] = []
  if (allDay.length) parts.push(quote(allDay, 2))
  if (events.length) parts.push(quote(events, 3))
  if (done.length) parts.push(`${done.length} tâche${done.length > 1 ? 's' : ''} faite${done.length > 1 ? 's' : ''} (${quote(done, 2)})`)
  if (focusMin >= 5) parts.push(`${h(focusMin)} de focus`)
  if (plus.length) parts.push(plus.join(', '))
  if (notes.length) parts.push(`${notes.length} note${notes.length > 1 ? 's' : ''}`)
  if (hh?.sleepMin) parts.push(`nuit de ${h(hh.sleepMin)}`)
  if (hh?.steps) parts.push(`${hh.steps.toLocaleString('fr-FR')} pas`)
  const empty = !parts.length
  return { day, line: empty ? 'Rien de noté' : parts.join(' · '), events, done, focusMin, plus, notes, ...(hh?.sleepMin ? { sleepMin: hh.sleepMin } : {}), ...(hh?.steps ? { steps: hh.steps } : {}), empty }
}

/** Les N derniers jours (le plus récent d'abord). */
export function lifeJournal(d: LifeData, now: Date, days = 14): DayLog[] {
  return Array.from({ length: days }, (_, i) => dayLog(d, startOfDay(subDays(now, i))))
}

export interface PastHit { at: string; label: string; kind: 'event' | 'task' | 'entry' | 'note'; id?: string }

/**
 * « quand suis-je allé chez le dentiste ? », « la dernière fois que j'ai vu Léa », « quand ai-je fait la vidange ? » :
 * renvoie le sujet cherché, ou null si la phrase n'est pas une question sur le passé.
 */
export function parsePastQuestion(raw: string): string | null {
  const t = fold(raw).replace(/^jarvis[\s,:]+/, '').replace(/[?!.]+$/, '').trim()
  const m = t.match(/^(?:c'etait |c'est )?(?:quand|a quand remonte|de quand date)\s+(?:est[- ]ce que\s+)?(?:la derniere fois (?:que|ou)\s+)?(?:suis[- ]je|je suis|j'?ai|ai[- ]je|etais[- ]je|j'etais|on est|est[- ]on|on a|a[- ]t[- ]on)\s+(?:alle[es]?|allee|passe[es]?|vu|fait|eu|ete|appele|rencontre|mange|dine|dejeune|pris|fini|termine|paye|achete)?\s*(?:a |au |aux |a la |a l'|chez |voir |avec |le |la |les |l'|un |une |du |de la |des |mon |ma |mes )?(.+)$/)
    ?? t.match(/^(?:la )?derniere fois (?:que |ou )?(?:je suis |j'?ai |on a |on est )?(?:alle[es]? |vu |fait |eu |appele |passe |ete )?(?:a |au |aux |a la |a l'|chez |voir |avec |le |la |les |l'|mon |ma |mes )?(.+)$/)
  const q = m?.[1]?.trim().replace(/^(?:le |la |les |l'|un |une |du |de la |des |mon |ma |mes |son |sa |ses )/, '').trim()
  return q && q.length >= 2 && !/^(?:fait|vu|eu)$/.test(q) ? q : null
}

/** Cherche un sujet dans le passé : rendez-vous archivés, tâches faites, suivis commentés, notes. Le plus récent d'abord. */
export function searchPast(d: Pick<LifeData, 'tasks' | 'past' | 'entries' | 'resolutions' | 'notes'>, q: string, now: Date): PastHit[] {
  const words = fold(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['les', 'des', 'une', 'pour', 'avec', 'chez'].includes(w))
  if (!words.length) return []
  const hit = (s: string) => { const f = fold(s); return words.every((w) => f.includes(w.length > 4 ? w.slice(0, -1) : w)) }
  const before = (iso?: string) => Boolean(iso && new Date(iso) <= now)
  const rname = new Map(d.resolutions.map((r) => [r.id, r.name]))
  const out: PastHit[] = [
    ...d.past.filter((e) => before(e.start) && hit(`${e.title} ${e.location ?? ''}`)).map((e) => ({ at: e.start, label: e.title, kind: 'event' as const })),
    ...d.tasks.filter((t) => !t.deletedAt && t.status === 'done' && before(t.completedAt) && hit(`${t.title} ${t.tags.join(' ')}`)).map((t) => ({ at: t.completedAt!, label: t.title, kind: 'task' as const, id: t.id })),
    ...d.entries.filter((e) => e.delta > 0 && before(e.at) && hit(`${e.comment ?? ''} ${rname.get(e.resolutionId) ?? ''}`)).map((e) => ({ at: e.at, label: `${rname.get(e.resolutionId) ?? 'Suivi'}${e.comment ? ` · ${e.comment}` : ''}`, kind: 'entry' as const })),
    ...d.notes.filter((n) => !n.deletedAt && before(n.createdAt) && hit(n.title)).map((n) => ({ at: n.createdAt, label: n.title, kind: 'note' as const, id: n.id })),
  ]
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** « Le 3 décembre (il y a 18 jours) ». */
export function agoLabel(iso: string, now: Date): string {
  const d = new Date(iso)
  const n = differenceInCalendarDays(now, d)
  const when = n === 0 ? 'aujourd’hui' : n === 1 ? 'hier' : n < 7 ? `${format(d, 'EEEE', { locale: fr })} dernier` : format(d, d.getFullYear() === now.getFullYear() ? 'EEEE d MMMM' : 'd MMMM yyyy', { locale: fr })
  const ago = n >= 7 ? n < 60 ? ` (il y a ${n} jours)` : ` (il y a ${Math.round(n / 30)} mois)` : ''
  return `${when}${ago}`
}

export interface TimeShare { name: string; minutes: number; kind: 'project' | 'resolution'; goalPerWeek?: number; doneCount?: number }

/**
 * Où va ton temps (n°48) : sur `days` jours, minutes par projet (focus sur ses tâches, tâches faites avec leur durée,
 * rendez-vous dont le titre nomme le projet) et nombre d'entrées par suivi face à son objectif.
 */
export function timeShare(d: LifeData, now: Date, days = 7): TimeShare[] {
  const from = startOfDay(subDays(now, days - 1))
  const inRange = (iso?: string) => Boolean(iso && new Date(iso) >= from && new Date(iso) <= now)
  const taskById = new Map(d.tasks.map((t) => [t.id, t]))
  const byProject = new Map<string, number>()
  const add = (pid: string | undefined, m: number) => { if (pid && m > 0) byProject.set(pid, (byProject.get(pid) ?? 0) + m) }
  const focused = new Set<string>()
  for (const f of d.focus) if (inRange(f.at) && f.taskId) { add(taskById.get(f.taskId)?.projectId, f.minutes); focused.add(f.taskId) }
  for (const t of d.tasks) if (t.status === 'done' && inRange(t.completedAt) && !focused.has(t.id)) add(t.projectId, t.durationMin ?? 0)
  const names = d.projects.filter((p) => !p.deletedAt).map((p) => ({ p, words: fold(p.name).split(/[^a-z0-9]+/).filter((w) => w.length >= 4) }))
  for (const e of d.past) {
    if (e.allDay || !inRange(e.start)) continue
    const t = fold(e.title)
    const m = names.find((x) => x.words.length && x.words.some((w) => t.includes(w)))
    if (m) add(m.p.id, Math.round((new Date(e.end).getTime() - new Date(e.start).getTime()) / 60_000))
  }
  const projects: TimeShare[] = d.projects.filter((p) => byProject.has(p.id)).map((p) => ({ name: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`, minutes: byProject.get(p.id)!, kind: 'project' as const }))
  const res: TimeShare[] = d.resolutions.filter((r) => !r.deletedAt && !r.autoTrack).map((r) => {
    const n = d.entries.filter((e) => e.resolutionId === r.id && inRange(e.at)).reduce((x, e) => x + e.delta, 0)
    const perWeek = r.goal ? (r.goal.per === 'week' ? r.goal.n : r.goal.per === 'month' ? r.goal.n / 4.3 : r.goal.n / 52) : undefined
    const linked = d.tasks.filter((t) => t.resolutionId === r.id && t.status === 'done' && inRange(t.completedAt)).reduce((x, t) => x + (t.durationMin ?? 0), 0)
    return { name: r.name, minutes: linked, kind: 'resolution' as const, doneCount: n, ...(perWeek ? { goalPerWeek: Math.round(perWeek * (days / 7) * 10) / 10 } : {}) }
  }).filter((r) => r.doneCount || r.goalPerWeek)
  return [...projects.sort((a, b) => b.minutes - a.minutes), ...res]
}

/** Texte court de « où va mon temps ». */
export function timeShareText(xs: TimeShare[], days: number): string {
  const p = xs.filter((x) => x.kind === 'project')
  const r = xs.filter((x) => x.kind === 'resolution')
  const total = p.reduce((x, y) => x + y.minutes, 0)
  const lines = [
    p.length ? `Sur ${days} jours, ${h(total)} sur tes projets : ${p.slice(0, 4).map((x) => `${x.name} ${h(x.minutes)} (${Math.round((x.minutes / total) * 100)} %)`).join(', ')}.` : `Sur ${days} jours, aucun temps rattaché à un projet (focus, tâches faites avec durée, rendez-vous).`,
    ...r.map((x) => `${x.name} : ${x.doneCount ?? 0}${x.goalPerWeek ? ` sur ${x.goalPerWeek} visé${x.goalPerWeek > 1 ? 's' : ''}` : ''}${x.goalPerWeek && (x.doneCount ?? 0) < x.goalPerWeek ? ' ⚠︎' : ''}`),
  ]
  return lines.join('\n')
}

