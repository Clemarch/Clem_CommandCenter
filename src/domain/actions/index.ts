/**
 * Couche d'actions : SEULE porte d'écriture de l'app.
 * Chaque action journalise un événement et renvoie de quoi annuler.
 * C'est aussi l'API que Jarvis utilisera plus tard.
 */
import { addDays, format } from 'date-fns'
import { essentialTitle } from '../rules/title'
import { db, type CockpitDB } from '../../db/schema'
import type {
  Resolution,
  AppEvent, Attachment, InboxItem, InboxKind, Level, ListItem, ListTheme, Note, Project, ProjectStage, Recurrence, StreakRule, Task, TaskKind, TriageTarget,
} from '../../db/types'
import { nowIso, uid } from '../../lib/ids'
import { offsetOf } from '../../lib/localTime'
import { domainOf, extractUrl } from '../../lib/text'
import { applyMatrixRules, pressure, resetUrgency as rUrg, setImportance, setUrgency } from '../rules/matrix'
import { canonicalTags, hashtagsIn, normalizeTag, tagKey, type TagAliases } from '../rules/tags'
import { limitWarning } from '../rules/limit'
import { applySnooze, shouldGhost, type SnoozeKind } from '../rules/snooze'
import { findDuplicates } from '../rules/duplicates'
import { cleanTaskTitle, extractReminderOptions, stripTaskLabel } from '../jarvis/parse'
import { buildNextOccurrence } from '../rules/recurrence'
import { suggestTriage } from '../rules/inboxRules'
import { computeLinks, keywordsOf, buildIdf, type LinkDoc } from '../rules/linking'
import { normalizePhrase, tokenize } from '../../lib/text'
import { extractActions, noteWeight, type FoundAction } from '../rules/notes'
import { findDate } from '../jarvis/dates'
import { parseTask } from '../jarvis/parse'
import { sharedNote, splitCapture, titleFrom } from '../jarvis/capture'
import { UndoLog, type Undo } from './undo'

let DB: CockpitDB = db
/** Pour les tests. */
export function useDb(d: CockpitDB) { DB = d }
export function currentDb() { return DB }

/**
 * Le journal : ce qui s'est passé, quand, et l'heure qu'il était là où tu étais. Il ne s'efface jamais, donc un objectif
 * créé en juin peut compter depuis janvier. V1.04 : ce qui est fait y laisse son nom (`title`), même effacé ensuite.
 */
export async function logEvent(type: string, entityType: string, entityId: string, payload?: unknown, at: Date = new Date()): Promise<void> {
  const e: AppEvent = { id: uid(), at: at.toISOString(), off: offsetOf(at), type, entityType, entityId, payload }
  await DB.events.add(e)
}

// ───────────────────────── Inbox ─────────────────────────

export interface CaptureInput {
  kind: InboxKind
  text?: string
  url?: string
  blob?: Blob
  meta?: { width?: number; height?: number; durationMs?: number }
  source?: InboxItem['source']
  externalId?: string
  createdAt?: string
}

async function namedRefs() {
  const [lists, resolutions] = await Promise.all([DB.lists.toArray(), DB.resolutions.toArray()])
  return {
    lists: lists.filter((l) => !l.deletedAt).map((l) => ({ id: l.id, slug: l.slug, name: l.name })),
    resolutions: resolutions.filter((r) => !r.deletedAt).map((r) => ({ id: r.id, slug: r.slug, name: r.name })),
  }
}

export async function captureInbox(input: CaptureInput): Promise<string> {
  const now = nowIso()
  const id = uid()
  let attachmentId: string | undefined
  if (input.blob) {
    attachmentId = uid()
    await DB.attachments.add({
      id: attachmentId, blob: input.blob, mime: input.blob.type, bytes: input.blob.size,
      ...input.meta, createdAt: now,
    })
  }
  const text = input.text?.trim()
  const url = input.url ?? (text ? extractUrl(text) : undefined)
  const kind: InboxKind = input.kind === 'text' && url && text === url ? 'link' : input.kind
  const item: InboxItem = {
    id, kind, text, url, attachmentId,
    source: input.source ?? 'app',
    externalId: input.externalId,
    status: 'new',
    suggestion: suggestTriage({ kind, text, url }, await namedRefs()),
    createdAt: input.createdAt ?? now,
    updatedAt: now,
  }
  await DB.inbox.add(item)
  await logEvent('inbox.captured', 'inbox', id, { kind, source: item.source })
  return id
}

function titleFromInbox(item: InboxItem): string {
  const text = item.url ? item.text?.replace(item.url, '').replace(/\s+/g, ' ').trim() : item.text
  if (text) return text.split('\n')[0].slice(0, 120)
  if (item.url) return domainOf(item.url)
  if (item.kind === 'photo') return `Photo du ${format(new Date(item.createdAt), 'd/MM HH:mm')}`
  if (item.kind === 'audio') return `Mémo vocal du ${format(new Date(item.createdAt), 'd/MM HH:mm')}`
  return 'Sans titre'
}

export async function triageInbox(inboxId: string, target: TriageTarget, refId?: string): Promise<{ type: TriageTarget; id: string; undo: Undo }> {
  const r = await triageInboxMany(inboxId, [{ target, refId }])
  return { type: target, id: r.created[0].id, undo: r.undo }
}

/** V0.48 : un même élément de l'Inbox rangé à plusieurs endroits (une note ET une liste…), annulable en un geste. */
export async function triageInboxMany(inboxId: string, picks: { target: TriageTarget; refId?: string }[]): Promise<{ created: { type: TriageTarget; id: string; refId?: string }[]; undo: Undo }> {
  const item = await DB.inbox.get(inboxId)
  if (!item) throw new Error('Élément introuvable')
  if (!picks.length) throw new Error('Rien à faire')
  const log = new UndoLog()
  await log.track(DB.inbox, inboxId)
  // V0.55 : un partage « Jarvis <consigne> --- <contenu> » rangé à la main : le contenu, sans l'en-tête technique ;
  // un lien lu donne son récap et sa source (avant : titre « Jarvis --- [Reel Instagram : … » et légende recopiée)
  const shared = splitCapture(item.text)
  const read = shared ? sharedNote(shared.contenu) : null
  const sharedTitle = shared ? read?.title ?? titleFrom(shared.contenu) : null
  const title = sharedTitle ?? titleFromInbox(item)
  const created: { type: TriageTarget; id: string; refId?: string }[] = []
  for (const { target, refId } of picks) {
    let createdId: string
    if (target === 'task') {
      // « mettre mes gants demain 8h30 » → titre, date, heure, relance… lus dans la phrase
      const projects = (await DB.projects.filter((p) => !p.deletedAt).toArray()).map((p) => ({ id: p.id, name: p.name }))
      const parsed = item.text && !item.url && !shared ? parseTask(item.text, { lists: [], listItems: [], resolutions: [], tasks: [], projects }) : null
      createdId = await createTask(parsed
        ? { title: parsed.title, dueAt: parsed.dueAt, hardDeadline: parsed.hardDeadline, importance: parsed.importance, urgency: parsed.urgency, projectId: parsed.projectId, tags: parsed.tags, followUpMin: parsed.followUpMin, alarm: parsed.alarm, attachmentIds: item.attachmentId ? [item.attachmentId] : undefined }
        : { title, details: read?.url ?? item.url, attachmentIds: item.attachmentId ? [item.attachmentId] : undefined }, log)
    } else if (target === 'list') {
      if (!refId) throw new Error('Liste manquante')
      createdId = await addListItem(refId, shared ? title : item.text ?? title, { url: read?.url ?? item.url, attachmentId: item.attachmentId }, log)
    } else if (target === 'note') {
      const body = shared ? [shared.consigne ? `Consigne : ${shared.consigne}` : '', read?.body ?? shared.contenu].filter(Boolean).join('\n\n')
        : [item.text && item.text !== title ? item.text : '', item.url && !item.text?.includes(item.url) ? item.url : ''].filter(Boolean).join('\n\n')
      createdId = (await saveNote({ title, body, attachmentIds: item.attachmentId ? [item.attachmentId] : [] }, log)).id
    } else {
      if (!refId) throw new Error('Résolution manquante')
      createdId = await incrementResolution(refId, 1, item.text, log)
    }
    created.push({ type: target, id: createdId, refId })
  }
  await DB.inbox.update(inboxId, { status: 'triaged', triagedTo: { type: created[0].type, id: created[0].id }, updatedAt: nowIso() })
  await logEvent('inbox.triaged', 'inbox', inboxId, { target: created[0].type, createdId: created[0].id, ...(created.length > 1 ? { more: created.slice(1).map((c) => ({ target: c.type, createdId: c.id })) } : {}) })
  return { created, undo: () => log.undo() }
}

export async function dismissInbox(inboxId: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.inbox, inboxId)
  await DB.inbox.update(inboxId, { status: 'dismissed', updatedAt: nowIso() })
  await logEvent('inbox.dismissed', 'inbox', inboxId)
  return () => log.undo()
}

// ───────────────────────── Tâches ─────────────────────────

export interface TaskInput {
  title: string
  details?: string
  kind?: TaskKind
  importance?: Level
  urgency?: Level
  projectId?: string
  stageId?: string
  tags?: string[]
  nudgeEveryDays?: number
  hardDeadline?: string
  windowStart?: string
  windowEnd?: string
  dueAt?: string
  recurrence?: Recurrence
  listItemId?: string
  attachmentIds?: string[]
  sourceNoteId?: string
  followUpMin?: number
  alarm?: boolean
  /** V0.49 : en attente de quelqu'un (délégation, réponse promise). */
  waitingOn?: Task['waitingOn']
}

const capFirst = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x)

export async function createTask(input: TaskInput, log?: UndoLog): Promise<string> {
  const now = new Date()
  const id = uid()
  const kind = input.kind ?? 'task'
  let task: Task = {
    id,
    kind,
    // V0.44 : jamais « Tâche : … » en tête de titre, d'où que vienne la tâche (Jarvis, IA, Inbox, e-mail)
    title: capFirst(essentialTitle(stripTaskLabel(input.title.trim()))) || 'Sans titre',
    details: input.details,
    status: 'active',
    importance: input.importance ?? 0,
    importanceSource: input.importance !== undefined ? 'user' : 'rule',
    urgency: input.urgency ?? 0,
    urgencySource: input.urgency !== undefined ? 'user' : 'rule',
    projectId: input.projectId,
    stageId: input.stageId,
    tags: await canonicalizeTags(input.tags ?? []),
    nudgeEveryDays: kind === 'thread' ? input.nudgeEveryDays ?? 7 : undefined,
    lastSessionAt: kind === 'thread' ? now.toISOString() : undefined,
    hardDeadline: input.hardDeadline,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    dueAt: input.dueAt,
    scheduledAt: input.recurrence ? input.dueAt ?? now.toISOString() : undefined,
    snoozeCount: 0,
    recurrence: input.recurrence,
    seriesId: input.recurrence ? id : undefined,
    listItemId: input.listItemId,
    attachmentIds: input.attachmentIds,
    sourceNoteId: input.sourceNoteId,
    followUpMin: input.followUpMin,
    alarm: input.alarm,
    ...(input.waitingOn ? { waitingOn: input.waitingOn } : {}),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }
  if (task.recurrence && !task.dueAt) task.dueAt = task.scheduledAt
  task = applyMatrixRules(task, now)
  await DB.tasks.add(task)
  log?.created(DB.tasks, id)
  await logEvent('task.created', 'task', id)
  return id
}

export async function updateTask(id: string, patch: Partial<Task>): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  let next: Task = { ...t, ...patch, updatedAt: nowIso() }
  if (typeof patch.title === 'string') next.title = capFirst(stripTaskLabel(patch.title.trim())) || t.title
  // Une nouvelle date sans précision : l'heure « calée » ne tient plus (V0.18)
  if ('dueAt' in patch && !('timed' in patch)) delete next.timed
  if (next.recurrence && !next.seriesId) next.seriesId = next.id
  if (next.recurrence && !next.scheduledAt) next.scheduledAt = next.dueAt ?? nowIso()
  next = applyMatrixRules(next, new Date())
  await DB.tasks.put(next)
  await logEvent('task.updated', 'task', id, Object.keys(patch))
  return () => log.undo()
}

/** Règle un niveau (0–3) à la main : la source devient « user ». */
export async function setTaskLevel(id: string, axis: 'importance' | 'urgency', level: Level): Promise<void> {
  const t = await DB.tasks.get(id)
  if (!t) return
  const next = axis === 'importance' ? setImportance(t, level) : setUrgency(t, level)
  await DB.tasks.put({ ...next, updatedAt: nowIso() })
  await logEvent(`task.${axis}`, 'task', id, { level })
}

/** Rend l'urgence au calcul automatique (depuis l'échéance). */
export async function resetTaskUrgency(id: string): Promise<void> {
  const t = await DB.tasks.get(id)
  if (!t) return
  await DB.tasks.put({ ...rUrg(t, new Date()), updatedAt: nowIso() })
}

/** Fil continu : une séance notée en 1 tap. Le fil repart pour un cycle ; +1 au suivi lié. */
export async function logThreadSession(taskId: string, note?: string, at: Date = new Date()): Promise<Undo> {
  const t = await DB.tasks.get(taskId)
  if (!t) throw new Error('Fil introuvable')
  const log = new UndoLog()
  await log.track(DB.tasks, taskId)
  const id = uid()
  const resolutionEntryId = t.resolutionId ? await incrementResolution(t.resolutionId, 1, t.title, log, at) : undefined
  await DB.threadSessions.add({ id, taskId, at: at.toISOString(), off: offsetOf(at), note: note?.trim() || undefined, resolutionEntryId })
  log.created(DB.threadSessions, id)
  const latest = t.lastSessionAt && t.lastSessionAt > at.toISOString() ? t.lastSessionAt : at.toISOString()
  await DB.tasks.update(taskId, { lastSessionAt: latest, dueAt: undefined, snoozeCount: 0, threadRun: (t.threadRun ?? 0) + 1, updatedAt: nowIso() })
  await logEvent('thread.session', 'task', taskId, { title: t.title }, at)
  return () => log.undo()
}

/** Retire une séance notée par erreur : le +1 de suivi lié part avec, et la « dernière séance » est recalculée. */
export async function deleteThreadSession(sessionId: string): Promise<Undo> {
  const s = await DB.threadSessions.get(sessionId)
  if (!s) throw new Error('Séance introuvable')
  const log = new UndoLog()
  await log.track(DB.threadSessions, sessionId)
  await log.track(DB.tasks, s.taskId)
  if (s.resolutionEntryId) {
    await log.track(DB.resolutionEntries, s.resolutionEntryId)
    await DB.resolutionEntries.delete(s.resolutionEntryId)
  }
  await DB.threadSessions.delete(sessionId)
  const rest = (await DB.threadSessions.where('taskId').equals(s.taskId).toArray()).sort((x, y) => y.at.localeCompare(x.at))
  const t = await DB.tasks.get(s.taskId)
  if (t) await DB.tasks.update(s.taskId, { lastSessionAt: rest[0]?.at ?? t.createdAt, updatedAt: nowIso() })
  await logEvent('thread.sessionDeleted', 'task', s.taskId)
  return () => log.undo()
}

/** Ce que le journal garde d'une tâche faite. */
const doneTask = (t: Task) => ({ title: t.title, ...(t.projectId ? { projectId: t.projectId } : {}), ...(t.resolutionId ? { resolutionId: t.resolutionId } : {}) })

/** `at` : quand elle a été faite. `now` : quand l'app l'apprend, si c'est plus tard (cochée dans Rappels) : la suite d'une série ne tombe jamais avant ce jour-là. */
export async function completeTask(id: string, at: Date = new Date(), now: Date = at): Promise<{ nextId?: string; parentDone?: string; undo: Undo }> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  const iso = at.toISOString()
  const updatedAt = now.toISOString()
  await DB.tasks.put({ ...t, status: 'done', completedAt: iso, updatedAt })
  let nextId: string | undefined
  if (t.recurrence) {
    nextId = uid()
    await DB.tasks.add(buildNextOccurrence(t, at, nextId, now))
    log.created(DB.tasks, nextId)
  }
  if (t.resolutionId) {
    await incrementResolution(t.resolutionId, 1, t.title, log, at)
  }
  if (t.listItemId) await setItemDone(t.listItemId, true, { at, log })
  // V0.22 : dernière étape cochée → la tâche découpée est faite aussi
  let parentDone: string | undefined
  if (t.parentId) {
    const sibs = await DB.tasks.filter((x) => x.parentId === t.parentId && !x.deletedAt).toArray()
    const parent = await DB.tasks.get(t.parentId)
    if (parent && parent.status === 'active' && sibs.every((x) => x.status === 'done')) {
      await log.track(DB.tasks, parent.id)
      await DB.tasks.update(parent.id, { status: 'done', completedAt: iso, updatedAt })
      await logEvent('task.completed', 'task', parent.id, doneTask(parent), at)
      parentDone = parent.title
    }
  }
  await logEvent('task.completed', 'task', id, { ...doneTask(t), snoozeCount: t.snoozeCount, nextId, seriesId: t.seriesId }, at)
  return { nextId, parentDone, undo: () => log.undo() }
}

/**
 * Découpe une tâche en étapes (V0.22) : sous-tâches ordonnées, estimées, dans le même projet ;
 * chacune attend la précédente quand l'ordre compte. La tâche d'origine devient le « parent ».
 */
/** Niveaux d'une étape : l'importance de la tâche ; son urgence pour la première étape seulement. */
export function stepLevels(parent: Pick<Task, 'importance' | 'urgency'>, index: number): Pick<Task, 'importance' | 'urgency' | 'importanceSource' | 'urgencySource'> {
  return { importance: parent.importance, urgency: (index === 0 ? parent.urgency : Math.min(parent.urgency, 1)) as Task['urgency'], importanceSource: 'rule', urgencySource: 'rule' }
}

export async function breakdownTask(parentId: string, steps: Array<{ title: string; durationMin?: number; details?: string }>, opts: { sequential?: boolean } = {}, outer?: UndoLog): Promise<{ ids: string[]; undo: Undo }> {
  const log = outer ?? new UndoLog()
  const parent = await DB.tasks.get(parentId)
  if (!parent) throw new Error('Tâche introuvable')
  const existing = await DB.tasks.filter((x) => x.parentId === parentId && !x.deletedAt).count()
  const ids: string[] = []
  let prev: string | undefined
  for (const [i, st] of steps.slice(0, 12).entries()) {
    // V0.46.2 : seule la première étape hérite de l'urgence ; les suivantes attendent leur tour (urgence 1 au plus).
    // Niveaux « par règle », pas « choisis » : six étapes critiques pour une seule tâche noyaient le Cockpit.
    const levels = stepLevels(parent, i)
    const id = await createTask({ title: st.title, projectId: parent.projectId, tags: [], ...(st.details ? { details: st.details } : {}) }, log)
    const patch: Partial<Task> = { parentId, step: existing + i + 1, ...levels, ...(st.durationMin ? { durationMin: st.durationMin } : {}) }
    if (opts.sequential !== false && prev) patch.blockedBy = [prev]
    // La première étape hérite de la date de la tâche
    if (i === 0 && parent.dueAt) patch.dueAt = parent.dueAt
    await DB.tasks.update(id, patch)
    ids.push(id)
    prev = id
  }
  await logEvent('task.breakdown', 'task', parentId, { n: ids.length })
  return { ids, undo: () => log.undo() }
}

/** « X attend Y » (V0.22) : ajoute ou retire une dépendance ; refuse une boucle. */
export async function setDependency(taskId: string, onId: string, remove = false, outer?: UndoLog): Promise<Undo> {
  const log = outer ?? new UndoLog()
  if (taskId === onId) throw new Error('Une tâche ne peut pas s’attendre elle-même')
  const t = await DB.tasks.get(taskId)
  if (!t) throw new Error('Tâche introuvable')
  if (!remove) {
    // Boucle : Y attend déjà (directement ou non) X
    const seen = new Set<string>()
    const stack = [onId]
    while (stack.length) {
      const cur = stack.pop()!
      if (cur === taskId) throw new Error('Ça ferait une boucle de dépendances')
      if (seen.has(cur)) continue
      seen.add(cur)
      stack.push(...((await DB.tasks.get(cur))?.blockedBy ?? []))
    }
  }
  await log.track(DB.tasks, taskId)
  const cur = t.blockedBy ?? []
  const next = remove ? cur.filter((x) => x !== onId) : [...new Set([...cur, onId])]
  await DB.tasks.update(taskId, { blockedBy: next.length ? next : undefined, updatedAt: nowIso() })
  return () => log.undo()
}

export async function snoozeTask(id: string, kind: SnoozeKind): Promise<{ drifted: boolean; askSplit: boolean; warning?: string; undo: Undo }> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  const laterDays = (await DB.meta.get('laterDays'))?.value as number | undefined
  const driftAfter = (await DB.meta.get('driftAfter'))?.value as number | undefined
  const r = applySnooze(t, kind, new Date(), laterDays, driftAfter)
  await DB.tasks.put({ ...r.task, updatedAt: nowIso() })
  await logEvent('task.snoozed', 'task', id, { kind, count: r.task.snoozeCount, drifted: r.drifted })
  return { drifted: r.drifted, askSplit: r.askSplit, warning: limitWarning(t, r.task.dueAt, new Date()), undo: () => log.undo() }
}

/** Raccourcit les titres des tâches actives (formules d'amorce retirées). Un seul Annuler. */
export async function shortenTitles(): Promise<{ count: number; examples: string[]; undo: Undo }> {
  const log = new UndoLog()
  const examples: string[] = []
  let count = 0
  for (const t of await DB.tasks.filter((x) => !x.deletedAt && (x.status === 'active' || x.status === 'drift')).toArray()) {
    const short = essentialTitle(t.title)
    if (short === t.title) continue
    await log.track(DB.tasks, t.id)
    await DB.tasks.update(t.id, { title: short, updatedAt: nowIso() })
    count++
    if (examples.length < 3) examples.push(short)
  }
  if (count) await logEvent('tasks.titles', 'task', 'many', { count })
  return { count, examples, undo: () => log.undo() }
}

/**
 * « Range le Cockpit » : corrige les titres qui contiennent encore un réglage
 * (« …, rappel 5 min après » devient une vraie relance), puis fusionne les doublons
 * (la première formulation est gardée et reprend les réglages des autres). Un seul Annuler.
 */
/**
 * V0.44 : une seule fois, les titres déjà enregistrés avec « Tâche : … » en tête sont corrigés.
 * Ne touche qu'au début du titre (l'étiquette), jamais au reste.
 */
export async function repairTaskLabels(): Promise<number> {
  if (await getMeta<boolean>('labelFix44')) return 0
  let n = 0
  const open = await DB.tasks.filter((t) => !t.deletedAt && t.status !== 'done').toArray()
  for (const t of open) {
    const clean = stripTaskLabel(t.title)
    if (clean && clean !== t.title) { await DB.tasks.update(t.id, { title: clean[0].toUpperCase() + clean.slice(1), updatedAt: nowIso() }); n++ }
  }
  await setMeta('labelFix44', true)
  return n
}

export async function tidyTasks(): Promise<{ repaired: number; removed: number; titles: string[]; undo: Undo }> {
  const log = new UndoLog()
  let repaired = 0
  const tasks = await DB.tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task').toArray()
  for (const t of tasks) {
    // V0.39 : une consigne restée en titre (« Jarvis crée une tâche à partir de cet e-mail… ») devient l'objet du mail
    const clean = cleanTaskTitle(t.title, t.details ?? '')
    if (clean !== t.title) {
      await log.track(DB.tasks, t.id)
      await DB.tasks.update(t.id, { title: clean, updatedAt: nowIso() })
      t.title = clean
      repaired++
    }
    const short = essentialTitle(t.title)
    if (short !== t.title) {
      await log.track(DB.tasks, t.id)
      await DB.tasks.update(t.id, { title: short, updatedAt: nowIso() })
      t.title = short
      repaired++
    }
    const o = extractReminderOptions(t.title)
    if (!o.followUpMin && !o.alarm && !o.earlyMin) continue
    if (!o.text || o.text === t.title) continue
    await log.track(DB.tasks, t.id)
    const patch: Partial<Task> = { title: o.text[0].toUpperCase() + o.text.slice(1), updatedAt: nowIso() }
    if (o.followUpMin && !t.followUpMin) patch.followUpMin = o.followUpMin
    if (o.alarm) patch.alarm = true
    await DB.tasks.update(t.id, patch)
    repaired++
  }
  const fresh = await DB.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()
  let removed = 0
  const titles: string[] = []
  for (const g of findDuplicates(fresh)) {
    await log.track(DB.tasks, g.keep.id)
    if (Object.keys(g.merged).length) await DB.tasks.update(g.keep.id, { ...g.merged, updatedAt: nowIso() })
    for (const d of g.drop) {
      await log.track(DB.tasks, d.id)
      await DB.tasks.update(d.id, { deletedAt: nowIso(), updatedAt: nowIso() })
      removed++
    }
    titles.push(g.keep.title)
  }
  if (repaired || removed) await logEvent('tasks.tidied', 'task', 'many', { repaired, removed })
  return { repaired, removed, titles, undo: () => log.undo() }
}

/** Bilan du soir : « Tout reporter à demain » en un geste, avec un seul Annuler. */
export async function snoozeMany(ids: string[], kind: SnoozeKind = 'tomorrow'): Promise<{ count: number; drifted: number; undo: Undo }> {
  const undos: Undo[] = []
  let drifted = 0
  for (const id of ids) {
    const r = await snoozeTask(id, kind)
    undos.push(r.undo)
    if (r.drifted) drifted++
  }
  return { count: ids.length, drifted, undo: async () => { for (const u of undos.reverse()) await u() } }
}

/** « Réactiver » : une tâche faite redevient comme avant la coche ; une fantôme revient sans date. */
export async function reviveTask(id: string): Promise<Undo> {
  if ((await DB.tasks.get(id))?.status === 'done') return reopenTask(id)
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  await DB.tasks.update(id, { status: 'active', dueAt: undefined, updatedAt: nowIso() })
  await logEvent('task.revived', 'task', id)
  return () => log.undo()
}

/**
 * Remet une tâche faite à faire (V0.97), avec sa date, et défait ce que la coche avait entraîné : le +1 du suivi, l'élément
 * de liste coché, la tâche découpée close, la prochaine occurrence. Sert aux écrans et à Jarvis.
 */
export async function reopenTask(id: string, outer?: UndoLog): Promise<Undo> {
  const log = outer ?? new UndoLog()
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  const now = nowIso()
  await log.track(DB.tasks, id)
  const patch: Partial<Task> = { status: 'active', completedAt: undefined, deletedAt: undefined, updatedAt: now }
  if (t.status === 'done') {
    // Un rappel coché le reste dans l'app Rappels, qui le renvoie 7 jours : sans nouvel identifiant, il refermerait la tâche
    if (t.kind === 'thread') patch.threadRun = (t.threadRun ?? 0) + 1
    else patch.reopened = (t.reopened ?? 0) + 1
    const plus = t.resolutionId ? await DB.resolutionEntries.where('resolutionId').equals(t.resolutionId).filter((e) => e.at === t.completedAt).first() : undefined
    if (plus) { await log.track(DB.resolutionEntries, plus.id); await DB.resolutionEntries.delete(plus.id) }
    if (t.listItemId) await setItemDone(t.listItemId, false, { log })
    const parent = t.parentId ? await DB.tasks.get(t.parentId) : undefined
    if (parent?.status === 'done') { await log.track(DB.tasks, parent.id); await DB.tasks.update(parent.id, { status: 'active', completedAt: undefined, reopened: (parent.reopened ?? 0) + 1, updatedAt: now }) }
    if (t.recurrence) {
      const open = await DB.tasks.where('seriesId').equals(t.seriesId ?? t.id).filter((x) => x.id !== id && x.status !== 'done' && !x.deletedAt).toArray()
      // L'occurrence née de cette coche porte son heure exacte : elle s'efface. Si la série a déjà continué plus loin, la tâche revient une seule fois, sans se répéter
      const born = open.find((x) => x.createdAt === t.completedAt)
      if (born) { await log.track(DB.tasks, born.id); await DB.tasks.update(born.id, { deletedAt: now, updatedAt: now }) }
      else if (open.length) Object.assign(patch, { recurrence: undefined, seriesId: undefined, scheduledAt: undefined })
    }
  }
  await DB.tasks.update(id, patch)
  await logEvent('task.reopened', 'task', id)
  return () => log.undo()
}

export async function setTaskStatus(id: string, status: Task['status']): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  // V0.97 : un fil terminé garde sa date, comme une tâche cochée
  const now = nowIso()
  await DB.tasks.update(id, { status, ...(status === 'done' ? { completedAt: now } : {}), updatedAt: now })
  const t = status === 'done' ? await DB.tasks.get(id) : undefined
  await logEvent(`task.${status}`, 'task', id, t && doneTask(t), new Date(now))
  return () => log.undo()
}

export async function deleteTask(id: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  await DB.tasks.update(id, { deletedAt: nowIso(), updatedAt: nowIso() })
  await logEvent('task.deleted', 'task', id)
  return () => log.undo()
}

/** Passe périodique (ouverture / retour au premier plan) : règles de matrice + archivage doux. */
export async function sweepTasks(now: Date = new Date()): Promise<{ ghosted: number }> {
  const active = await DB.tasks.where('status').equals('active').toArray()
  let ghosted = 0
  for (const t of active) {
    if (t.deletedAt) continue
    let next = applyMatrixRules(t, now)
    if (shouldGhost(next, now)) {
      next = { ...next, status: 'ghost' }
      ghosted += 1
      await logEvent('task.ghosted', 'task', t.id)
    }
    if (next !== t) await DB.tasks.put({ ...next, updatedAt: now.toISOString() })
  }
  return { ghosted }
}

// ───────────────────────── Projets & tags ─────────────────────────

export async function createProject(input: { name: string; emoji?: string; startDate?: string; targetDate?: string; description?: string }): Promise<string> {
  const now = nowIso()
  const id = uid()
  const order = await DB.projects.count()
  const p: Project = { id, name: input.name.trim() || 'Projet', emoji: input.emoji, status: 'active', startDate: input.startDate, targetDate: input.targetDate, description: input.description ?? '', order, createdAt: now, updatedAt: now }
  await DB.projects.add(p)
  await logEvent('project.created', 'project', id)
  return id
}

export async function updateProject(id: string, patch: Partial<Project>): Promise<void> {
  const before = await DB.projects.get(id)
  await DB.projects.update(id, { ...patch, updatedAt: nowIso() })
  await logEvent('project.updated', 'project', id, Object.keys(patch))
  // V1.04 : la fin d'un projet a enfin une date (« terminer 3 projets cette année »)
  if (before && patch.status && patch.status !== before.status) await logEvent('project.status', 'project', id, { title: patch.name ?? before.name, from: before.status, to: patch.status })
}

/** Suppression douce : les tâches, notes et listes du projet restent, sans projet. */
export async function deleteProject(id: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.projects, id)
  const now = nowIso()
  for (const table of [DB.tasks, DB.notes, DB.lists] as const) {
    const rows = await (table as typeof DB.tasks).where('projectId').equals(id).toArray()
    for (const r of rows) { await log.track(table as typeof DB.tasks, r.id); await (table as typeof DB.tasks).update(r.id, { projectId: undefined, updatedAt: now }) }
  }
  await DB.projects.update(id, { deletedAt: now, updatedAt: now })
  await logEvent('project.deleted', 'project', id)
  return () => log.undo()
}

/** Couverture : enregistre l'image (déjà compressée) comme pièce jointe locale, avec son crédit. */
export async function setProjectCover(id: string, cover?: { blob: Blob; width?: number; height?: number; credit?: { label: string; url: string } }): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.projects, id)
  let coverAttachmentId: string | undefined
  if (cover) {
    coverAttachmentId = uid()
    const att: Attachment = { id: coverAttachmentId, blob: cover.blob, mime: cover.blob.type || 'image/jpeg', bytes: cover.blob.size, width: cover.width, height: cover.height, createdAt: nowIso() }
    await DB.attachments.add(att)
    log.created(DB.attachments, coverAttachmentId)
  }
  await DB.projects.update(id, { coverAttachmentId, coverCredit: cover?.credit, updatedAt: nowIso() })
  await logEvent('project.cover', 'project', id)
  return () => log.undo()
}

export async function setTaskProject(id: string, projectId?: string): Promise<void> {
  const t = await DB.tasks.get(id)
  await DB.tasks.update(id, { projectId, stageId: t?.projectId === projectId ? t?.stageId : undefined, updatedAt: nowIso() })
}

// Étapes de projet : gardées dans le projet, triées par date de début.
const sortStages = (st: ProjectStage[]) => [...st].sort((a, b) => (a.start ?? '9999').localeCompare(b.start ?? '9999'))

export async function addProjectStage(projectId: string, input: { name: string; start?: string; end?: string }): Promise<string> {
  const p = await DB.projects.get(projectId)
  if (!p) throw new Error('Projet introuvable')
  const id = uid()
  await DB.projects.update(projectId, { stages: sortStages([...(p.stages ?? []), { id, name: input.name.trim() || 'Étape', start: input.start, end: input.end }]), updatedAt: nowIso() })
  await logEvent('project.stageAdded', 'project', projectId, { stageId: id })
  return id
}

export async function updateProjectStage(projectId: string, stageId: string, patch: Partial<Omit<ProjectStage, 'id'>>): Promise<void> {
  const p = await DB.projects.get(projectId)
  if (!p) return
  await DB.projects.update(projectId, { stages: sortStages((p.stages ?? []).map((s) => (s.id === stageId ? { ...s, ...patch } : s))), updatedAt: nowIso() })
}

/** Supprime une étape : ses tâches restent dans le projet, sans étape. */
export async function deleteProjectStage(projectId: string, stageId: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.projects, projectId)
  const p = await DB.projects.get(projectId)
  if (!p) return () => log.undo()
  for (const t of await DB.tasks.where('projectId').equals(projectId).filter((x) => x.stageId === stageId).toArray()) {
    await log.track(DB.tasks, t.id)
    await DB.tasks.update(t.id, { stageId: undefined, updatedAt: nowIso() })
  }
  await DB.projects.update(projectId, { stages: (p.stages ?? []).filter((s) => s.id !== stageId), updatedAt: nowIso() })
  return () => log.undo()
}

// Tags : une seule forme par sujet. « #Santé », « #sante » et « #santé » sont le même tag ;
// « #health » le devient via un alias (fusion dans Réglages → Tags).

export async function getTagAliases(): Promise<TagAliases> {
  return ((await DB.meta.get('tagAliases'))?.value as TagAliases | undefined) ?? {}
}

/** Tous les tags utilisés (tâches et notes vivantes), avec leur nombre d'usages. */
export async function listTags(): Promise<Array<{ tag: string; count: number }>> {
  const counts = new Map<string, number>()
  const add = (tags: string[]) => tags.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1))
  await DB.tasks.filter((t) => !t.deletedAt).each((t) => add(t.tags ?? []))
  await DB.notes.filter((n) => !n.deletedAt).each((n) => add(n.tags ?? []))
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

export async function canonicalizeTags(raw: string[]): Promise<string[]> {
  if (raw.length === 0) return []
  const known = (await listTags()).map((t) => t.tag)
  return canonicalTags(raw, known, await getTagAliases())
}

export async function setTaskTags(id: string, tags: string[]): Promise<void> {
  await DB.tasks.update(id, { tags: await canonicalizeTags(tags), updatedAt: nowIso() })
}

/** Fusionne un tag dans un autre partout (tâches, notes) et retient l'alias pour la suite. */
export async function mergeTag(from: string, into: string): Promise<Undo> {
  const src = normalizeTag(from)
  const dst = normalizeTag(into)
  if (!src || !dst || src === dst) return async () => {}
  const log = new UndoLog()
  await log.track(DB.meta, 'tagAliases')
  const swap = (tags: string[]) => [...new Set(tags.map((t) => (t === src ? dst : t)))].sort()
  for (const t of await DB.tasks.filter((x) => x.tags?.includes(src)).toArray()) {
    await log.track(DB.tasks, t.id)
    await DB.tasks.update(t.id, { tags: swap(t.tags), updatedAt: nowIso() })
  }
  for (const n of await DB.notes.filter((x) => x.tags?.includes(src)).toArray()) {
    await log.track(DB.notes, n.id)
    await DB.notes.update(n.id, { tags: swap(n.tags), updatedAt: nowIso() })
  }
  const aliases = await getTagAliases()
  for (const k of Object.keys(aliases)) if (aliases[k] === src) aliases[k] = dst
  if (tagKey(src) !== tagKey(dst)) aliases[tagKey(src)] = dst
  delete aliases[tagKey(dst)]
  await DB.meta.put({ key: 'tagAliases', value: aliases })
  await logEvent('tag.merged', 'tag', src, { into: dst })
  return () => log.undo()
}

/** Ajoute un synonyme sans toucher aux données : « health » → « santé ». */
export async function addTagAlias(alias: string, target: string): Promise<void> {
  const a = tagKey(alias)
  const t = normalizeTag(target)
  if (!a || !t || a === tagKey(t)) return
  const used = (await listTags()).some((x) => tagKey(x.tag) === a)
  if (used) { await mergeTag(alias, t); return }
  await DB.meta.put({ key: 'tagAliases', value: { ...(await getTagAliases()), [a]: t } })
}

export async function removeTagAlias(alias: string): Promise<void> {
  const aliases = await getTagAliases()
  delete aliases[alias]
  await DB.meta.put({ key: 'tagAliases', value: aliases })
}

export async function setNoteMeta(id: string, patch: { tags?: string[]; projectId?: string | null }): Promise<void> {
  const upd: Partial<Note> = { updatedAt: nowIso() }
  if (patch.tags) upd.tags = await canonicalizeTags(patch.tags)
  if (patch.projectId !== undefined) upd.projectId = patch.projectId ?? undefined
  await DB.notes.update(id, upd)
}

export async function setListProject(id: string, projectId?: string): Promise<void> {
  await DB.lists.update(id, { projectId, updatedAt: nowIso() })
}

// ───────────────────────── Listes ─────────────────────────

/** V1.00 : sans thème, il redevient automatique. */
export async function setListTheme(id: string, theme?: ListTheme): Promise<void> {
  await DB.lists.update(id, { theme, updatedAt: nowIso() })
}

export async function createList(name: string, projectId?: string): Promise<string> {
  const now = nowIso()
  const id = uid()
  const base = name.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'liste'
  let slug = base
  for (let i = 2; await DB.lists.where('slug').equals(slug).first(); i++) slug = `${base}-${i}`
  const order = await DB.lists.count()
  await DB.lists.add({ id, name: name.trim(), slug, order, builtIn: false, mirrorToReminders: true, projectId, createdAt: now, updatedAt: now })
  await logEvent('list.created', 'list', id)
  return id
}

export async function deleteList(id: string): Promise<Undo> {
  const l = await DB.lists.get(id)
  if (!l || l.builtIn) throw new Error('Les listes de départ ne se suppriment pas')
  const log = new UndoLog()
  await log.track(DB.lists, id)
  await DB.lists.update(id, { deletedAt: nowIso(), updatedAt: nowIso() })
  await logEvent('list.deleted', 'list', id, { title: l.name })
  return () => log.undo()
}

export async function renameList(id: string, name: string): Promise<void> {
  await DB.lists.update(id, { name: name.trim(), updatedAt: nowIso() })
}

export async function addListItem(listId: string, text: string, extra: Partial<Pick<ListItem, 'url' | 'attachmentId' | 'externalId' | 'kind' | 'summary' | 'info' | 'noteId' | 'notes'>> = {}, log?: UndoLog): Promise<string> {
  const now = nowIso()
  const id = uid()
  const order = Date.now()
  await DB.listItems.add({ id, listId, text: text.trim(), done: false, order, createdAt: now, updatedAt: now, ...extra })
  log?.created(DB.listItems, id)
  await logEvent('listItem.added', 'listItem', id, { listId })
  return id
}

export async function toggleListItem(id: string): Promise<void> {
  const it = await DB.listItems.get(id)
  if (it) await setItemDone(id, !it.done)
}

/** Ce que le journal garde d'un élément coché : son texte et sa liste. */
async function doneItem(it: ListItem) {
  const list = await DB.lists.get(it.listId)
  return { title: it.text, listId: it.listId, ...(list ? { list: list.name } : {}) }
}

/** Coche ou décoche un élément. Tous les chemins passent ici (écran, tâche liée, Rappels, Jarvis) : aucun n'oublie le journal. */
export async function setItemDone(id: string, done: boolean, { at = new Date(), log }: { at?: Date; log?: UndoLog } = {}): Promise<void> {
  const it = await DB.listItems.get(id)
  if (!it) return
  await log?.track(DB.listItems, id)
  const iso = at.toISOString()
  // Décoché : un nouveau rappel sur l'iPhone. L'ancien reste coché dans Rappels, qui le renvoie 7 jours : il recocherait l'élément
  const again = it.done && !done ? { reopened: (it.reopened ?? 0) + 1 } : {}
  await DB.listItems.update(id, { done, doneAt: done ? iso : undefined, ...again, updatedAt: nowIso() })
  if (it.done !== done) await logEvent(done ? 'listItem.checked' : 'listItem.unchecked', 'listItem', id, await doneItem(it), at)
}

export async function updateListItem(id: string, text: string, extra: Partial<Pick<ListItem, 'kind' | 'summary' | 'info' | 'url' | 'notes'>> = {}): Promise<void> {
  await DB.listItems.update(id, { text: text.trim(), ...extra, updatedAt: nowIso() })
}

export async function deleteListItem(id: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.listItems, id)
  await DB.listItems.update(id, { deletedAt: nowIso(), updatedAt: nowIso() })
  return () => log.undo()
}

export async function clearDoneItems(listId: string): Promise<Undo> {
  const log = new UndoLog()
  const items = await DB.listItems.where('listId').equals(listId).filter((i) => i.done && !i.deletedAt).toArray()
  const now = nowIso()
  for (const i of items) {
    await log.track(DB.listItems, i.id)
    await DB.listItems.update(i.id, { deletedAt: now, updatedAt: now })
  }
  return () => log.undo()
}

export async function promoteListItem(id: string): Promise<{ taskId: string; undo: Undo }> {
  const it = await DB.listItems.get(id)
  if (!it) throw new Error('Élément introuvable')
  const list = await DB.lists.get(it.listId)
  const log = new UndoLog()
  await log.track(DB.listItems, id)
  const taskId = await createTask({
    title: it.text,
    details: [list ? `Depuis la liste ${list.name}` : '', it.url ?? '', it.notes ?? ''].filter(Boolean).join('\n'),
    listItemId: id,
    attachmentIds: it.attachmentId ? [it.attachmentId] : undefined,
  }, log)
  await DB.listItems.update(id, { promotedTaskId: taskId, updatedAt: nowIso() })
  await logEvent('listItem.promoted', 'listItem', id, { taskId })
  return { taskId, undo: () => log.undo() }
}

// ───────────────────────── Résolutions ─────────────────────────

/** Nouveau suivi (V0.21) : créé depuis la page Suivi ou par Jarvis. */
export async function createResolution(input: { name: string; description?: string; goal?: Resolution['goal']; streak?: Resolution['streak'] }): Promise<string> {
  const now = nowIso()
  const id = uid()
  const base = input.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'suivi'
  let slug = base
  for (let i = 2; await DB.resolutions.where('slug').equals(slug).first(); i++) slug = `${base}-${i}`
  const order = await DB.resolutions.count()
  await DB.resolutions.add({ id, name: input.name, slug, description: input.description ?? '', order, ...(input.goal ? { goal: input.goal } : {}), ...(input.streak ? { streak: input.streak } : {}), createdAt: now, updatedAt: now })
  await logEvent('resolution.created', 'resolution', id)
  return id
}

export async function incrementResolution(resolutionId: string, delta: 1 | -1 = 1, comment?: string, log?: UndoLog, at: Date = new Date()): Promise<string> {
  const id = uid()
  await DB.resolutionEntries.add({ id, resolutionId, at: at.toISOString(), off: offsetOf(at), delta, comment: comment?.trim() || undefined })
  log?.created(DB.resolutionEntries, id)
  await logEvent('resolution.increment', 'resolution', resolutionId, { delta }, at)
  return id
}

export async function setResolutionStreak(id: string, streak?: StreakRule): Promise<void> {
  await DB.resolutions.update(id, { streak, updatedAt: nowIso() })
  await logEvent('resolution.streak', 'resolution', id, streak)
}

export async function setResolutionGoal(id: string, goal?: { n: number; per: 'week' | 'month' | 'year' }): Promise<void> {
  await DB.resolutions.update(id, { goal, updatedAt: nowIso() })
  await logEvent('resolution.goal', 'resolution', id, goal)
}

export async function undoEntry(entryId: string): Promise<void> {
  await DB.resolutionEntries.delete(entryId)
}

/** « Le Fil du Cockpit » : +1 au premier lancement de chaque jour (heure locale). */
export async function trackAppUsage(now: Date = new Date()): Promise<boolean> {
  const day = format(now, 'yyyy-MM-dd')
  const last = (await DB.meta.get('lastUsageDay'))?.value as string | undefined
  // V1.04 : en rentrant d'un pays plus à l'est, la date recule d'un jour : ce jour est déjà compté
  if (last && last >= day && last <= format(addDays(now, 1), 'yyyy-MM-dd')) return false
  const fil = await DB.resolutions.filter((r) => r.autoTrack === 'appUsage').first()
  await DB.meta.put({ key: 'lastUsageDay', value: day })
  if (!fil) return false
  await incrementResolution(fil.id, 1, undefined, undefined, now)
  return true
}

// ───────────────────────── Notes ─────────────────────────

export async function saveNote(input: { id?: string; title: string; body: string; attachmentIds?: string[]; projectId?: string }, log?: UndoLog): Promise<Note> {
  const now = nowIso()
  const existing = input.id ? await DB.notes.get(input.id) : undefined
  // V0.31 : on garde ce qui n'est pas le texte (épingle, ouvertures, actions écartées), perdu jusqu'ici à chaque frappe
  const note: Note = {
    ...existing,
    id: existing?.id ?? input.id ?? uid(),
    title: input.title.trim(),
    body: input.body,
    attachmentIds: input.attachmentIds ?? existing?.attachmentIds ?? [],
    keywords: existing?.keywords ?? [],
    projectId: existing ? existing.projectId : input.projectId,
    tags: await canonicalizeTags([...(existing?.tags ?? []), ...hashtagsIn(input.body)]),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  if (log) {
    if (existing) await log.track(DB.notes, note.id)
    else log.created(DB.notes, note.id)
  }
  await DB.notes.put(note)
  await logEvent(existing ? 'note.updated' : 'note.created', 'note', note.id)
  await recomputeNoteLinks(note.id)
  return note
}

export async function deleteNote(id: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.notes, id)
  await DB.notes.update(id, { deletedAt: nowIso(), updatedAt: nowIso() })
  const links = await DB.noteLinks.where('fromId').equals(id).toArray()
  for (const l of links) { await log.track(DB.noteLinks, l.id) }
  await DB.noteLinks.where('fromId').equals(id).delete()
  return () => log.undo()
}

/** Tags et projet ajoutés au texte : un tag ou un projet commun rapproche deux éléments. */
function contextWords(tags: string[] | undefined, projectId: string | undefined, projects: Map<string, Project>): string {
  const p = projectId ? projects.get(projectId) : undefined
  return [...(tags ?? []).map((t) => `${t} ${t}`), p ? `${p.name} ${p.name}` : ''].join(' ')
}

export async function buildLinkCorpus(): Promise<LinkDoc[]> {
  const [notes, tasks, lists, items, resolutions, projects] = await Promise.all([
    DB.notes.toArray(), DB.tasks.toArray(), DB.lists.toArray(), DB.listItems.toArray(), DB.resolutions.toArray(), DB.projects.toArray(),
  ])
  const pm = new Map(projects.map((p) => [p.id, p]))
  return [
    ...notes.filter((n) => !n.deletedAt).map((n) => ({ type: 'note' as const, id: n.id, name: n.title, text: `${n.body} ${contextWords(n.tags, n.projectId, pm)}` })),
    ...tasks.filter((t) => !t.deletedAt && t.status !== 'done').map((t) => ({ type: 'task' as const, id: t.id, name: t.title, text: `${t.details ?? ''} ${contextWords(t.tags, t.projectId, pm)}` })),
    ...lists.filter((l) => !l.deletedAt).map((l) => ({ type: 'list' as const, id: l.id, name: l.name, text: '' })),
    ...items.filter((i) => !i.deletedAt && !i.done).map((i) => ({ type: 'listItem' as const, id: i.id, name: i.text, text: '' })),
    ...resolutions.filter((r) => !r.deletedAt).map((r) => ({ type: 'resolution' as const, id: r.id, name: r.name, text: r.description })),
    ...projects.filter((p) => !p.deletedAt).map((p) => ({ type: 'project' as const, id: p.id, name: p.name, text: p.description })),
  ]
}

export async function recomputeNoteLinks(noteId: string): Promise<void> {
  const note = await DB.notes.get(noteId)
  if (!note) return
  const corpus = await buildLinkCorpus()
  const pm = new Map((await DB.projects.toArray()).map((p) => [p.id, p]))
  const src: LinkDoc = { type: 'note', id: note.id, name: note.title, text: `${note.body} ${contextWords(note.tags, note.projectId, pm)}` }
  const links = computeLinks(src, corpus)
  const idf = buildIdf(corpus.map((d) => tokenize(`${d.name ?? ''} ${d.text}`)))
  await DB.transaction('rw', DB.noteLinks, DB.notes, async () => {
    await DB.noteLinks.where('fromId').equals(noteId).delete()
    await DB.noteLinks.bulkAdd(links.map((l) => ({ id: uid(), fromId: noteId, ...l })))
    await DB.notes.update(noteId, { keywords: keywordsOf(`${note.title} ${note.body}`, idf) })
  })
}

/** Recalcule les liens de toutes les notes (les tâches et éléments créés après une note y sont rattachés). */
export async function recomputeAllNoteLinks(): Promise<number> {
  const notes = await DB.notes.filter((n) => !n.deletedAt).toArray()
  for (const n of notes) await recomputeNoteLinks(n.id)
  await DB.meta.put({ key: 'linksComputedAt', value: nowIso() })
  return notes.length
}

// ───────────────────────── Notes : palier 1 ─────────────────────────

export async function noteOpened(id: string): Promise<void> {
  const n = await DB.notes.get(id)
  if (!n) return
  await DB.notes.update(id, { openCount: (n.openCount ?? 0) + 1, lastOpenedAt: nowIso() })
}

/** « Créer la tâche ? » depuis une action repérée dans une note : la tâche garde le lien vers sa note. */
export async function createTaskFromNote(noteId: string, a: FoundAction): Promise<{ id: string; undo: Undo }> {
  const n = await DB.notes.get(noteId)
  const log = new UndoLog()
  const id = await createTask({
    title: a.title, dueAt: a.dueAt, hardDeadline: a.hardDeadline, projectId: n?.projectId, tags: n?.tags,
    details: n ? `Depuis la note « ${n.title || n.body.split('\n')[0].slice(0, 40)} »` : undefined, sourceNoteId: noteId,
  }, log)
  await logEvent('note.actionCreated', 'note', noteId, { taskId: id })
  return { id, undo: () => log.undo() }
}

export async function dismissNoteAction(noteId: string, key: string): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.notes, noteId)
  const n = await DB.notes.get(noteId)
  if (n) await DB.notes.update(noteId, { dismissedActions: [...new Set([...(n.dismissedActions ?? []), key])] })
  return () => log.undo()
}

/** Actions repérées dans une note, sans celles déjà créées en tâche ou écartées. */
export async function pendingNoteActions(noteId: string, now: Date = new Date()): Promise<FoundAction[]> {
  const n = await DB.notes.get(noteId)
  if (!n) return []
  const made = new Set((await DB.tasks.filter((t) => t.sourceNoteId === noteId && !t.deletedAt).toArray()).map((t) => normalizePhrase(t.title)))
  const dismissed = new Set(n.dismissedActions ?? [])
  return extractActions(n.body, now).filter((a) => !made.has(a.key) && !dismissed.has(a.key))
}

/** Poids de chaque note vivante (0–1). */
export async function noteWeights(now: Date = new Date()): Promise<Map<string, number>> {
  const [notes, links, tasks] = await Promise.all([DB.notes.filter((n) => !n.deletedAt).toArray(), DB.noteLinks.toArray(), DB.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()])
  const tmap = new Map(tasks.map((t) => [t.id, t]))
  const out = new Map<string, number>()
  for (const n of notes) {
    const ls = links.filter((l) => l.fromId === n.id)
    const linkedTasks = [...ls.filter((l) => l.toType === 'task').map((l) => tmap.get(l.toId)), ...tasks.filter((t) => t.sourceNoteId === n.id)].filter(Boolean) as Task[]
    const d = findDate(n.body, now)
    out.set(n.id, noteWeight({
      updatedAt: n.updatedAt, lastOpenedAt: n.lastOpenedAt, openCount: n.openCount, links: ls.length,
      taskPressure: Math.max(0, ...linkedTasks.map(pressure)), hasUpcomingDate: Boolean(d && d.date > now),
    }, now))
  }
  return out
}

/**
 * Notes utiles pour une tâche (les deux sens) : sa note d'origine, les notes qui pointent vers elle,
 * puis les plus proches par le texte, les tags et le projet. Triées par pertinence × poids, 3 au plus.
 */
export async function relatedNotesForTask(taskId: string, max = 3): Promise<Array<{ note: Note; reason: string }>> {
  const t = await DB.tasks.get(taskId)
  if (!t) return []
  const scores = new Map<string, { s: number; reason: string }>()
  const bump = (id: string, s: number, reason: string) => { const cur = scores.get(id); if (!cur || s > cur.s) scores.set(id, { s, reason }) }
  if (t.sourceNoteId) bump(t.sourceNoteId, 2, 'note d’origine')
  for (const l of await DB.noteLinks.where('[toType+toId]').equals(['task', taskId]).toArray()) bump(l.fromId, 1 + l.score, l.reason)
  const corpus = (await buildLinkCorpus()).filter((d) => d.type === 'note')
  const pm = new Map((await DB.projects.toArray()).map((p) => [p.id, p]))
  for (const l of computeLinks({ type: 'task', id: t.id, name: t.title, text: `${t.details ?? ''} ${contextWords(t.tags, t.projectId, pm)}` }, corpus)) bump(l.toId, l.score, l.reason)
  const weights = await noteWeights()
  const ranked = [...scores].filter(([id]) => weights.has(id)).map(([id, v]) => ({ id, ...v, r: v.s * (0.6 + 0.4 * (weights.get(id) ?? 0)) }))
    .sort((a, b) => b.r - a.r).slice(0, max)
  const out: Array<{ note: Note; reason: string }> = []
  for (const x of ranked) { const note = await DB.notes.get(x.id); if (note) out.push({ note, reason: x.reason }) }
  return out
}

// ───────────────────────── Corbeille ─────────────────────────

export const TRASH_DAYS = 30

const DONE = ['task.completed', 'task.done', 'listItem.checked']
const OPEN = ['task.reopened', 'task.active', 'listItem.unchecked']

/**
 * V1.04 : le dernier mot du journal, avant un effacement définitif. Une coche d'avant cette version n'y avait pas de titre, une
 * coche venue d'ailleurs pouvait y manquer, et une coche annulée y passait encore pour faite. Le livre lu en janvier et retiré
 * de sa liste compte donc toujours en décembre.
 */
async function lastWord(rows: Array<{ id: string; type: 'task' | 'listItem'; done: boolean; at?: string; keep: { title: string } }>, now: Date): Promise<void> {
  if (!rows.length) return
  const said = new Map<string, AppEvent[]>()
  for (const e of await DB.events.where('entityId').anyOf(rows.map((r) => r.id)).sortBy('at')) said.set(e.entityId, [...(said.get(e.entityId) ?? []), e])
  for (const r of rows) {
    const mine = said.get(r.id) ?? []
    for (const e of mine) {
      if (!DONE.includes(e.type) && e.type !== 'thread.session') continue
      if ((e.payload as { title?: string } | undefined)?.title) continue
      await DB.events.update(e.id, { payload: { ...(e.payload as object | undefined), ...r.keep } })
    }
    const last = mine.filter((e) => DONE.includes(e.type) || OPEN.includes(e.type)).at(-1)
    const known = Boolean(last && DONE.includes(last.type))
    if (r.done && !known) await logEvent(r.type === 'task' ? 'task.completed' : 'listItem.checked', r.type, r.id, r.keep, new Date(r.at ?? now))
    if (!r.done && known) await logEvent(r.type === 'task' ? 'task.reopened' : 'listItem.unchecked', r.type, r.id, undefined, now)
  }
}

/** Supprime définitivement ce qui est à la corbeille depuis plus de 30 jours, puis les pièces jointes orphelines. */
export async function purgeTrash(now: Date = new Date()): Promise<number> {
  const limit = new Date(now.getTime() - TRASH_DAYS * 86_400_000).toISOString()
  let n = 0
  // V0.48 : une note entrée dans un carnet n'est pas à la corbeille : c'est une source, gardée tant que le carnet vit
  const old = <T extends { deletedAt?: string; inNotebook?: string }>(x: T) => Boolean(x.deletedAt && x.deletedAt < limit && !x.inNotebook)
  const tasks = await DB.tasks.filter(old).toArray()
  await lastWord(tasks.map((t) => ({ id: t.id, type: 'task', done: t.status === 'done', at: t.completedAt ?? t.deletedAt, keep: doneTask(t) })), now)
  const items = await DB.listItems.filter(old).toArray()
  await lastWord(await Promise.all(items.map(async (i) => ({ id: i.id, type: 'listItem' as const, done: i.done, at: i.doneAt ?? i.deletedAt, keep: await doneItem(i) }))), now)
  for (const table of [DB.tasks, DB.listItems, DB.notes, DB.lists] as const) {
    const ids = (await (table as typeof DB.tasks).filter(old).primaryKeys()) as string[]
    await (table as typeof DB.tasks).bulkDelete(ids)
    n += ids.length
  }
  const inboxIds = (await DB.inbox.filter((i) => i.status !== 'new' && i.updatedAt < limit).primaryKeys()) as string[]
  await DB.inbox.bulkDelete(inboxIds)
  n += inboxIds.length
  const noteIds = new Set((await DB.notes.toCollection().primaryKeys()) as string[])
  const orphanLinks = (await DB.noteLinks.filter((l) => !noteIds.has(l.fromId)).primaryKeys()) as string[]
  await DB.noteLinks.bulkDelete(orphanLinks)
  // Pièces jointes encore référencées quelque part
  const used = new Set<string>()
  for (const i of await DB.inbox.toArray()) if (i.attachmentId) used.add(i.attachmentId)
  for (const t of await DB.tasks.toArray()) t.attachmentIds?.forEach((a) => used.add(a))
  for (const i of await DB.listItems.toArray()) if (i.attachmentId) used.add(i.attachmentId)
  for (const x of await DB.notes.toArray()) x.attachmentIds.forEach((a) => used.add(a))
  for (const p of await DB.projects.toArray()) if (p.coverAttachmentId) used.add(p.coverAttachmentId)
  // PDF des carnets de voyage (meta « trips »)
  for (const t of Object.values(((await DB.meta.get('trips'))?.value ?? {}) as Record<string, { pdfId?: string; old?: Array<{ pdfId: string }> }>)) { if (t.pdfId) used.add(t.pdfId); t.old?.forEach((o) => used.add(o.pdfId)) }
  const orphans = ((await DB.attachments.toCollection().primaryKeys()) as string[]).filter((id) => !used.has(id))
  await DB.attachments.bulkDelete(orphans)
  return n + orphans.length
}

// ───────────────────────── Divers ─────────────────────────

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await DB.meta.get(key))?.value as T | undefined
}
export async function setMeta(key: string, value: unknown): Promise<void> {
  await DB.meta.put({ key, value })
}

/**
 * V0.18, une fois : retire les tâches nées d'une consigne mal comprise (« …, tu peux supprimer »).
 * Un seul Annuler remet tout.
 */
export async function cleanupJarvisMistakes(): Promise<{ titles: string[]; undo: Undo }> {
  const log = new UndoLog()
  const titles: string[] = []
  const plain = (x: string) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’‘]/g, "'")
  const live = await DB.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray()
  const bogus = live.filter((t) => /\b(?:tu peux (?:la |le )?supprimer|peux-tu (?:la |le )?supprimer|tu peux l'effacer)\b/.test(plain(t.title)))
  for (const t of bogus) {
    await log.track(DB.tasks, t.id)
    await DB.tasks.update(t.id, { deletedAt: nowIso(), updatedAt: nowIso() })
    titles.push(t.title)
  }
  return { titles, undo: () => log.undo() }
}
