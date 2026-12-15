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
import { agendaOfDay, focusOfDay, radar, streakCards, type CalEvent } from '../domain/rules/dashboard'
import { threadIsDue } from '../domain/rules/matrix'
import { isWaitingTask } from '../domain/situation'
import { currentDb, getMeta, setMeta } from '../domain/actions'
import { shortHash } from './remindersBridge'
import type { SyncConfig } from './mailbox'

export interface WidgetSnapshot {
  at: string
  day: string
  focus: Array<{ t: string; due?: string }>
  next: Array<{ h: string; t: string; ev?: 1 }>
  inbox: number
  late: number
  alerts: string[]
  streaks: Array<{ n: string; c: number; ok: 0 | 1 }>
  /** V0.37 : en attente de quelqu'un (titre, jours d'attente). */
  wait?: Array<{ t: string; d: number }>
  /** V0.37 : fils continus (nom, jours depuis la dernière séance, à reprendre maintenant). */
  threads?: Array<{ n: string; d: number; due: 0 | 1 }>
  /** V0.37 : projets datés qui finissent dans les 14 jours (nom, jours restants, tâches ouvertes). */
  ends?: Array<{ n: string; d: number; open: number }>
}

export function widgetSnapshot(input: { tasks: Task[]; events: CalEvent[]; inbox: number; resolutions: Parameters<typeof streakCards>[0]; entries: Parameters<typeof streakCards>[1]; projects: Parameters<typeof radar>[0]['projects'] }, now: Date): WidgetSnapshot {
  const hm = (d: Date) => format(d, 'HH:mm')
  const focus = focusOfDay(input.tasks, now).map((t) => ({ t: t.title.slice(0, 60), ...(t.dueAt && new Date(t.dueAt).toDateString() === now.toDateString() ? { due: hm(new Date(t.dueAt)) } : {}) }))
  const a = agendaOfDay(input.tasks, now, { events: input.events })
  const next = a.items.filter((i) => i.end > now).slice(0, 6).map((i) => ({ h: hm(i.kind === 'deadline' ? i.end : i.start), t: i.title.slice(0, 60), ...(i.kind === 'event' ? { ev: 1 as const } : {}) }))
  const late = input.tasks.filter((t) => t.status === 'active' && ((t.hardDeadline && new Date(t.hardDeadline) < now) || (t.dueAt && new Date(t.dueAt) < new Date(now.getFullYear(), now.getMonth(), now.getDate())))).length
  const r = radar({ tasks: input.tasks, projects: input.projects, resolutions: input.resolutions, entries: input.entries, now }).filter((x) => x.tone === 'alert').slice(0, 2).map((x) => `${x.label} · ${x.detail}`.slice(0, 70))
  const streaks = streakCards(input.resolutions, input.entries, now).filter((c) => c.state).slice(0, 3).map((c) => ({ n: c.resolution.name.slice(0, 20), c: c.state!.current, ok: (c.state!.doneThisPeriod ? 1 : 0) as 0 | 1 }))
  const open = input.tasks.filter((t) => !t.deletedAt && t.status === 'active')
  const wait = open.filter((t) => t.kind === 'task' && isWaitingTask(t)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).slice(0, 6)
    .map((t) => ({ t: t.title.slice(0, 60), d: Math.max(0, differenceInCalendarDays(now, new Date(t.updatedAt))) }))
  const threads = open.filter((t) => t.kind === 'thread').map((t) => ({ n: t.title.slice(0, 40), d: Math.max(0, differenceInCalendarDays(now, new Date(t.lastSessionAt ?? t.createdAt))), due: (threadIsDue(t, now) ? 1 : 0) as 0 | 1 }))
    .sort((a, b) => b.due - a.due || b.d - a.d).slice(0, 6)
  const ends = input.projects.filter((p) => !p.deletedAt && p.status === 'active' && p.targetDate).map((p) => ({ n: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`.slice(0, 40), d: differenceInCalendarDays(new Date(p.targetDate!), now), open: open.filter((t) => t.projectId === p.id).length }))
    .filter((p) => p.d >= 0 && p.d <= 14).sort((a, b) => a.d - b.d).slice(0, 3)
  return { at: now.toISOString(), day: format(now, 'yyyy-MM-dd'), focus, next, inbox: input.inbox, late, alerts: r, streaks, wait, threads, ends }
}

/** Dépose le résumé s'il a changé (ou au changement de jour). */
export async function pushWidget(cfg: SyncConfig, now: Date = new Date()): Promise<boolean> {
  const db = currentDb()
  const [tasks, projects, resolutions, entries, inbox, cal] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.resolutionEntries.toArray(), db.inbox.where('status').equals('new').count(), db.meta.get('calendar'),
  ])
  const snap = widgetSnapshot({ tasks, projects, resolutions, entries, inbox, events: ((cal?.value as { events?: CalEvent[] } | undefined)?.events ?? []) }, now)
  const fp = shortHash(JSON.stringify({ ...snap, at: '' }) + format(now, 'HH'))
  if (fp === (await getMeta<string>('widgetPushHash'))) return false
  const res = await fetch(`${cfg.url}/box/widget?replace=1`, { method: 'POST', cache: 'no-store', body: JSON.stringify(snap), headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'text/plain; charset=utf-8' } })
  if (!res.ok) return false
  await setMeta('widgetPushHash', fp)
  return true
}
