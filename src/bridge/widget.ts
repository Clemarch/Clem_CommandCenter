/**
 * Widget de l'écran d'accueil (V0.6) : le Cockpit dépose un petit résumé du jour dans le casier
 * « widget » de la boîte aux lettres ; le script Scriptable « Cockpit Widget » l'affiche.
 * V0.37 : le Worker le recopie aussi dans ton Google Drive (« Cockpit widget.json ») pour le widget Claude,
 * avec en plus les tâches en attente, les fils continus et les projets qui finissent bientôt.
 * Les données restent sur l'iPhone : seul ce résumé (titres du focus et de l'agenda) passe par le Worker.
 */
import { format } from 'date-fns'
import type { Task } from '../db/types'
import { differenceInCalendarDays } from 'date-fns'
import { withProgram, type ProgramTrip } from '../domain/program'
import { agendaOfDay, focusOfDay, radar, streakCards, type CalEvent } from '../domain/rules/dashboard'
import { threadGauges } from '../domain/rules/matrix'
import { isWaitingTask } from '../domain/situation'
import { currentDb, getMeta, setMeta } from '../domain/actions'
import { entriesHere } from '../domain/entries'
import { shortHash } from './remindersBridge'
import type { SyncConfig } from './mailbox'
import { hereSnapshot, type Here } from '../domain/here'
import type { List, ListItem } from '../db/types'
import { lockItems, PINS, type LockItem } from '../domain/lock'

/** V0.39.1 : pastille du widget : 0 dans les temps (vert), 1 un peu en retard (orange), 2 très à la bourre (rouge). */
export type Pressure = 0 | 1 | 2

export interface WidgetSnapshot {
  at: string
  day: string
  /** V0.91 : `k` = fil continu (le widget dit « Fil continu » ou « Tâche »). */
  focus: Array<{ t: string; due?: string; p?: Pressure; k?: 1 }>
  /** V0.44 : `at` = début (ISO), pour le compte à rebours de l'écran verrouillé. */
  next: Array<{ h: string; t: string; ev?: 1; p?: Pressure; at?: string; k?: 1 }>
  inbox: number
  late: number
  alerts: string[]
  streaks: Array<{ n: string; c: number; ok: 0 | 1 }>
  /** V0.37 : en attente de quelqu'un (titre, jours d'attente). */
  wait?: Array<{ t: string; d: number; p?: Pressure }>
  /** V0.37 : fils continus (nom, jours depuis la dernière séance, à reprendre maintenant). */
  threads?: Array<{ n: string; d: number; due: 0 | 1; p?: Pressure }>
  /** V0.37 : projets datés qui finissent dans les 14 jours (nom, jours restants, tâches ouvertes). */
  ends?: Array<{ n: string; d: number; open: number; p?: Pressure }>
  /** V0.44 : ce qu'il y a à faire par lieu (courses, pharmacie…), pour le script « Cockpit Ici ». */
  here?: Here
  /** V0.85 : écran verrouillé, à faire maintenant ou en retard (`domain/lock.ts`). */
  lock?: LockItem[]
  /** V0.88 : nombre de cartes Rappels à épingler (absent : aucune). */
  pins?: number
}

const DAY = 86_400_000
/** V0.91 : titres presque toujours entiers (60 les coupait au milieu d'un mot) ; le widget passe à la ligne. */
const TITLE = 120
/**
 * Retard d'une tâche, pesé par son importance :
 * - rouge : échéance ferme dépassée, ou en retard et importante (ou de 3 jours et plus), ou reportée 3 fois et importante ;
 * - orange : en retard, échéance ferme dans les 24 h pour une tâche importante, ou reportée 3 fois ;
 * - vert : dans les temps.
 */
export function taskPressure(t: Task, now: Date): Pressure {
  const important = Math.max(t.importance, t.urgency) >= 2
  const hard = t.hardDeadline ? new Date(t.hardDeadline).getTime() : undefined
  const due = t.dueAt ? new Date(t.dueAt) : undefined
  const lateDays = due ? differenceInCalendarDays(now, due) : 0
  if (hard !== undefined && hard < now.getTime()) return 2
  if (lateDays > 0 && (important || lateDays >= 3)) return 2
  if (t.snoozeCount >= 3 && important) return 2
  if (lateDays > 0 || t.snoozeCount >= 3) return 1
  if (hard !== undefined && important && hard - now.getTime() < DAY) return 1
  return 0
}
/** Attendre quelqu'un : une semaine (ou 3 jours si c'est important) commence à peser. */
const waitPressure = (d: number, important: boolean): Pressure => (d >= 7 ? (important ? 2 : 1) : d >= 3 && important ? 1 : 0)
/** Un projet qui finit : rouge à 2 jours avec du travail ouvert, orange à 7 jours avec plus de 3 tâches. */
const endPressure = (d: number, open: number): Pressure => (d <= 2 && open > 0 ? 2 : d <= 7 && open > 3 ? 1 : 0)

export function widgetSnapshot(input: { tasks: Task[]; events: CalEvent[]; inbox: number; resolutions: Parameters<typeof streakCards>[0]; entries: Parameters<typeof streakCards>[1]; projects: Parameters<typeof radar>[0]['projects']; lists?: List[]; items?: ListItem[]; weather?: string[]; cards?: boolean }, now: Date): WidgetSnapshot {
  const hm = (d: Date) => format(d, 'HH:mm')
  const focusTasks = focusOfDay(input.tasks, now)
  // V0.45 : un fil continu déjà au focus (ou à l'agenda) n'est pas répété dans « fils » (le widget Claude l'affichait deux fois)
  const inFocus = new Set(focusTasks.map((t) => t.id))
  const focus = focusTasks.map((t) => ({ t: t.title.slice(0, TITLE), ...(t.kind === 'thread' ? { k: 1 as const } : {}), ...(t.dueAt && new Date(t.dueAt).toDateString() === now.toDateString() ? { due: hm(new Date(t.dueAt)) } : {}), p: taskPressure(t, now) }))
  const byId = new Map(input.tasks.map((t) => [t.id, t]))
  const a = agendaOfDay(input.tasks, now, { events: input.events })
  const shown = a.items.filter((i) => i.end > now).slice(0, 6)
  for (const i of shown) if (i.kind !== 'event') inFocus.add(i.id)
  const next = shown.map((i) => { const task = i.kind === 'event' ? undefined : byId.get(i.id); return { h: hm(i.kind === 'deadline' ? i.end : i.start), t: i.title.slice(0, TITLE), ...(i.kind === 'event' ? { ev: 1 as const } : {}), ...(task?.kind === 'thread' ? { k: 1 as const } : {}), p: task ? taskPressure(task, now) : 0 as Pressure, at: (i.kind === 'deadline' ? i.end : i.start).toISOString() } })
  const late = input.tasks.filter((t) => t.kind === 'task' && t.status === 'active' && ((t.hardDeadline && new Date(t.hardDeadline) < now) || (t.dueAt && new Date(t.dueAt) < new Date(now.getFullYear(), now.getMonth(), now.getDate())))).length + threadGauges(input.tasks, now).filter((g) => g.late).length
  // V0.44 : une alerte météo sur une sortie passe en tête des alertes
  const r = [...(input.weather ?? []), ...radar({ tasks: input.tasks, projects: input.projects, resolutions: input.resolutions, entries: input.entries, now }).filter((x) => x.tone === 'alert').map((x) => `${x.label} · ${x.detail}`)].slice(0, 2).map((x) => x.slice(0, 70))
  const streaks = streakCards(input.resolutions, input.entries, now).filter((c) => c.state).slice(0, 3).map((c) => ({ n: c.resolution.name.slice(0, 20), c: c.state!.current, ok: (c.state!.doneThisPeriod ? 1 : 0) as 0 | 1 }))
  const open = input.tasks.filter((t) => !t.deletedAt && t.status === 'active')
  const wait = open.filter((t) => t.kind === 'task' && isWaitingTask(t)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).slice(0, 6)
    .map((t) => { const d = Math.max(0, differenceInCalendarDays(now, new Date(t.updatedAt))); return { t: t.title.slice(0, TITLE), d, p: waitPressure(d, Math.max(t.importance, t.urgency) >= 2) } })
  // Un fil en attente est en retard, sans degré : rouge
  const threads = threadGauges(input.tasks, now).filter((g) => !inFocus.has(g.task.id))
    .map((g) => ({ n: g.task.title.slice(0, TITLE), d: g.days, due: (g.late ? 1 : 0) as 0 | 1, p: (g.late ? 2 : 0) as Pressure }))
    .sort((a, b) => b.due - a.due || b.d - a.d).slice(0, 6)
  const ends = input.projects.filter((p) => !p.deletedAt && p.status === 'active' && p.targetDate).map((p) => { const d = differenceInCalendarDays(new Date(p.targetDate!), now), n = open.filter((t) => t.projectId === p.id).length; return { n: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`.slice(0, TITLE), d, open: n, p: endPressure(d, n) } })
    .filter((p) => p.d >= 0 && p.d <= 14).sort((a, b) => a.d - b.d).slice(0, 3)
  const here = input.lists && input.items ? hereSnapshot({ tasks: input.tasks, lists: input.lists, items: input.items }) : undefined
  return { at: now.toISOString(), day: format(now, 'yyyy-MM-dd'), focus, next, inbox: input.inbox, late, alerts: r, streaks, wait, threads, ends, lock: lockItems(input.tasks, now), ...(input.cards ? { pins: PINS } : {}), ...(here && Object.keys(here).length ? { here } : {}) }
}

let last: Promise<unknown> = Promise.resolve()

/** Dépose le résumé s'il a changé (ou au changement de jour). Un dépôt à la fois : un ancien résumé n'écrase jamais le nouveau. */
export function pushWidget(cfg: SyncConfig, now?: Date, keepalive = false): Promise<boolean> {
  const run = last.then(() => deposit(cfg, now ?? new Date(), keepalive))
  last = run.catch(() => false)
  return run
}

/** V0.91 : une tâche vient de changer (cochée, reportée…) : le widget le sait sans attendre la synchro de 5 minutes. */
export async function pushWidgetNow(): Promise<void> {
  const { getSyncConfig } = await import('./mailbox')
  const cfg = await getSyncConfig()
  if (cfg && navigator.onLine) await pushWidget(cfg).catch(() => false)
}

async function deposit(cfg: SyncConfig, now: Date, keepalive: boolean): Promise<boolean> {
  const db = currentDb()
  const [tasks, projects, resolutions, entries, inbox, cal, lists, items, wx, trips] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), db.resolutions.filter((r) => !r.deletedAt).toArray(),
    entriesHere(), db.inbox.where('status').equals('new').count(), db.meta.get('calendar'),
    db.lists.filter((l) => !l.deletedAt).toArray(), db.listItems.filter((i) => !i.deletedAt && !i.done).toArray(), db.meta.get('weatherAlerts'), db.meta.get('trips'),
  ])
  const weather = ((wx?.value as { alerts?: Array<{ start: string; what: string; title: string; icon: string }> } | undefined)?.alerts ?? [])
    .filter((a) => new Date(a.start).getTime() > now.getTime() && new Date(a.start).getTime() - now.getTime() < 2 * 86_400_000).map((a) => `${a.icon} ${a.what} · ${a.title}`)
  const snap = widgetSnapshot({ tasks, projects, resolutions, entries, inbox, events: withProgram((cal?.value as { events?: CalEvent[] } | undefined)?.events ?? [], Object.values((trips?.value ?? {}) as Record<string, ProgramTrip>)), lists, items, weather, cards: await (await import('../domain/bark')).cardsOn() }, now)
  const fp = shortHash(JSON.stringify({ ...snap, at: '' }) + format(now, 'HH'))
  if (fp === (await getMeta<string>('widgetPushHash'))) return false
  const res = await fetch(`${cfg.url}/box/widget?replace=1`, { method: 'POST', cache: 'no-store', keepalive, body: JSON.stringify(snap), headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'text/plain; charset=utf-8' } })
  if (!res.ok) return false
  await setMeta('widgetPushHash', fp)
  return true
}
