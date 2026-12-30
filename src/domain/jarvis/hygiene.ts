/**
 * Hygiène des données en continu (V0.46).
 *
 * Chaque jour (au contrôle des données) et avec « Corriger avec Jarvis », Jarvis passe sur ce que Suivi signale :
 * - ce qui ne change que la forme, il le fait seul, avec Annuler : titres des notes, doublons, consignes restées
 *   dans un titre, dépendances mortes, titres trop longs raccourcis (le reste dans les détails), importance et urgence ;
 * - ce qui change le fond, il le prépare et te le présente à cocher (Suivi et conversation) : ranger dans un projet,
 *   regrouper sous un même projet, une nouvelle date, créer un projet.
 *   Jamais de découpage en étapes (V0.46.2) : seulement quand tu le demandes.
 * Ce que tu décoches ou refuses n'est plus reproposé pendant 14 jours.
 * Le réglage d'autonomie compte : « Propose d'abord » met tout à cocher, « Autonome » applique tout sauf les suppressions.
 */
import { currentDb, getMeta, setMeta } from '../actions'
import { nowIso, uid } from '../../lib/ids'
import type { Command, Ctx } from './parse'
import type { Level, Note, NoteLink, Project, Task } from '../../db/types'
import type { Finding } from '../rules/checkups'
import type { Autonomy, JarvisResult, PendingPlan } from './run'
import type { JournalEntry } from './journal'
import { tripTaskIds } from '../tripTitles'

/** Champs d'une tâche que Jarvis peut changer seul : la forme, pas le fond. */
const SAFE_TASK_KEYS = new Set(['importance', 'urgency', 'title', 'addDetails', 'durationMin'])
const DESTRUCTIVE = new Set<Command['kind']>(['delete', 'eventDelete', 'mail'])
export const DISMISS_DAYS = 14
export const HYGIENE_SOURCE = 'hygiene'

/** Une action qui ne touche que la forme (titre, niveaux, durée, détails), sans rien déplacer, créer ni supprimer. */
export function isSafeFix(c: Command): boolean {
  // Une tâche passée « critique » se valide : c'est rare et ça change tout le tri du Cockpit
  if (c.kind === 'edit') return Object.keys(c.patch).length > 0 && Object.keys(c.patch).every((k) => SAFE_TASK_KEYS.has(k)) && c.patch.importance !== 3
  if (c.kind === 'noteEdit') return Boolean(c.title) && c.append === undefined && c.projectId === undefined
  return false
}

/**
 * V0.46.2 : garde-fous sur ce que l'IA propose. L'urgence suit la date de la tâche (3 : dans les 2 jours,
 * 2 : dans la semaine, sinon 1 au plus) ; aucun découpage en étapes.
 */
export function tameFixes(commands: Command[], tasks: Array<Pick<Task, 'id' | 'dueAt' | 'hardDeadline'>>, now: Date): Command[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const out: Command[] = []
  for (const c of commands) {
    // V0.46.2 : la santé des données ne découpe plus jamais une tâche (trop d'étapes, sans intérêt) : seulement à ta demande
    if (c.kind === 'breakdown') continue
    // V0.57 : relier une note à une tâche ou à une autre note n'est pas de l'hygiène (les liens se calculent seuls) ;
    // seul « ranger dans un projet » reste
    if (c.kind === 'link' && c.b.type !== 'project') continue
    if (c.kind === 'edit' && c.patch.urgency !== undefined) {
      const t = byId.get(c.taskId)
      const date = c.patch.dueAt ?? c.patch.hardDeadline ?? t?.dueAt ?? t?.hardDeadline
      const days = date ? (new Date(date).getTime() - now.getTime()) / 864e5 : Infinity
      const max = days <= 2 ? 3 : days <= 7 ? 2 : 1
      out.push(c.patch.urgency > max ? { ...c, patch: { ...c.patch, urgency: max as Level } } : c)
      continue
    }
    out.push(c)
  }
  return out
}

/** Ce qu'il faut pour savoir si une proposition est déjà faite. */
export interface ReviewData { tasks: Task[]; notes: Note[]; projects: Project[]; links: NoteLink[] }
export type ReviewState = 'todo' | 'done' | 'gone'

const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * V0.57 : où en est une proposition aujourd'hui. « done » : c'est déjà le cas (fait à la main, ou par une autre
 * proposition) ; « gone » : l'objet a été supprimé ou fini. Seules les « todo » se cochent et s'appliquent :
 * valider deux fois, ou valider ce qui est déjà fait, ne crée jamais de doublon.
 */
export function commandState(c: Command, d: ReviewData): ReviewState {
  const task = (id: string) => d.tasks.find((t) => t.id === id && !t.deletedAt)
  const note = (id: string) => d.notes.find((n) => n.id === id && !n.deletedAt)
  const project = (id: string) => d.projects.find((p) => p.id === id && !p.deletedAt)
  const openTask = (id: string) => { const t = task(id); return t && t.status !== 'done' ? t : undefined }
  switch (c.kind) {
    case 'link': {
      const a = c.a.type === 'task' ? openTask(c.a.id) : note(c.a.id)
      if (!a) return 'gone'
      if (c.b.type === 'project') return !project(c.b.id) ? 'gone' : a.projectId === c.b.id ? 'done' : 'todo'
      const b = c.b.type === 'task' ? task(c.b.id) : note(c.b.id)
      if (!b) return 'gone'
      return d.links.some((l) => (l.fromId === c.a.id && l.toId === c.b.id) || (l.fromId === c.b.id && l.toId === c.a.id)) ? 'done' : 'todo'
    }
    case 'moveNote': { const n = note(c.noteId); return !n ? 'gone' : (n.projectId ?? null) === c.projectId ? 'done' : 'todo' }
    case 'noteEdit': {
      const n = note(c.noteId)
      if (!n) return 'gone'
      const same = (c.title === undefined || n.title === c.title) && (c.projectId === undefined || (n.projectId ?? null) === c.projectId) && (c.append === undefined || n.body.includes(c.append.trim())) && !c.replace && !c.tags && (c.pinned === undefined || Boolean(n.pinned) === c.pinned)
      return same ? 'done' : 'todo'
    }
    case 'edit': {
      const t = openTask(c.taskId)
      if (!t) return 'gone'
      const p = c.patch as Record<string, unknown>
      const cur = t as unknown as Record<string, unknown>
      const keys = Object.keys(p).filter((k) => k !== 'addDetails')
      const same = keys.length > 0 && keys.every((k) => (p[k] ?? null) === (cur[k] ?? null)) && (p.addDetails === undefined || (t.details ?? '').includes(String(p.addDetails).trim()))
      return same ? 'done' : 'todo'
    }
    case 'snooze': case 'complete': return openTask(c.taskId) ? 'todo' : 'gone'
    case 'task': return d.tasks.some((t) => !t.deletedAt && t.status !== 'done' && norm(t.title) === norm(c.title) && (t.projectId ?? null) === (c.projectId ?? null)) ? 'done' : 'todo'
    case 'project': return d.projects.some((p) => !p.deletedAt && norm(p.name) === norm(c.name)) ? 'done' : 'todo'
    case 'projectEdit': return project(c.projectId) ? 'todo' : 'gone'
    default: return 'todo'
  }
}

export async function loadReviewData(): Promise<ReviewData> {
  const db = currentDb()
  const [tasks, notes, projects, links] = await Promise.all([db.tasks.toArray(), db.notes.toArray(), db.projects.toArray(), db.noteLinks.toArray()])
  return { tasks, notes, projects, links }
}

/** Une même action proposée deux fois (même type, mêmes objets) ne compte qu'une fois. */
export function dedupe(commands: Command[]): Command[] {
  const seen = new Set<string>()
  return commands.filter((c) => {
    const k = JSON.stringify(c)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Au plus 10 changements à valider à la fois : au-delà, la liste ne se lit plus (la suite viendra au passage suivant). */
export const MAX_REVIEW = 10

/**
 * V0.56 : un titre venu d'un carnet garde ses mots, et un titre raccourci laisse l'original dans les détails :
 * « Préparer le visa lao » ne disait plus qu'il fallait des dollars et une photo.
 */
export function keepTitles(commands: Command[], tasks: Array<Pick<Task, 'id' | 'title' | 'details'>>, fromDoc: Set<string>): Command[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  return commands.flatMap((c): Command[] => {
    if (c.kind !== 'edit' || c.patch.title === undefined) return [c]
    const { title, ...rest } = c.patch
    if (fromDoc.has(c.taskId)) return Object.keys(rest).length ? [{ ...c, patch: rest }] : []
    const t = byId.get(c.taskId)
    const kept = `${t?.details ?? ''}\n${rest.addDetails ?? ''}`
    if (!t || title.length >= t.title.length || kept.includes(t.title)) return [c]
    return [{ ...c, patch: { ...c.patch, addDetails: [`Titre d’origine : ${t.title}`, rest.addDetails].filter(Boolean).join('\n') } }]
  })
}

/** Partage un plan de corrections : à faire seul, ou à te proposer. */
export function splitFixes(commands: Command[], autonomy: Autonomy): { auto: Command[]; review: Command[] } {
  if (autonomy === 'suggest') return { auto: [], review: commands }
  const isAuto = (c: Command) => (autonomy === 'auto' ? !DESTRUCTIVE.has(c.kind) && !('remove' in c && c.remove) : isSafeFix(c))
  return { auto: commands.filter(isAuto), review: commands.filter((c) => !isAuto(c)) }
}

/** Les objets existants qu'une action touche (pour ne pas reproposer ce que tu as refusé). */
export function targetsOf(c: Command): string[] {
  switch (c.kind) {
    case 'edit': case 'snooze': case 'complete': case 'breakdown': case 'toNote': case 'toList': return [c.taskId]
    case 'moveNote': case 'noteEdit': return [c.noteId]
    case 'moveAll': return c.targets.map((t) => t.id)
    case 'projectEdit': return [c.projectId]
    case 'delete': case 'reopen': return [c.target.id]
    case 'itemEdit': case 'itemToTask': return [c.itemId]
    case 'listEdit': return [c.listId]
    case 'resolutionEdit': return [c.resolutionId]
    case 'inbox': return [c.entryId]
    case 'mail': return c.ids
    case 'depend': return [c.taskId]
    case 'link': return [c.a.id]
    case 'task': case 'note': case 'list': return c.projectId ? [c.projectId] : []
    case 'batch': return c.commands.flatMap(targetsOf)
    default: return []
  }
}

type Dismissed = Record<string, string>

export async function getDismissed(now: Date = new Date()): Promise<Set<string>> {
  const all = (await getMeta<Dismissed>('hygieneDismissed')) ?? {}
  return new Set(Object.entries(all).filter(([, until]) => new Date(until) > now).map(([id]) => id))
}

/** Retient les objets des propositions refusées ou décochées : rien de nouveau sur eux pendant 14 jours. */
export async function rememberDismissed(commands: Command[], now: Date = new Date()): Promise<void> {
  const ids = commands.flatMap(targetsOf)
  if (!ids.length) return
  const all = (await getMeta<Dismissed>('hygieneDismissed')) ?? {}
  const until = new Date(now.getTime() + DISMISS_DAYS * 864e5).toISOString()
  const kept = Object.fromEntries(Object.entries(all).filter(([, u]) => new Date(u) > now))
  for (const id of ids) kept[id] = until
  await setMeta('hygieneDismissed', kept)
}

/** Les constats sans les objets que tu as écartés récemment (un constat vidé disparaît). */
export function withoutDismissed(findings: Finding[], dismissed: Set<string>): Finding[] {
  if (!dismissed.size) return findings
  return findings.map((f) => ({ ...f, items: f.items.filter((it) => !dismissed.has(it.id)) })).filter((f) => f.items.length || !['taskNoProject', 'noteNoProject', 'snoozedOften', 'bigTaskNoSteps', 'stale', 'taskNoLevels', 'longTitle'].includes(f.id))
}

export interface HygieneOutcome {
  /** Ce que Jarvis a fait seul (une phrase par famille). */
  done: string[]
  /** Nombre de changements à valider. */
  proposed: number
  /** Entrée de la conversation qui porte la proposition (à cocher). */
  journalId?: string
  undo?: () => Promise<void>
  message: string
}

export interface HygieneDeps {
  /** Les constats du jour (sinon recalculés). */
  findings?: Finding[]
  autonomy?: Autonomy
  now?: Date
  fetchImpl?: typeof fetch
}

/**
 * Le passage d'hygiène : corrections locales, titres des notes, puis l'IA sur ce qui reste,
 * coupée en « fait seul » et « à valider ».
 */
export async function runHygiene(deps: HygieneDeps = {}): Promise<HygieneOutcome> {
  const now = deps.now ?? new Date()
  const R = await import('./run')
  const C = await import('./checkup')
  const autonomy = deps.autonomy ?? await R.getAutonomy()
  const dismissed = await getDismissed(now)
  const findings = withoutDismissed(deps.findings ?? (await C.computeDataCheck(now)).findings, dismissed)
  const done: string[] = []
  const undos: Array<() => Promise<void>> = []

  // 1. Corrections locales (doublons, consignes dans les titres, dépendances mortes) : sans IA
  const local = await C.fixLocal(findings)
  done.push(...local)

  // 2. Titres des notes (Haiku), par lots de 25
  const ep = await R.aiEndpoint()
  const { titleUntitledNotes } = await import('../notes/autoTitle')
  const t = await titleUntitledNotes({ ep, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), now })
  if (t.titles.length) {
    done.push(`${t.titles.length} note${t.titles.length > 1 ? 's' : ''} titrée${t.titles.length > 1 ? 's' : ''} (ex. « ${t.titles[0]} »)`)
    undos.push(t.undo)
  }

  // 3. L'IA sur le reste : une seule demande, Haiku
  let proposed = 0
  let journalId: string | undefined
  const req = C.fixRequest(findings)
  if (req && ep) {
    const { askAi, summarize } = await import('./ai')
    let ctx: Ctx | null = null
    let commands: Command[] = []
    try {
      ctx = await R.buildCtx(now)
      ctx.focus = req.focus
      const plan = await askAi(ep, req.text, ctx, now, deps.fetchImpl ?? fetch, undefined, 'fast', 'hygiene')
      await R.bumpAiCount()
      // Rien sur un objet écarté, et jamais de tâche qui reprend la consigne
      const kept = plan.commands.filter((c) => !targetsOf(c).some((id) => dismissed.has(id)) && !(c.kind === 'task' && /contr[ôo]le des donn[ée]es/i.test(c.title)))
      const all = await currentDb().tasks.toArray()
      commands = keepTitles(tameFixes(kept, all, now), all, await tripTaskIds())
    } catch (e) { await R.noteAiError(e) }
    const { auto, review } = splitFixes(commands, autonomy)
    if (auto.length) {
      const r = await R.journaled('Hygiène des données (fait seul)', { source: 'auto', now }, () => R.executePlan({ commands: auto }))
      if (r.ok) {
        done.push(`${auto.length} correction${auto.length > 1 ? 's' : ''} de forme (titres, niveaux)`)
        if (r.undo) undos.push(r.undo)
      }
    }
    // V0.57 : rien de déjà fait, rien en double, et une liste qui se lit (10 au plus)
    const data = await loadReviewData()
    const fresh = dedupe(review).filter((c) => commandState(c, data) === 'todo').slice(0, MAX_REVIEW)
    if (fresh.length && ctx) {
      const lines = fresh.map((c) => summarize([c], ctx!))
      journalId = await proposeReview(fresh, lines, now)
      proposed = fresh.length
    }
  }

  await C.computeDataCheck(now)
  const parts = [done.length ? `Fait seul : ${done.join(', ')}.` : '', proposed ? `${proposed} changement${proposed > 1 ? 's' : ''} à valider (Suivi ou conversation).` : '']
  const message = parts.filter(Boolean).join(' ') || (req && !ep ? 'Il faut l’IA pour le reste (Réglages › Jarvis).' : 'Rien à corriger de plus pour l’instant.')
  return {
    done, proposed, message,
    ...(journalId ? { journalId } : {}),
    ...(undos.length ? { undo: async () => { for (const u of undos.reverse()) await u() } } : {}),
  }
}

/** La proposition à cocher : une entrée de la conversation (une seule ouverte à la fois), retrouvée par Suivi. */
async function proposeReview(commands: Command[], lines: string[], now: Date): Promise<string> {
  const { addJournal, getJournal, patchJournal } = await import('./journal')
  const { OPT_YES, OPT_NO } = await import('./run')
  const prev = await getMeta<string>('hygieneReview')
  if (prev) {
    const old = (await getJournal()).find((e) => e.id === prev)
    if (old?.clarify && !old.clarify.answered) await patchJournal(prev, { clarify: { ...old.clarify, answered: 'Remplacée par la version suivante' } })
  }
  const id = uid()
  const pending: PendingPlan[] = [{ summary: `Hygiène des données : ${commands.length} changement${commands.length > 1 ? 's' : ''}`, commands }]
  await addJournal({
    id, at: now.toISOString(), said: 'Hygiène des données', kind: 'command', ok: true, ai: true, source: HYGIENE_SOURCE,
    reply: `J’ai préparé ${commands.length > 1 ? `${commands.length} changements` : 'un changement'} qui touche${commands.length > 1 ? 'nt' : ''} au fond : décoche ce que tu ne veux pas, puis applique.\n${lines.slice(0, 8).map((l) => `• ${l}`).join('\n')}`,
    clarify: { question: 'J’applique ?', options: [OPT_YES, OPT_NO], review: lines }, pending,
  })
  await setMeta('hygieneReview', id)
  return id
}

/** La proposition en cours, lue dans la conversation : ses lignes, ou null si elle est répondue. */
export interface OpenReview { journalId: string; lines: string[]; at: string; commands: Command[] }
export function reviewFrom(id: string | null | undefined, journal: JournalEntry[]): OpenReview | null {
  if (!id) return null
  const e = journal.find((x) => x.id === id)
  if (!e?.clarify || e.clarify.answered || !e.pending?.length) return null
  return { journalId: id, lines: e.clarify.review ?? [], at: e.at, commands: (e.pending[0]?.commands ?? []) as Command[] }
}

export async function openReview(): Promise<OpenReview | null> {
  const { getJournal } = await import('./journal')
  return reviewFrom(await getMeta<string>('hygieneReview'), await getJournal())
}

/**
 * Réponse à la proposition (Suivi ou conversation) : ce qui n'est pas coché est retenu comme refusé.
 * Appelé par `answerShort` une fois la réponse connue.
 */
export async function onReviewAnswered(commands: Command[], pick: number[] | undefined, accepted: boolean, now: Date = new Date()): Promise<void> {
  const refused = accepted ? (pick ? commands.filter((_, i) => !pick.includes(i)) : []) : commands
  await rememberDismissed(refused, now)
  await setMeta('hygieneReview', null)
}

/** Jour de la V0.46 : les découpages faits avant n'ont pas connu le défaut. */
const V046_DAY = '2026-12-19T00:00:00.000Z'

/**
 * V0.46.2, une fois : répare ce que la santé des données a fait en V0.46.
 * - Les étapes nées d'un découpage ont toutes reçu l'importance et l'urgence de la tâche (souvent « critique ») :
 *   elles reprennent les niveaux d'une étape (urgence pour la première seulement), par règle.
 * - Les importances et urgences estimées seules par Jarvis reviennent à ce qu'elles étaient, si tu n'y as pas touché depuis :
 *   elles seront réestimées, plus sobrement.
 * Renvoie l'annonce (avec « Retirer ces étapes » et Annuler), ou null s'il n'y avait rien.
 */
export async function repairV046(now: Date = new Date()): Promise<JarvisResult | null> {
  const db = currentDb()
  const { UndoLog } = await import('../actions/undo')
  const { stepLevels } = await import('../actions')
  const log = new UndoLog()
  const all = await db.tasks.toArray()
  const byId = new Map(all.map((t) => [t.id, t]))
  // 1. Étapes « critiques » en série
  const steps = all.filter((t) => t.parentId && !t.deletedAt && (t.status === 'active' || t.status === 'drift') && t.createdAt >= V046_DAY && t.urgencySource === 'user')
  const siblings = new Map<string, typeof steps>()
  for (const t of steps) siblings.set(t.parentId!, [...(siblings.get(t.parentId!) ?? []), t])
  let fixedSteps = 0
  for (const [pid, list] of siblings) {
    const parent = byId.get(pid)
    if (!parent) continue
    const sorted = list.sort((a, b) => (a.step ?? 0) - (b.step ?? 0))
    for (const [i, t] of sorted.entries()) {
      if (t.importance !== parent.importance || t.urgency !== parent.urgency) continue
      await log.track(db.tasks, t.id)
      await db.tasks.update(t.id, { ...stepLevels(parent, i), updatedAt: now.toISOString() })
      fixedSteps++
    }
  }
  // 2. Niveaux estimés seuls par l'hygiène : retour à l'état d'avant (si personne n'y a touché depuis)
  const { getJournal } = await import('./journal')
  let restored = 0
  for (const e of await getJournal()) {
    if (e.source !== 'auto' || !/^Hygiène des données/.test(e.said) || e.undoneAt) continue
    for (const sn of e.snapshots ?? []) {
      if (sn.table !== 'tasks' || !sn.before || !sn.after) continue
      const before = sn.before as Task
      const after = sn.after as Task
      const cur = byId.get(sn.id)
      if (!cur || cur.deletedAt || (before.importance === after.importance && before.urgency === after.urgency)) continue
      if (cur.importance !== after.importance || cur.urgency !== after.urgency) continue
      await log.track(db.tasks, cur.id)
      await db.tasks.update(cur.id, { importance: before.importance, urgency: before.urgency, importanceSource: before.importanceSource, urgencySource: before.urgencySource, updatedAt: now.toISOString() })
      restored++
    }
  }
  if (!fixedSteps && !restored) return null
  const stepIds = siblings.size ? [...siblings.values()].flat().map((t) => t.id) : []
  const parts = [
    fixedSteps ? `${fixedSteps} étape${fixedSteps > 1 ? 's' : ''} remise${fixedSteps > 1 ? 's' : ''} à un niveau normal (seule la première garde l’urgence de sa tâche)` : '',
    restored ? `${restored} importance${restored > 1 ? 's' : ''} ou urgence${restored > 1 ? 's' : ''} estimée${restored > 1 ? 's' : ''} trop haut remise${restored > 1 ? 's' : ''} comme avant` : '',
  ].filter(Boolean)
  if (stepIds.length) await setMeta('hygieneSteps', stepIds)
  const removeSteps = () => removeHygieneSteps()
  return {
    ok: true,
    message: `Santé des données réparée : ${parts.join(', ')}.${stepIds.length ? ` Garder les ${stepIds.length} étapes créées en découpant ?` : ''}`,
    undo: () => log.undo(),
    ...(stepIds.length ? { choices: [{ label: 'Retirer les étapes', apply: removeSteps }, { label: 'Garder', apply: async () => { await setMeta('hygieneSteps', null); return { ok: true, message: 'Étapes gardées' } } }] } : {}),
  }
}

/** Les étapes créées par la santé des données encore ouvertes (carte « Retirer les étapes » de Suivi). */
export async function liveHygieneSteps(): Promise<string[]> {
  const ids = (await getMeta<string[]>('hygieneSteps')) ?? []
  if (!ids.length) return []
  const tasks = await currentDb().tasks.bulkGet(ids)
  return tasks.filter((t) => t && !t.deletedAt && (t.status === 'active' || t.status === 'drift')).map((t) => t!.id)
}

/** Retire d'un coup les étapes créées par la santé des données (les tâches d'origine restent), avec Annuler. */
export async function removeHygieneSteps(): Promise<JarvisResult> {
  const db = currentDb()
  const { UndoLog } = await import('../actions/undo')
  const ids = await liveHygieneSteps()
  const rm = new UndoLog()
  await rm.track(db.meta, 'hygieneSteps')
  for (const id of ids) { await rm.track(db.tasks, id); await db.tasks.update(id, { deletedAt: nowIso(), updatedAt: nowIso() }) }
  await setMeta('hygieneSteps', null)
  return { ok: true, message: `${ids.length} étape${ids.length > 1 ? 's' : ''} retirée${ids.length > 1 ? 's' : ''} : les tâches d’origine restent`, undo: () => rm.undo() }
}

/** V0.57 : les cases encore à faire d'une proposition (indices) ; à l'application, seules elles partent. */
export async function stillToDo(commands: Command[]): Promise<number[]> {
  const data = await loadReviewData()
  return commands.flatMap((c, i) => (commandState(c, data) === 'todo' ? [i] : []))
}
