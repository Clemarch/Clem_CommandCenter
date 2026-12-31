/**
 * Écran verrouillé (V0.85) : ce qui est à faire maintenant ou en retard, et les fils en retard. Jamais l'agenda, ni ce qui est pour plus tard.
 * V0.88 : les plus urgentes deviennent des cartes de l'app Rappels (Cockpit Sync), car un rappel qui a une heure reste affiché
 * après un déverrouillage.
 * Le résumé contient aussi ce qui va devenir à faire dans les 7 jours, avec son heure : le widget le montre à temps, même sans ouvrir le Cockpit.
 */
import { addDays, startOfDay } from 'date-fns'
import type { Task } from '../db/types'
import { taskCcid, threadCcid } from '../bridge/remindersBridge'
import { notActionable } from './rules/deps'
import { isWaitingTask } from './situation'
import { compareTasks, quietUntil, sectionOf, threadDueDay } from './rules/matrix'

/** `f` : à montrer à partir de cette heure (absent : tout de suite) ; `d` : en retard à partir de cette heure ; `k` : fil continu ; `i` : identifiant du rappel (absent pour une alarme, qui garde sa propre heure) ; `c` : titre de sa carte, avec le signe de son type. */
export interface LockItem { t: string; f?: string; d?: string; k?: 1; i?: string; c?: string }

const AHEAD_D = 7
const MAX = 12

export function lockItems(tasks: Task[], now: Date): LockItem[] {
  const skip = notActionable(tasks)
  const until = addDays(now, AHEAD_D)
  const all: Array<{ task: Task; from: Date; late?: Date }> = []
  for (const t of tasks) {
    if (t.deletedAt || t.status !== 'active' || skip.has(t.id)) continue
    const due = t.dueAt ? new Date(t.dueAt) : undefined
    if (t.kind === 'thread') {
      const from = due && due > threadDueDay(t) ? due : threadDueDay(t)
      if (from <= until) all.push({ task: t, from, late: from })
      continue
    }
    // Une date choisie ou une échéance lointaine cache la tâche jusqu'à son heure, même critique
    const from = due && due > now ? due : quietUntil(t, now) ?? now
    if (from > until || (from <= now && !['now', 'today'].includes(sectionOf(t, now)))) continue
    const ends = [t.hardDeadline ? new Date(t.hardDeadline) : undefined, due ? startOfDay(addDays(due, 1)) : undefined].filter((x): x is Date => Boolean(x))
    all.push({ task: t, from, ...(ends.length ? { late: new Date(Math.min(...ends.map(Number))) } : {}) })
  }
  const item = ({ task, from, late }: (typeof all)[number]): LockItem => ({ t: task.title.slice(0, 120), ...(from > now ? { f: from.toISOString() } : {}), ...(late ? { d: late.toISOString() } : {}), ...(task.kind === 'thread' ? { k: 1 as const } : {}), ...(task.alarm ? {} : { i: task.kind === 'thread' ? threadCcid(task) : taskCcid(task) }), ...(task.alarm ? {} : { c: `${typeSign(task)} ${cardTitle(task.title)}` }) })
  const isLate = (x: (typeof all)[number]) => Number(Boolean(x.late && x.late <= now))
  const shown = all.filter((x) => x.from <= now).sort((a, b) => isLate(b) - isLate(a) || compareTasks(a.task, b.task))
  const later = all.filter((x) => x.from > now).sort((a, b) => Number(a.from) - Number(b.from))
  return [...shown, ...later.slice(0, MAX)].map(item)
}

/** Nombre de cartes Rappels : ce qui tient sous l'heure sans faire défiler. */
export const PINS = 5

/** V0.96 : les types du widget « Cockpit du jour », en emoji (un titre de rappel n'accepte pas d'icône). Rendez-vous et e-mails ne sont pas des cartes. */
export const TYPE_SIGN = { tache: '⚪️', fil: '🔁', attente: '⏳' } as const
const typeSign = (t: Task) => (t.kind === 'thread' ? TYPE_SIGN.fil : isWaitingTask(t) ? TYPE_SIGN.attente : TYPE_SIGN.tache)

/** Une carte Rappels n'a qu'une ligne : environ 34 caractères après le signe. Sans les petits mots, l'essentiel y tient plus souvent. */
const CARD_MAX = 34
const SMALL = /(?<=\s)(?:(?:le|la|les|un|une|des|du|de|au|aux)\s+|[ld]['’])/giu
const LINKS = /(?<=\s)(?:vers|pour|dans|sur|avec|chez|à)\s+/giu
const MONTHS: Array<[RegExp, string]> = [[/\bjanvier\b/gi, 'janv.'], [/février/gi, 'févr.'], [/\bjuillet\b/gi, 'juil.'], [/\bseptembre\b/gi, 'sept.'], [/\boctobre\b/gi, 'oct.'], [/\bnovembre\b/gi, 'nov.'], [/décembre/gi, 'déc.']]
export function cardTitle(title: string): string {
  if (title.length <= CARD_MAX) return title
  const short = MONTHS.reduce((t, [re, to]) => t.replace(re, to), title.replace(SMALL, '')).trim()
  return short.length <= CARD_MAX ? short : short.replace(LINKS, '')
}
