/**
 * Contrôles de qualité des données (V0.21) : règles pures, testées, sans base de données.
 * Jarvis les passe régulièrement (une fois par jour) et propose de corriger ce qui cloche,
 * seul (autonomie « Autonome ») ou après ton accord.
 */
import { addDays, differenceInCalendarDays, endOfDay, isSameDay, startOfDay } from 'date-fns'
import type { InboxItem, Note, Project, Resolution, ResolutionEntry, Task, ThreadSession } from '../../db/types'
import { findDuplicates } from './duplicates'
import { goalProgress } from './goals'
import { estimateMinutes, fmtDuration } from './plan'
import type { CalEvent } from './dashboard'
import { stripTaskOrder } from '../jarvis/parse'
import { firstLine } from '../../lib/markdown'

export type CheckId =
  | 'taskNoProject' | 'noteNoProject' | 'taskNoLevels' | 'stale' | 'snoozedOften' | 'duplicates'
  | 'longTitle' | 'instructionTitle' | 'deadlinePassed' | 'projectEmpty' | 'projectAsleep'
  | 'threadNeverStarted' | 'emptyNote' | 'overlap' | 'overload' | 'tooManyToday' | 'inboxOld'
  | 'goalBehind' | 'criticalNoDate' | 'projectPastTarget' | 'doneProjectOpenTasks'
  | 'blockerLate' | 'brokenDependency' | 'deepInvaded' | 'bigTaskNoSteps' | 'contradiction' | 'outdatedNote' | 'noteNoTitle'

export type CheckLevel = 'fix' | 'warn' | 'info'

/** Comment corriger : l'IA (classer, compléter), une règle locale, ou à toi de voir. */
export type FixKind = 'ai' | 'local' | 'manual'

export interface Finding {
  id: CheckId
  level: CheckLevel
  title: string
  detail: string
  /** Objets concernés (au plus 30). */
  items: Array<{ type: 'task' | 'note' | 'project' | 'inbox' | 'resolution'; id: string; label: string }>
  fix: FixKind
}

export interface CheckInput {
  tasks: Task[]
  notes: Note[]
  projects: Project[]
  inbox?: InboxItem[]
  sessions?: ThreadSession[]
  resolutions?: Resolution[]
  entries?: ResolutionEntry[]
  events?: CalEvent[]
  /** Journée de travail pour la charge (heures). */
  dayHours?: [number, number]
}

const live = (t: Task) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')
const cap = <T,>(a: T[]) => a.slice(0, 30)
const tItem = (t: Task) => ({ type: 'task' as const, id: t.id, label: t.title })
/** Nom d'une note : son titre, sinon sa première ligne (pas « Sans titre » quand on peut faire mieux). */
const nLabel = (n: Pick<Note, 'title' | 'body'>) => n.title.trim() || firstLine(n.body).slice(0, 60) || 'Note vide'
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`

/** Mots qui trahissent une consigne restée dans le titre (« pour moi », « rappelle-moi », « mets… »). */
const INSTRUCTION = /\b(?:rappelle[- ]moi|mets?[- ]moi|cr[ée]{1,2}r?[- ]?(?:moi)?\s+une\s+t[âa]che|ajoute[- ]moi|peux[- ]tu|pourrais[- ]tu|il faut que tu|n'oublie pas de me)\b/i

export function checkData(input: CheckInput, now: Date): Finding[] {
  const { tasks, notes, projects, inbox = [], sessions = [], resolutions = [], entries = [], events = [] } = input
  const out: Finding[] = []
  const add = (f: Omit<Finding, 'items'> & { items: Finding['items'] }) => { if (f.items.length) out.push({ ...f, items: cap(f.items) }) }
  const open = tasks.filter(live)
  const liveProjects = projects.filter((p) => !p.deletedAt)
  const projectIds = new Set(liveProjects.map((p) => p.id))
  const liveNotes = notes.filter((n) => !n.deletedAt)

  // 1. Tout objet a un projet (si tu en as au moins un)
  if (liveProjects.length) {
    const orphan = open.filter((t) => !t.projectId || !projectIds.has(t.projectId))
    add({ id: 'taskNoProject', level: 'fix', fix: 'ai', title: `${plural(orphan.length, 'tâche')} sans projet`, detail: 'Jarvis peut les ranger dans le bon projet (ou en créer un).', items: orphan.map(tItem) })
    const orphanNotes = liveNotes.filter((n) => !n.projectId || !projectIds.has(n.projectId))
    add({ id: 'noteNoProject', level: 'fix', fix: 'ai', title: `${plural(orphanNotes.length, 'note')} sans projet`, detail: 'Jarvis peut les rattacher au projet qui leur correspond.', items: orphanNotes.map((n) => ({ type: 'note', id: n.id, label: nLabel(n) })) })
  }

  // 2. Toute tâche a une importance et une urgence choisies (pas les valeurs par défaut)
  // Les étapes suivent la tâche découpée : pas d'estimation à part (V0.46.2)
  const noLevels = open.filter((t) => t.kind === 'task' && !t.parentId && (t.importanceSource !== 'user' || t.urgencySource !== 'user'))
  add({ id: 'taskNoLevels', level: 'fix', fix: 'ai', title: `${plural(noLevels.length, 'tâche')} sans importance ni urgence choisies`, detail: 'Les niveaux par défaut faussent le tri du Cockpit. Jarvis peut les estimer.', items: noLevels.map(tItem) })

  // 3. Titres : trop longs, ou consigne restée dedans
  const instr = open.filter((t) => INSTRUCTION.test(t.title) || stripTaskOrder(t.title) !== t.title.trim())
  add({ id: 'instructionTitle', level: 'fix', fix: 'ai', title: `${plural(instr.length, 'titre')} qui contiennent encore une consigne`, detail: 'Ex. « Rappelle-moi de… ». Jarvis peut ne garder que l’action.', items: instr.map(tItem) })
  const long = open.filter((t) => !instr.includes(t) && t.title.length > 90)
  add({ id: 'longTitle', level: 'warn', fix: 'ai', title: `${plural(long.length, 'titre')} trop longs`, detail: 'Un titre court se lit d’un coup d’œil ; le reste peut aller dans les détails.', items: long.map(tItem) })

  // 4. Doublons
  const dups = findDuplicates(tasks)
  add({ id: 'duplicates', level: 'fix', fix: 'local', title: `${plural(dups.length, 'doublon')} de tâches`, detail: 'Même chose notée plusieurs fois. Fusionner garde la plus ancienne et ses réglages.', items: dups.flatMap((g) => [tItem(g.keep), ...g.drop.map(tItem)]) })

  // 5. Retards et reports
  const stale = open.filter((t) => t.kind === 'task' && t.dueAt && differenceInCalendarDays(now, new Date(t.dueAt)) > 7)
  add({ id: 'stale', level: 'warn', fix: 'ai', title: `${plural(stale.length, 'tâche')} en retard de plus d’une semaine`, detail: 'Replanifier, découper, ou abandonner : une tâche qui traîne pèse sans avancer.', items: stale.map(tItem) })
  const snoozed = open.filter((t) => t.snoozeCount >= 3)
  add({ id: 'snoozedOften', level: 'warn', fix: 'manual', title: `${plural(snoozed.length, 'tâche')} reportées 3 fois ou plus`, detail: 'Souvent trop grosse ou pas claire : à reformuler ou à découper toi-même (« Jarvis, découpe … »).', items: snoozed.map(tItem) })
  const passed = open.filter((t) => t.hardDeadline && new Date(t.hardDeadline) < now)
  add({ id: 'deadlinePassed', level: 'fix', fix: 'manual', title: `${plural(passed.length, 'date limite dépassée', 'dates limites dépassées')}`, detail: 'Fait (à cocher), à renégocier, ou abandonné ?', items: passed.map(tItem) })
  const critNoDate = open.filter((t) => t.kind === 'task' && t.importance === 3 && t.urgency === 3 && !t.dueAt && !t.hardDeadline)
  add({ id: 'criticalNoDate', level: 'warn', fix: 'ai', title: `${plural(critNoDate.length, 'tâche critique', 'tâches critiques')} sans date`, detail: 'Critique mais jamais calée : Jarvis peut lui trouver un créneau.', items: critNoDate.map(tItem) })

  // 6. Projets
  const openByProject = new Map<string, number>()
  for (const t of open) if (t.projectId) openByProject.set(t.projectId, (openByProject.get(t.projectId) ?? 0) + 1)
  const lastTouch = new Map<string, number>()
  const touch = (pid: string | undefined, iso: string) => { if (pid) lastTouch.set(pid, Math.max(lastTouch.get(pid) ?? 0, new Date(iso).getTime())) }
  for (const t of tasks) if (!t.deletedAt) touch(t.projectId, t.updatedAt ?? t.createdAt)
  for (const n of liveNotes) touch(n.projectId, n.updatedAt ?? n.createdAt)
  const active = liveProjects.filter((p) => p.status === 'active')
  const empty = active.filter((p) => !openByProject.get(p.id))
  add({ id: 'projectEmpty', level: 'warn', fix: 'ai', title: `${plural(empty.length, 'projet actif', 'projets actifs')} sans prochaine action`, detail: 'Un projet actif a besoin d’au moins une tâche ouverte. Jarvis peut proposer la suivante.', items: empty.map((p) => ({ type: 'project', id: p.id, label: p.name })) })
  const asleep = active.filter((p) => openByProject.get(p.id) && now.getTime() - (lastTouch.get(p.id) ?? new Date(p.createdAt).getTime()) > 30 * 864e5)
  add({ id: 'projectAsleep', level: 'info', fix: 'manual', title: `${plural(asleep.length, 'projet actif', 'projets actifs')} sans mouvement depuis 30 jours`, detail: 'Le mettre en pause allège le Cockpit.', items: asleep.map((p) => ({ type: 'project', id: p.id, label: p.name })) })
  const pastTarget = active.filter((p) => p.targetDate && new Date(p.targetDate) < startOfDay(now))
  add({ id: 'projectPastTarget', level: 'warn', fix: 'manual', title: `${plural(pastTarget.length, 'projet')} au-delà de sa date cible`, detail: 'Terminé, ou nouvelle date ?', items: pastTarget.map((p) => ({ type: 'project', id: p.id, label: p.name })) })
  const doneOpen = liveProjects.filter((p) => p.status === 'done' && openByProject.get(p.id))
  add({ id: 'doneProjectOpenTasks', level: 'warn', fix: 'manual', title: `${plural(doneOpen.length, 'projet terminé', 'projets terminés')} avec des tâches ouvertes`, detail: 'Les cocher, les déplacer, ou rouvrir le projet.', items: doneOpen.map((p) => ({ type: 'project', id: p.id, label: p.name })) })

  // 7. Fils continus jamais commencés (créés il y a plus de 14 jours)
  const withSession = new Set(sessions.map((s) => s.taskId))
  const never = open.filter((t) => t.kind === 'thread' && !withSession.has(t.id) && !t.lastSessionAt && differenceInCalendarDays(now, new Date(t.createdAt)) > 14)
  add({ id: 'threadNeverStarted', level: 'info', fix: 'manual', title: `${plural(never.length, 'fil continu', 'fils continus')} jamais commencés`, detail: 'Une première séance de 10 minutes, ou le retirer.', items: never.map(tItem) })

  // 8. Notes vides
  const emptyNotes = liveNotes.filter((n) => !n.body.replace(/<[^>]*>|\s|&nbsp;/g, '') && !n.attachmentIds.length && differenceInCalendarDays(now, new Date(n.createdAt)) >= 1)
  add({ id: 'emptyNote', level: 'info', fix: 'local', title: `${plural(emptyNotes.length, 'note vide', 'notes vides')}`, detail: 'Créées puis jamais remplies : à supprimer.', items: emptyNotes.map((n) => ({ type: 'note', id: n.id, label: nLabel(n) })) })

  // 8 bis. Notes sans titre (V0.46) : Jarvis les titre seul (Haiku), au contrôle quotidien
  const untitled = liveNotes.filter((n) => !n.title.trim() && firstLine(n.body).trim())
  add({ id: 'noteNoTitle', level: 'info', fix: 'local', title: `${plural(untitled.length, 'note')} sans titre`, detail: 'Jarvis leur en donne un tout seul (2 à 6 mots), avec Annuler.', items: untitled.map((n) => ({ type: 'note', id: n.id, label: nLabel(n) })) })

  // 9. Calendrier : chevauchements et charge du jour
  const today = open.filter((t) => t.timed && t.dueAt && isSameDay(new Date(t.dueAt), now))
  const blocks = [
    ...today.map((t) => ({ id: t.id, label: t.title, type: 'task' as const, s: new Date(t.dueAt!).getTime(), e: new Date(t.dueAt!).getTime() + estimateMinutes(t) * 60_000 })),
    ...events.filter((e) => !e.allDay && isSameDay(new Date(e.start), now)).map((e) => ({ id: e.id, label: e.title, type: null, s: new Date(e.start).getTime(), e: new Date(e.end).getTime() })),
  ].sort((a, b) => a.s - b.s)
  const clash = new Map<string, Finding['items'][number]>()
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length && blocks[j].s < blocks[i].e; j++) {
      for (const b of [blocks[i], blocks[j]]) if (b.type) clash.set(b.id, { type: 'task', id: b.id, label: b.label })
    }
  }
  add({ id: 'overlap', level: 'warn', fix: 'ai', title: `${plural(clash.size, 'tâche calée', 'tâches calées')} en conflit aujourd’hui`, detail: 'Elles se chevauchent avec un rendez-vous ou entre elles. Jarvis peut les décaler.', items: [...clash.values()] })

  const [h0, h1] = input.dayHours ?? [8, 20]
  const eod = endOfDay(now)
  const dueToday = open.filter((t) => t.kind === 'task' && ((t.dueAt && new Date(t.dueAt) <= eod) || (t.hardDeadline && new Date(t.hardDeadline) <= eod)))
  const need = dueToday.reduce((s, t) => s + estimateMinutes(t), 0)
  const startMs = Math.max(now.getTime(), startOfDay(now).getTime() + h0 * 3600_000)
  const endMs = startOfDay(now).getTime() + h1 * 3600_000
  const busy = events.filter((e) => !e.allDay).reduce((s, e) => {
    const a = Math.max(new Date(e.start).getTime(), startMs)
    const b = Math.min(new Date(e.end).getTime(), endMs)
    return s + Math.max(0, b - a) / 60_000
  }, 0)
  const free = Math.max(0, (endMs - startMs) / 60_000 - busy)
  if (dueToday.length && need > free * 1.1 && need - free >= 30) {
    add({ id: 'overload', level: 'warn', fix: 'ai', title: `Journée trop chargée : ${fmtDuration(Math.round(need))} prévues pour ${fmtDuration(Math.round(free))} libres`, detail: 'Jarvis peut repousser ce qui peut attendre à demain ou plus tard.', items: dueToday.sort((a, b) => a.importance - b.importance).map(tItem) })
  } else if (dueToday.length > 12) {
    add({ id: 'tooManyToday', level: 'info', fix: 'ai', title: `${dueToday.length} tâches pour aujourd’hui`, detail: 'Au-delà d’une douzaine, la liste décourage plus qu’elle n’aide.', items: dueToday.map(tItem) })
  }

  // 9 bis. Dépendances (V0.22) : une tâche en retard qui en bloque d'autres ; une dépendance vers une tâche supprimée
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const waiting = new Map<string, number>()
  for (const t of open) for (const b of t.blockedBy ?? []) waiting.set(b, (waiting.get(b) ?? 0) + 1)
  const blockerLate = open.filter((t) => waiting.get(t.id) && ((t.dueAt && new Date(t.dueAt) < startOfDay(now)) || (t.hardDeadline && new Date(t.hardDeadline) < now)))
  add({ id: 'blockerLate', level: 'warn', fix: 'manual', title: `${plural(blockerLate.length, 'tâche en retard', 'tâches en retard')} qui en bloque${blockerLate.length > 1 ? 'nt' : ''} d’autres`, detail: 'Tant qu’elle n’est pas faite, la suite attend : à faire en premier.', items: blockerLate.map(tItem) })
  const broken = open.filter((t) => (t.blockedBy ?? []).some((b) => { const x = byId.get(b); return !x || Boolean(x.deletedAt) }))
  add({ id: 'brokenDependency', level: 'fix', fix: 'local', title: `${plural(broken.length, 'tâche')} qui attend${broken.length > 1 ? 'ent' : ''} une tâche supprimée`, detail: 'La dépendance ne sert plus : Jarvis la retire.', items: broken.map(tItem) })
  // Grosse tâche jamais découpée (2 h ou plus, ou reportée 2 fois), sans étapes
  const hasSteps = new Set(tasks.filter((t) => t.parentId && !t.deletedAt).map((t) => t.parentId!))
  const big = open.filter((t) => t.kind === 'task' && !t.parentId && !hasSteps.has(t.id) && (estimateMinutes(t) >= 120 || (t.snoozeCount >= 2 && t.importance >= 2)))
  add({ id: 'bigTaskNoSteps', level: 'info', fix: 'manual', title: `${plural(big.length, 'grosse tâche', 'grosses tâches')} à découper`, detail: 'Des étapes de 15 à 60 min se lancent plus facilement : demande « Jarvis, découpe … » si tu veux.', items: big.map(tItem) })

  // 10. Inbox qui traîne
  const oldInbox = inbox.filter((i) => !i.deletedAt && i.status === 'new' && differenceInCalendarDays(now, new Date(i.createdAt)) > 3)
  add({ id: 'inboxOld', level: 'warn', fix: 'ai', title: `${plural(oldInbox.length, 'entrée')} dans l’Inbox depuis plus de 3 jours`, detail: 'Jarvis peut les ranger (tâche, note, liste) ou les écarter.', items: oldInbox.map((i) => ({ type: 'inbox', id: i.id, label: (i.text ?? i.url ?? 'Entrée').slice(0, 80) })) })

  // 11. Objectifs de suivi en retard
  const behind = resolutions.filter((r) => !r.deletedAt && r.goal).filter((r) => goalProgress(entries.filter((e) => e.resolutionId === r.id), r.goal!, now).status === 'behind')
  add({ id: 'goalBehind', level: 'info', fix: 'manual', title: `${plural(behind.length, 'objectif')} en retard`, detail: 'Un créneau cette semaine pour rattraper ?', items: behind.map((r) => ({ type: 'resolution', id: r.id, label: r.name })) })

  const order: Record<CheckLevel, number> = { fix: 0, warn: 1, info: 2 }
  return out.sort((a, b) => order[a.level] - order[b.level])
}

/**
 * Score de santé des données, sur 100 : la part des objets sans souci, chaque objet compté une fois
 * avec son souci le plus grave (à corriger 1, à revoir 0,5, pour info 0,2).
 */
export function healthScore(findings: Finding[], totalObjects: number): number {
  if (!totalObjects) return 100
  const weight: Record<CheckLevel, number> = { fix: 1, warn: 0.5, info: 0.2 }
  const worst = new Map<string, number>()
  for (const f of findings) for (const it of f.items) worst.set(it.id, Math.max(worst.get(it.id) ?? 0, weight[f.level]))
  const bad = [...worst.values()].reduce((s, w) => s + w, 0)
  return Math.max(0, Math.round(100 - (bad / Math.max(totalObjects, worst.size)) * 100))
}

/** Résumé d'une ligne pour Jarvis (journal, briefing). */
export function checkSummary(findings: Finding[]): string {
  if (!findings.length) return 'Données propres : rien à signaler.'
  const top = findings.slice(0, 3).map((f) => f.title.charAt(0).toLowerCase() + f.title.slice(1))
  return `Contrôle des données : ${top.join(', ')}${findings.length > 3 ? ` (+${findings.length - 3} autres points)` : ''}.`
}

/** Les tâches que l'IA peut corriger (classer, niveaux, titres, retards, conflits). */
export function aiFixableTaskIds(findings: Finding[]): string[] {
  const ids = new Set<string>()
  for (const f of findings) if (f.fix === 'ai') for (const it of f.items) if (it.type === 'task') ids.add(it.id)
  return [...ids].slice(0, 25)
}

export const nextCheckDue = (lastIso: string | undefined, now: Date) => !lastIso || addDays(new Date(lastIso), 1) <= now

export interface DayLoad { day: Date; need: number; free: number; tasks: number; ratio: number }

/**
 * Charge réaliste des 7 prochains jours (V0.21) : minutes prévues (durées estimées des tâches du jour)
 * face au temps libre (journée de travail moins les rendez-vous). Aujourd'hui part de maintenant.
 */
export function weekLoad(tasks: Task[], events: CalEvent[], now: Date, dayHours: [number, number] = [8, 20], days = 7): DayLoad[] {
  const open = tasks.filter((t) => live(t) && t.kind === 'task')
  const out: DayLoad[] = []
  for (let i = 0; i < days; i++) {
    const day = startOfDay(addDays(now, i))
    const eod = endOfDay(day)
    const mine = open.filter((t) => {
      const due = t.dueAt ?? t.hardDeadline
      if (!due) return false
      const d = new Date(due)
      // Le retard compte pour aujourd'hui
      return i === 0 ? d <= eod : isSameDay(d, day)
    })
    const s = Math.max(i === 0 ? now.getTime() : 0, day.getTime() + dayHours[0] * 3600_000)
    const e = day.getTime() + dayHours[1] * 3600_000
    const busy = events.filter((ev) => !ev.allDay).reduce((acc, ev) => acc + Math.max(0, Math.min(new Date(ev.end).getTime(), e) - Math.max(new Date(ev.start).getTime(), s)) / 60_000, 0)
    const free = Math.max(0, Math.round((e - s) / 60_000 - busy))
    const need = mine.reduce((acc, t) => acc + estimateMinutes(t), 0)
    out.push({ day, need, free, tasks: mine.length, ratio: free ? need / free : need ? 9 : 0 })
  }
  return out
}
