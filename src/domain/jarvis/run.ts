/**
 * Exécution des commandes Jarvis : uniquement via la couche d'actions, toujours annulable.
 * Ce qui n'est pas compris part dans l'Inbox : rien n'est perdu.
 */
import type { Screen } from '../../app/nav'
import { nowIso, uid } from '../../lib/ids'
import { relDay } from '../../lib/format'
import { SNOOZE_LABEL, type SnoozeKind } from '../rules/snooze'
import { UndoLog, type Undo } from '../actions/undo'
import {
  addListItem, captureInbox, completeTask, createProject, createTask, currentDb, incrementResolution,
  logThreadSession, saveNote, setNoteMeta, snoozeTask, updateTask,
} from '../actions'
import { parseCommand, stripWake, isJarvisText, type Command, type Ctx } from './parse'

export interface JarvisResult {
  ok: boolean
  /** Phrase de retour, ex. « Ajouté à Courses : lait ». */
  message: string
  undo?: Undo
  screen?: Screen
  command?: Command
}

export async function buildCtx(): Promise<Ctx> {
  const db = currentDb()
  const [lists, listItems, resolutions, projects, tasks] = await Promise.all([
    db.lists.filter((l) => !l.deletedAt).toArray(),
    db.listItems.filter((i) => !i.deletedAt && !i.done).toArray(),
    db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(),
    db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray(),
  ])
  return {
    lists: lists.map((l) => ({ id: l.id, name: l.name, slug: l.slug })),
    listItems: listItems.map((i) => ({ id: i.id, listId: i.listId, text: i.text })),
    resolutions: resolutions.map((r) => ({ id: r.id, name: r.name, slug: r.slug, description: r.description, autoTrack: r.autoTrack })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind })),
  }
}

const when = (iso?: string) => (iso ? ` · ${relDay(iso)}` : '')

export async function execute(cmd: Command): Promise<JarvisResult> {
  const db = currentDb()
  const log = new UndoLog()
  const undo = () => log.undo()
  switch (cmd.kind) {
    case 'listAdd': {
      const list = await db.lists.get(cmd.listId)
      for (const it of cmd.items) await addListItem(cmd.listId, it, {}, log)
      return { ok: true, message: `Ajouté à ${list?.name ?? 'la liste'} : ${cmd.items.join(', ').toLowerCase()}`, undo, screen: { kind: 'list', id: cmd.listId }, command: cmd }
    }
    case 'listCheck': {
      const it = await db.listItems.get(cmd.itemId)
      if (!it) break
      await log.track(db.listItems, it.id)
      await db.listItems.update(it.id, { done: true, doneAt: nowIso(), updatedAt: nowIso() })
      return { ok: true, message: `Coché : ${it.text}`, undo, screen: { kind: 'list', id: it.listId }, command: cmd }
    }
    case 'task': {
      const id = await createTask({
        title: cmd.title, kind: cmd.thread ? 'thread' : 'task', dueAt: cmd.dueAt, hardDeadline: cmd.hardDeadline,
        importance: cmd.importance, urgency: cmd.urgency, projectId: cmd.projectId, tags: cmd.tags,
        followUpMin: cmd.followUpMin, alarm: cmd.alarm,
      }, log)
      const what = cmd.thread ? 'Fil continu créé' : 'Tâche créée'
      const date = cmd.hardDeadline ? ` · avant ${relDay(cmd.hardDeadline)}` : when(cmd.dueAt)
      const extra = [cmd.followUpMin ? `relance +${cmd.followUpMin} min` : '', cmd.alarm ? 'alarme' : ''].filter(Boolean).join(', ')
      return { ok: true, message: `${what} : ${cmd.title}${date}${extra ? ` · ${extra}` : ''}`, undo, screen: { kind: 'task', id }, command: cmd }
    }
    case 'complete': {
      const t = await db.tasks.get(cmd.taskId)
      const r = await completeTask(cmd.taskId)
      return { ok: true, message: `Fait : ${t?.title ?? ''}${r.nextId ? ' · prochaine occurrence prévue' : ''}`, undo: r.undo, command: cmd }
    }
    case 'snooze': {
      const t = await db.tasks.get(cmd.taskId)
      if (['+1h', 'tomorrow', 'later'].includes(cmd.to)) {
        const r = await snoozeTask(cmd.taskId, cmd.to as SnoozeKind)
        return { ok: true, message: `Reporté ${SNOOZE_LABEL[cmd.to as SnoozeKind].toLowerCase()} : ${t?.title ?? ''}${r.drifted ? ' · passée « à la dérive »' : ''}`, undo: r.undo, command: cmd }
      }
      const u = await updateTask(cmd.taskId, { dueAt: cmd.to, snoozeCount: (t?.snoozeCount ?? 0) + 1, lastSnoozedAt: nowIso() })
      return { ok: true, message: `Reporté à ${relDay(cmd.to)} : ${t?.title ?? ''}`, undo: u, command: cmd }
    }
    case 'increment': {
      const r = await db.resolutions.get(cmd.resolutionId)
      for (let i = 0; i < cmd.n; i++) await incrementResolution(cmd.resolutionId, 1, cmd.comment, log)
      return { ok: true, message: `${r?.name ?? 'Suivi'} +${cmd.n}${cmd.comment ? ` · ${cmd.comment}` : ''}`, undo, command: cmd }
    }
    case 'session': {
      const t = await db.tasks.get(cmd.taskId)
      const u = await logThreadSession(cmd.taskId, cmd.note)
      return { ok: true, message: `Séance notée : ${t?.title ?? ''}`, undo: u, screen: { kind: 'task', id: cmd.taskId }, command: cmd }
    }
    case 'note': {
      const n = await saveNote({ id: uid(), title: cmd.title, body: cmd.body, projectId: cmd.projectId }, log)
      if (cmd.tags.length) await setNoteMeta(n.id, { tags: [...n.tags, ...cmd.tags] })
      return { ok: true, message: `Note créée : ${cmd.title}`, undo, screen: { kind: 'note', id: n.id }, command: cmd }
    }
    case 'project': {
      const id = await createProject({ name: cmd.name, startDate: cmd.startDate })
      log.created(db.projects, id)
      return { ok: true, message: `Projet créé : ${cmd.name}`, undo, screen: { kind: 'project', id }, command: cmd }
    }
  }
  return { ok: false, message: 'Élément introuvable' }
}

async function logJarvis(text: string, source: string, result: JarvisResult) {
  await currentDb().events.add({ id: uid(), at: nowIso(), type: result.ok ? 'jarvis.done' : 'jarvis.missed', entityType: 'jarvis', entityId: result.command?.kind ?? 'none', payload: { text, source } })
}

/** Comprend et exécute une phrase. Incomprise : elle part dans l'Inbox (sauf `keepIfMissed: false`). */
export async function runJarvis(text: string, opts: { source?: 'app' | 'siri'; keepIfMissed?: boolean; fallback?: 'inbox' | 'task'; now?: Date } = {}): Promise<JarvisResult> {
  const clean = stripWake(text)
  const cmd = clean ? parseCommand(clean, await buildCtx(), opts.now) : null
  let result: JarvisResult
  if (!cmd && clean && opts.fallback === 'task') {
    // Barre « Nouvelle tâche » du Cockpit : une phrase sans commande reste une tâche simple
    result = await execute({ kind: 'task', title: clean[0].toUpperCase() + clean.slice(1), tags: [] })
  } else if (!cmd) {
    if (opts.keepIfMissed !== false && clean) {
      const id = await captureInbox({ kind: 'text', text: clean })
      result = { ok: false, message: 'Pas compris : je l’ai mis dans l’Inbox', undo: async () => { await currentDb().inbox.delete(id) }, screen: { kind: 'inbox' } }
    } else result = { ok: false, message: 'Pas compris' }
  } else {
    result = await execute(cmd)
  }
  await logJarvis(clean, opts.source ?? 'app', result)
  return result
}

/** Exécute les commandes Siri en attente et les annonce à l'interface (toast). */
let announced: JarvisResult[] = []
export async function runPendingAndAnnounce(): Promise<void> {
  const results = await runPendingJarvisInbox()
  if (!results.length) return
  announced.push(...results)
  window.dispatchEvent(new Event('jarvis:results'))
}
/** L'interface récupère les résultats à annoncer (même ceux arrivés avant son montage). */
export function takeAnnounced(): JarvisResult[] {
  const r = announced
  announced = []
  return r
}

/** Réglage « Ranger automatiquement les captures claires » (activé par défaut). */
export async function autoFileEnabled(): Promise<boolean> {
  return ((await currentDb().meta.get('autoFile'))?.value as boolean | undefined) !== false
}

/**
 * Rangement automatique de l'Inbox (une fois par capture) :
 * - « Jarvis … » (Siri, Rappels, capture) : toujours exécuté ;
 * - une capture claire (« mettre mes lentilles demain 8h30 », « courses : lait », « +1 sport ») :
 *   exécutée si le réglage est activé, avec Annuler qui la remet dans l'Inbox ;
 * - le reste attend dans l'Inbox, avec une suggestion.
 */
export async function runPendingJarvisInbox(onlyId?: string): Promise<JarvisResult[]> {
  const db = currentDb()
  const auto = await autoFileEnabled()
  const pending = await db.inbox.filter((i) => i.status === 'new' && !i.autoTried && Boolean(i.text) && (!onlyId || i.id === onlyId)).toArray()
  const out: JarvisResult[] = []
  for (const item of pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const jarvis = isJarvisText(item.text)
    const clean = stripWake(item.text!)
    if (!jarvis && (!auto || item.kind !== 'text' || item.url)) { await db.inbox.update(item.id, { autoTried: true }); continue }
    const cmd = clean ? parseCommand(clean, await buildCtx(), new Date()) : null
    if (!cmd) {
      await db.inbox.update(item.id, { autoTried: true, text: jarvis ? clean || item.text : item.text, updatedAt: nowIso() })
      if (jarvis) {
        const r: JarvisResult = { ok: false, message: `Pas compris : « ${clean} » reste dans l’Inbox`, screen: { kind: 'inbox' } }
        await logJarvis(clean, 'siri', r)
        out.push(r)
      }
      continue
    }
    const r = await execute(cmd)
    await db.inbox.update(item.id, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
    const undoCmd = r.undo
    r.undo = async () => { await undoCmd?.(); await db.inbox.update(item.id, { status: 'new', text: clean, updatedAt: nowIso() }) }
    r.message = `${jarvis ? '' : 'Rangé · '}${r.message}`
    await logJarvis(clean, item.source === 'app' ? 'capture' : 'siri', r)
    out.push(r)
  }
  return out
}
