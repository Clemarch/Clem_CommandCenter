/**
 * Couche d'actions : SEULE porte d'écriture de l'app.
 * Chaque action journalise un événement et renvoie de quoi annuler.
 * C'est aussi l'API que Jarvis utilisera plus tard.
 */
import { format } from 'date-fns'
import { db, type CockpitDB } from '../../db/schema'
import type {
  AppEvent, Attachment, InboxItem, InboxKind, Level, ListItem, Note, Project, Recurrence, StreakRule, Task, TaskKind, TriageTarget,
} from '../../db/types'
import { nowIso, uid } from '../../lib/ids'
import { domainOf, extractUrl } from '../../lib/text'
import { applyMatrixRules, resetUrgency as rUrg, setImportance, setUrgency } from '../rules/matrix'
import { canonicalTags, hashtagsIn, normalizeTag, tagKey, type TagAliases } from '../rules/tags'
import { applySnooze, shouldGhost, type SnoozeKind } from '../rules/snooze'
import { buildNextOccurrence } from '../rules/recurrence'
import { suggestTriage } from '../rules/inboxRules'
import { computeLinks, keywordsOf, buildIdf, type LinkDoc } from '../rules/linking'
import { tokenize } from '../../lib/text'
import { UndoLog, type Undo } from './undo'

let DB: CockpitDB = db
/** Pour les tests. */
export function useDb(d: CockpitDB) { DB = d }
export function currentDb() { return DB }

async function logEvent(type: string, entityType: string, entityId: string, payload?: unknown) {
  const e: AppEvent = { id: uid(), at: nowIso(), type, entityType, entityId, payload }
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
  const item = await DB.inbox.get(inboxId)
  if (!item) throw new Error('Élément introuvable')
  const log = new UndoLog()
  await log.track(DB.inbox, inboxId)
  const title = titleFromInbox(item)
  let createdId: string
  if (target === 'task') {
    createdId = await createTask({ title, details: item.url, attachmentIds: item.attachmentId ? [item.attachmentId] : undefined }, log)
  } else if (target === 'list') {
    if (!refId) throw new Error('Liste manquante')
    createdId = await addListItem(refId, item.text ?? title, { url: item.url, attachmentId: item.attachmentId }, log)
  } else if (target === 'note') {
    const body = [item.text && item.text !== title ? item.text : '', item.url && !item.text?.includes(item.url) ? item.url : ''].filter(Boolean).join('\n\n')
    createdId = (await saveNote({ title, body, attachmentIds: item.attachmentId ? [item.attachmentId] : [] }, log)).id
  } else {
    if (!refId) throw new Error('Résolution manquante')
    createdId = await incrementResolution(refId, 1, item.text, log)
  }
  await DB.inbox.update(inboxId, { status: 'triaged', triagedTo: { type: target, id: createdId }, updatedAt: nowIso() })
  await logEvent('inbox.triaged', 'inbox', inboxId, { target, createdId })
  return { type: target, id: createdId, undo: () => log.undo() }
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
  tags?: string[]
  nudgeEveryDays?: number
  hardDeadline?: string
  windowStart?: string
  windowEnd?: string
  dueAt?: string
  recurrence?: Recurrence
  listItemId?: string
  attachmentIds?: string[]
}

export async function createTask(input: TaskInput, log?: UndoLog): Promise<string> {
  const now = new Date()
  const id = uid()
  const kind = input.kind ?? 'task'
  let task: Task = {
    id,
    kind,
    title: input.title.trim() || 'Sans titre',
    details: input.details,
    status: 'active',
    importance: input.importance ?? 0,
    importanceSource: input.importance !== undefined ? 'user' : 'rule',
    urgency: input.urgency ?? 0,
    urgencySource: input.urgency !== undefined ? 'user' : 'rule',
    projectId: input.projectId,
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
  await DB.threadSessions.add({ id, taskId, at: at.toISOString(), note: note?.trim() || undefined, resolutionEntryId })
  log.created(DB.threadSessions, id)
  const latest = t.lastSessionAt && t.lastSessionAt > at.toISOString() ? t.lastSessionAt : at.toISOString()
  await DB.tasks.update(taskId, { lastSessionAt: latest, dueAt: undefined, snoozeCount: 0, updatedAt: nowIso() })
  await logEvent('thread.session', 'task', taskId)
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

export async function completeTask(id: string, at: Date = new Date()): Promise<{ nextId?: string; undo: Undo }> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  const iso = at.toISOString()
  await DB.tasks.put({ ...t, status: 'done', completedAt: iso, updatedAt: iso })
  let nextId: string | undefined
  if (t.recurrence) {
    nextId = uid()
    await DB.tasks.add(buildNextOccurrence(t, at, nextId))
    log.created(DB.tasks, nextId)
  }
  if (t.resolutionId) {
    await incrementResolution(t.resolutionId, 1, t.title, log, at)
  }
  if (t.listItemId) {
    await log.track(DB.listItems, t.listItemId)
    await DB.listItems.update(t.listItemId, { done: true, doneAt: iso, updatedAt: iso })
  }
  await logEvent('task.completed', 'task', id, { snoozeCount: t.snoozeCount, nextId, seriesId: t.seriesId })
  return { nextId, undo: () => log.undo() }
}

export async function snoozeTask(id: string, kind: SnoozeKind): Promise<{ drifted: boolean; askSplit: boolean; undo: Undo }> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  const t = await DB.tasks.get(id)
  if (!t) throw new Error('Tâche introuvable')
  const laterDays = (await DB.meta.get('laterDays'))?.value as number | undefined
  const driftAfter = (await DB.meta.get('driftAfter'))?.value as number | undefined
  const r = applySnooze(t, kind, new Date(), laterDays, driftAfter)
  await DB.tasks.put({ ...r.task, updatedAt: nowIso() })
  await logEvent('task.snoozed', 'task', id, { kind, count: r.task.snoozeCount, drifted: r.drifted })
  return { drifted: r.drifted, askSplit: r.askSplit, undo: () => log.undo() }
}

export async function reviveTask(id: string): Promise<void> {
  await DB.tasks.update(id, { status: 'active', dueAt: undefined, updatedAt: nowIso() })
  await logEvent('task.revived', 'task', id)
}

export async function setTaskStatus(id: string, status: Task['status']): Promise<Undo> {
  const log = new UndoLog()
  await log.track(DB.tasks, id)
  await DB.tasks.update(id, { status, updatedAt: nowIso() })
  await logEvent(`task.${status}`, 'task', id)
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
  await DB.projects.update(id, { ...patch, updatedAt: nowIso() })
  await logEvent('project.updated', 'project', id, Object.keys(patch))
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
  await DB.tasks.update(id, { projectId, updatedAt: nowIso() })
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
  await logEvent('list.deleted', 'list', id)
  return () => log.undo()
}

export async function renameList(id: string, name: string): Promise<void> {
  await DB.lists.update(id, { name: name.trim(), updatedAt: nowIso() })
}

export async function addListItem(listId: string, text: string, extra: Partial<Pick<ListItem, 'url' | 'attachmentId' | 'externalId'>> = {}, log?: UndoLog): Promise<string> {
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
  if (!it) return
  const now = nowIso()
  await DB.listItems.update(id, { done: !it.done, doneAt: !it.done ? now : undefined, updatedAt: now })
  await logEvent(it.done ? 'listItem.unchecked' : 'listItem.checked', 'listItem', id)
}

export async function updateListItem(id: string, text: string): Promise<void> {
  await DB.listItems.update(id, { text: text.trim(), updatedAt: nowIso() })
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
    details: [list ? `Depuis la liste ${list.name}` : '', it.url ?? ''].filter(Boolean).join('\n'),
    listItemId: id,
    attachmentIds: it.attachmentId ? [it.attachmentId] : undefined,
  }, log)
  await DB.listItems.update(id, { promotedTaskId: taskId, updatedAt: nowIso() })
  await logEvent('listItem.promoted', 'listItem', id, { taskId })
  return { taskId, undo: () => log.undo() }
}

// ───────────────────────── Résolutions ─────────────────────────

export async function incrementResolution(resolutionId: string, delta: 1 | -1 = 1, comment?: string, log?: UndoLog, at: Date = new Date()): Promise<string> {
  const id = uid()
  await DB.resolutionEntries.add({ id, resolutionId, at: at.toISOString(), delta, comment: comment?.trim() || undefined })
  log?.created(DB.resolutionEntries, id)
  await logEvent('resolution.increment', 'resolution', resolutionId, { delta })
  return id
}

export async function setResolutionStreak(id: string, streak?: StreakRule): Promise<void> {
  await DB.resolutions.update(id, { streak, updatedAt: nowIso() })
  await logEvent('resolution.streak', 'resolution', id, streak)
}

export async function undoEntry(entryId: string): Promise<void> {
  await DB.resolutionEntries.delete(entryId)
}

/** « Le Fil du Cockpit » : +1 au premier lancement de chaque jour (heure locale). */
export async function trackAppUsage(now: Date = new Date()): Promise<boolean> {
  const day = format(now, 'yyyy-MM-dd')
  const last = (await DB.meta.get('lastUsageDay'))?.value
  if (last === day) return false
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
  const note: Note = {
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

export async function buildLinkCorpus(): Promise<LinkDoc[]> {
  const [notes, tasks, lists, items, resolutions, projects] = await Promise.all([
    DB.notes.toArray(), DB.tasks.toArray(), DB.lists.toArray(), DB.listItems.toArray(), DB.resolutions.toArray(), DB.projects.toArray(),
  ])
  return [
    ...notes.filter((n) => !n.deletedAt).map((n) => ({ type: 'note' as const, id: n.id, name: n.title, text: n.body })),
    ...tasks.filter((t) => !t.deletedAt && t.status !== 'done').map((t) => ({ type: 'task' as const, id: t.id, name: t.title, text: t.details ?? '' })),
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
  const src: LinkDoc = { type: 'note', id: note.id, name: note.title, text: note.body }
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

// ───────────────────────── Corbeille ─────────────────────────

export const TRASH_DAYS = 30

/** Supprime définitivement ce qui est à la corbeille depuis plus de 30 jours, puis les pièces jointes orphelines. */
export async function purgeTrash(now: Date = new Date()): Promise<number> {
  const limit = new Date(now.getTime() - TRASH_DAYS * 86_400_000).toISOString()
  let n = 0
  const old = <T extends { deletedAt?: string }>(x: T) => Boolean(x.deletedAt && x.deletedAt < limit)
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
