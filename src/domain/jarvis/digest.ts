/**
 * Digest du matin et du soir (V0.22), écrits par Jarvis dans sa conversation, une fois par jour chacun.
 * - Matin (dès 6 h) : les 1 à 3 priorités, les vigilances (retards, conflits, journée trop chargée, deep work grignoté),
 *   le premier rendez-vous ; proposition « Organiser ma journée ».
 * - Soir (dès 18 h) : le bilan (fait, suivis avancés), ce qui reste avec « Tout reporter à demain » (sans friction),
 *   et la préparation de demain (premier rendez-vous, priorités pressenties) ; proposition « Organiser demain ».
 * Règles pures : `morningDigest` / `eveningDigest` ; le passage à l'acte est dans run.ts.
 */
import { addDays, isSameDay, startOfDay } from 'date-fns'
import type { Resolution, ResolutionEntry, Task } from '../../db/types'
import { dayReview, focusOfDay, type CalEvent } from '../rules/dashboard'
import { threadGauges, threadOfDay } from '../rules/matrix'
import { checkData } from '../rules/checkups'
import { estimateMinutes, fmtDuration } from '../rules/plan'

export interface DigestInput { tasks: Task[]; events: CalEvent[]; resolutions: Resolution[]; entries: ResolutionEntry[] }
export interface Digest { kind: 'morning' | 'evening'; text: string; options: string[]; leftIds: string[] }

export const OPT_PLAN_TODAY = 'Organiser ma journée'
export const OPT_PLAN_TOMORROW = 'Organiser demain'
export const OPT_POSTPONE = 'Tout reporter à demain'

const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`
const meetings = (events: CalEvent[], day: Date) => events.filter((e) => !e.allDay && !e.id.startsWith('deep:') && !e.id.startsWith('cctask:') && !/^🎯/.test(e.title) && isSameDay(new Date(e.start), day))
  .sort((a, b) => a.start.localeCompare(b.start))

export function morningDigest(d: DigestInput, now: Date): Digest {
  // Les fils ont leur propre phrase : ils ne disputent plus une place aux tâches
  const focus = focusOfDay(d.tasks.filter((t) => t.kind === 'task'), now, 3)
  const gauges = threadGauges(d.tasks, now)
  const thread = threadOfDay(gauges, now)
  const others = gauges.filter((g) => g.late).length - 1
  const evs = meetings(d.events, now).filter((e) => new Date(e.end) > now)
  const findings = checkData({ tasks: d.tasks, notes: [], projects: [], events: d.events }, now)
  const vig: string[] = []
  const late = d.tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.hardDeadline && new Date(t.hardDeadline) < addDays(now, 2) && new Date(t.hardDeadline) > now)
  if (late.length) vig.push(`${late.length > 1 ? `${late.length} dates limites` : `date limite « ${late[0].title} »`} d’ici 48 h`)
  for (const f of findings.filter((x) => ['overload', 'overlap', 'deadlinePassed', 'blockerLate'].includes(x.id))) vig.push(f.title.charAt(0).toLowerCase() + f.title.slice(1))
  const parts = [focus.length ? `Priorités : ${focus.map((t, i) => `${i + 1}. ${t.title}`).join(' ; ')}.` : thread ? 'Rien d’urgent aujourd’hui.' : 'Rien d’urgent aujourd’hui : avance un fil continu ou prends de l’avance.']
  if (thread) parts.push(`Fil du jour, en retard : ${thread.task.title} (${thread.days} j sans séance)${others > 0 ? `, et ${others} autre${others > 1 ? 's' : ''} en attente` : ''}.`)
  if (evs.length) parts.push(`${evs.length > 1 ? `${evs.length} rendez-vous, le premier` : 'Rendez-vous'} : ${evs[0].title} à ${hm(new Date(evs[0].start))}.`)
  if (vig.length) parts.push(`Vigilance : ${vig.slice(0, 3).join(' ; ')}.`)
  return { kind: 'morning', text: `Bonjour. ${parts.join(' ')}`, options: [OPT_PLAN_TODAY], leftIds: [] }
}

export function eveningDigest(d: DigestInput, now: Date): Digest {
  const r = dayReview(d.tasks, d.resolutions, d.entries, now)
  const tomorrow = startOfDay(addDays(now, 1))
  const evs = meetings(d.events, tomorrow)
  const nextFocus = focusOfDay(d.tasks, new Date(tomorrow.getTime() + 8 * 3600_000), 3).filter((t) => !r.leftToday.some((x) => x.id === t.id))
  const parts: string[] = []
  parts.push(r.done.length ? `Fait aujourd’hui : ${r.done.length} tâche${r.done.length > 1 ? 's' : ''}${r.done.length <= 3 ? ` (${r.done.map((t) => t.title).join(', ')})` : ''}.` : 'Aucune tâche cochée aujourd’hui.')
  if (r.progressed.length) parts.push(`Suivis avancés : ${r.progressed.join(', ')}.`)
  if (r.leftToday.length) parts.push(`Reste ${r.leftToday.length} chose${r.leftToday.length > 1 ? 's' : ''} (${fmtDuration(r.leftToday.reduce((a, t) => a + estimateMinutes(t), 0))}) : je peux tout reporter à demain.`)
  const prep: string[] = []
  if (evs.length) prep.push(`premier rendez-vous ${evs[0].title} à ${hm(new Date(evs[0].start))}`)
  if (nextFocus.length) prep.push(`à prévoir : ${nextFocus.slice(0, 2).map((t) => t.title).join(', ')}`)
  if (prep.length) parts.push(`Demain : ${prep.join(' ; ')}.`)
  return { kind: 'evening', text: `Bilan du jour. ${parts.join(' ')}`, options: [...(r.leftToday.length ? [OPT_POSTPONE] : []), OPT_PLAN_TOMORROW], leftIds: r.leftToday.map((t) => t.id) }
}

/** Quel digest est dû maintenant (null si aucun, ou déjà fait). */
export function dueDigest(now: Date, last: { morning?: string; evening?: string }): 'morning' | 'evening' | null {
  const day = now.toDateString()
  const h = now.getHours()
  if (h >= 18 && h < 24 && last.evening !== day) return 'evening'
  if (h >= 6 && h < 12 && last.morning !== day) return 'morning'
  return null
}
