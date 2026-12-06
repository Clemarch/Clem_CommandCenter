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
  logThreadSession, saveNote, setNoteMeta, snoozeTask, tidyTasks, updateTask,
} from '../actions'
import { parseCommand, parseTask, stripWake, isJarvisText, type Command, type Ctx } from './parse'
import { aiBriefing, askAi, looksMulti, transcribeAudio, AiError, SURE, type AiEndpoint, type AiPlan } from './ai'
import { getSyncConfig } from '../../bridge/mailbox'

export interface JarvisResult {
  ok: boolean
  /** Phrase de retour, ex. « Ajouté à Courses : lait ». */
  message: string
  undo?: Undo
  screen?: Screen
  command?: Command
  /** Proposition de l'IA (pas assez sûre pour agir seule) : un bouton « Appliquer ». */
  apply?: () => Promise<JarvisResult>
  /** Vrai si l'IA a servi. */
  ai?: boolean
  /** Question (Siri, Rappels) : l'interface ouvre la discussion avec Jarvis pour y répondre. */
  question?: string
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
    case 'edit': {
      const t = await db.tasks.get(cmd.taskId)
      if (!t) break
      const p = cmd.patch
      const patch: Record<string, unknown> = {}
      const said: string[] = []
      if (p.followUpMin !== undefined) { patch.followUpMin = p.followUpMin ?? undefined; said.push(p.followUpMin ? `relance +${p.followUpMin} min` : 'relance retirée') }
      if (p.alarm !== undefined) { patch.alarm = p.alarm; said.push(p.alarm ? 'sonnerie' : 'sonnerie retirée') }
      if (p.importance !== undefined) { patch.importance = p.importance; patch.importanceSource = 'user'; said.push(['importance mineure', 'utile', 'importante', 'critique'][p.importance]) }
      if (p.urgency !== undefined) { patch.urgency = p.urgency; patch.urgencySource = 'user'; said.push(['pas pressé', 'bientôt', 'urgent', 'immédiat'][p.urgency]) }
      if (p.title) { patch.title = p.title; said.push(`renommée « ${p.title} »`) }
      const u = await updateTask(cmd.taskId, patch)
      const warn = p.followUpMin && !t.dueAt ? ' (ajoute une heure pour que la relance sonne)' : ''
      return { ok: true, message: `Modifié : ${t.title} · ${said.join(', ')}${warn}`, undo: u, screen: { kind: 'task', id: t.id }, command: cmd }
    }
    case 'tidy': {
      const r = await tidyTasks()
      if (!r.repaired && !r.removed) return { ok: true, message: 'Rien à ranger : pas de doublon ni de titre à corriger', command: cmd }
      const parts = [r.removed ? `${r.removed} doublon${r.removed > 1 ? 's' : ''} retiré${r.removed > 1 ? 's' : ''}` : '', r.repaired ? `${r.repaired} titre${r.repaired > 1 ? 's' : ''} corrigé${r.repaired > 1 ? 's' : ''} (relance ou sonnerie réglée)` : ''].filter(Boolean)
      return { ok: true, message: `Rangé : ${parts.join(', ')}${r.titles.length ? ` · gardé : ${r.titles.slice(0, 2).join(', ')}` : ''}`, undo: r.undo, command: cmd }
    }
  }
  return { ok: false, message: 'Élément introuvable' }
}

async function logJarvis(text: string, source: string, result: JarvisResult) {
  await currentDb().events.add({ id: uid(), at: nowIso(), type: result.ok ? 'jarvis.done' : 'jarvis.missed', entityType: 'jarvis', entityId: result.command?.kind ?? 'none', payload: { text, source, ...(result.ai ? { ai: true } : {}) } })
}

/** Réglage « Jarvis IA » (activé par défaut, effectif seulement si la boîte aux lettres est configurée). */
export async function aiEnabled(): Promise<boolean> {
  return ((await currentDb().meta.get('aiEnabled'))?.value as boolean | undefined) !== false
}

/** Adresse de l'IA, ou null : réglage coupé, pas de boîte aux lettres, hors ligne, ou IA en pause après un refus. */
export async function aiEndpoint(): Promise<AiEndpoint | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
  if (!(await aiEnabled())) return null
  const until = (await currentDb().meta.get('aiPausedUntil'))?.value as string | undefined
  if (until && until > nowIso()) return null
  return getSyncConfig()
}

/** Après un refus du serveur, on laisse l'IA tranquille un moment (clé absente : 6 h, quota : 1 h). */
export async function noteAiError(e: unknown) {
  const status = e instanceof AiError ? e.status : 0
  const db = currentDb()
  await db.meta.put({ key: 'aiLastError', value: e instanceof Error ? e.message : String(e) })
  if (status === 503 || status === 429 || status === 401) {
    const h = status === 503 || status === 401 ? 6 : 1
    await db.meta.put({ key: 'aiPausedUntil', value: new Date(Date.now() + h * 3600_000).toISOString() })
  }
}

/** Exécute toutes les actions d'un plan IA, avec un seul Annuler pour l'ensemble. */
export async function executePlan(plan: Pick<AiPlan, 'commands'>): Promise<JarvisResult> {
  const results: JarvisResult[] = []
  for (const c of plan.commands) results.push(await execute(c))
  const ok = results.filter((r) => r.ok)
  if (!ok.length) return { ok: false, message: 'Rien à faire', ai: true }
  const undo = async () => { for (const r of [...ok].reverse()) await r.undo?.() }
  const message = ok.length === 1 ? ok[0].message : `${ok.length} actions · ${ok.map((r) => r.message).join(' · ')}`
  return { ok: true, message: `Jarvis IA · ${message}`, undo, screen: ok.length === 1 ? ok[0].screen : undefined, command: ok[0].command, ai: true }
}

/** Applique la proposition IA gardée sur une capture de l'Inbox. */
export async function applyInboxPlan(itemId: string): Promise<JarvisResult> {
  const db = currentDb()
  const item = await db.inbox.get(itemId)
  if (!item?.aiPlan) return { ok: false, message: 'Plus de proposition' }
  const r = await executePlan({ commands: item.aiPlan.commands as Command[] })
  if (!r.ok) return r
  await db.inbox.update(itemId, { status: 'triaged', updatedAt: nowIso() })
  const u = r.undo
  r.undo = async () => { await u?.(); await db.inbox.update(itemId, { status: 'new', updatedAt: nowIso() }) }
  await logJarvis(item.text ?? '', 'inbox', r)
  return r
}

/** Demande à l'IA ; null si pas d'IA, échec réseau ou rien d'actionnable. */
async function tryAi(text: string, ctx: Ctx, now?: Date): Promise<AiPlan | null> {
  const ep = await aiEndpoint()
  if (!ep) return null
  try {
    const plan = await askAi(ep, text, ctx, now)
    await bumpAiCount()
    return plan.commands.length ? plan : null
  } catch (e) {
    await noteAiError(e)
    return null
  }
}

export async function bumpAiCount() {
  const db = currentDb()
  const day = nowIso().slice(0, 10)
  const cur = (await db.meta.get('aiUsage'))?.value as { day: string; n: number } | undefined
  await db.meta.put({ key: 'aiUsage', value: { day, n: cur?.day === day ? cur.n + 1 : 1 } })
}

/**
 * Comprend et exécute une phrase.
 * 1. Jarvis local (hors ligne, instantané) ;
 * 2. s'il ne comprend pas, ou si la phrase enchaîne plusieurs demandes : Jarvis IA.
 *    Sûre d'elle, l'IA agit (avec Annuler) ; sinon elle propose et la phrase attend dans l'Inbox.
 * 3. Sinon : tâche simple (barre du Cockpit) ou Inbox.
 */
export async function runJarvis(text: string, opts: { source?: 'app' | 'siri'; keepIfMissed?: boolean; fallback?: 'inbox' | 'task'; now?: Date } = {}): Promise<JarvisResult> {
  const clean = stripWake(text)
  const ctx = await buildCtx()
  const cmd = clean ? parseCommand(clean, ctx, opts.now) : null
  let result: JarvisResult | null = null
  if (clean && (!cmd || looksMulti(clean))) {
    const plan = await tryAi(clean, ctx, opts.now)
    if (plan && plan.confidence >= SURE && (plan.commands.length > 1 || !cmd)) result = await executePlan(plan)
    else if (plan && !cmd) {
      const id = await captureInbox({ kind: 'text', text: clean })
      await currentDb().inbox.update(id, { autoTried: true, aiPlan: { commands: plan.commands, summary: plan.summary, confidence: plan.confidence } })
      result = {
        ok: false, ai: true, message: `Pas sûr : « ${plan.summary} » ? (gardé dans l’Inbox)`, screen: { kind: 'inbox' },
        apply: () => applyInboxPlan(id),
      }
    }
  }
  if (result) { /* déjà traité par l'IA */ }
  else if (cmd) result = await execute(cmd)
  else if (clean && opts.fallback === 'task') {
    // Barre « Nouvelle tâche » du Cockpit : une phrase sans commande reste une tâche simple
    result = await execute(parseTask(clean, ctx, opts.now) ?? { kind: 'task', title: clean[0].toUpperCase() + clean.slice(1), tags: [] })
  } else if (opts.keepIfMissed !== false && clean) {
    const id = await captureInbox({ kind: 'text', text: clean })
    result = { ok: false, message: 'Pas compris : je l’ai mis dans l’Inbox', undo: async () => { await currentDb().inbox.delete(id) }, screen: { kind: 'inbox' } }
  } else result = { ok: false, message: 'Pas compris' }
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
let queue: Promise<unknown> = Promise.resolve()
/** Un seul passage à la fois (ouverture, synchro et capture peuvent se croiser). */
export function runPendingJarvisInbox(onlyId?: string): Promise<JarvisResult[]> {
  const run = queue.then(() => runPendingOnce(onlyId))
  queue = run.catch(() => {})
  return run
}

async function runPendingOnce(onlyId?: string): Promise<JarvisResult[]> {
  const db = currentDb()
  const auto = await autoFileEnabled()
  // Mémos vocaux : transcrits d'abord (si l'IA est là), puis traités comme du texte
  await transcribePendingAudio(onlyId)
  const pending = await db.inbox.filter((i) => i.status === 'new' && !i.autoTried && Boolean(i.text) && (!onlyId || i.id === onlyId)).toArray()
  const out: JarvisResult[] = []
  for (const item of pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const jarvis = isJarvisText(item.text)
    const clean = stripWake(item.text!)
    const fileable = item.kind === 'text' || item.kind === 'audio'
    if (!jarvis && (!auto || !fileable || item.url)) { await db.inbox.update(item.id, { autoTried: true }); continue }
    // « Jarvis, j'ai quoi demain ? » dicté à Siri : la réponse s'affiche à l'ouverture de l'app
    if (jarvis && clean) {
      const { isQuestionFor } = await import('./answer')
      if (await isQuestionFor(clean)) {
        await db.inbox.update(item.id, { status: 'triaged', autoTried: true, text: clean, updatedAt: nowIso() })
        const q: JarvisResult = { ok: true, message: `Question : ${clean}`, question: clean }
        await logJarvis(clean, 'siri', q)
        out.push(q)
        continue
      }
    }
    const ctx = await buildCtx()
    const cmd = clean ? parseCommand(clean, ctx, new Date()) : null
    let r: JarvisResult | null = null
    if (clean && (!cmd || looksMulti(clean))) {
      const ep = await aiEndpoint()
      if (ep) {
        let plan: AiPlan | null = null
        try { plan = await askAi(ep, clean, ctx); await bumpAiCount() } catch (e) {
          await noteAiError(e)
          // Réseau coupé : on réessaiera au prochain passage, sans rien annoncer
          if (!cmd && !(e instanceof AiError && e.status)) continue
        }
        if (plan?.commands.length && plan.confidence >= SURE && (plan.commands.length > 1 || !cmd)) r = await executePlan(plan)
        else if (plan?.commands.length && !cmd) {
          await db.inbox.update(item.id, { autoTried: true, text: clean, aiPlan: { commands: plan.commands, summary: plan.summary, confidence: plan.confidence }, updatedAt: nowIso() })
          const p: JarvisResult = { ok: false, ai: true, message: `À valider dans l’Inbox : ${plan.summary}`, screen: { kind: 'inbox' }, apply: () => applyInboxPlan(item.id) }
          await logJarvis(clean, 'inbox', p)
          out.push(p)
          continue
        }
      }
    }
    if (!r && cmd) r = await execute(cmd)
    if (!r) {
      await db.inbox.update(item.id, { autoTried: true, text: jarvis ? clean || item.text : item.text, updatedAt: nowIso() })
      if (jarvis) {
        const m: JarvisResult = { ok: false, message: `Pas compris : « ${clean} » reste dans l’Inbox`, screen: { kind: 'inbox' } }
        await logJarvis(clean, 'siri', m)
        out.push(m)
      }
      continue
    }
    await db.inbox.update(item.id, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
    const undoCmd = r.undo
    r.undo = async () => { await undoCmd?.(); await db.inbox.update(item.id, { status: 'new', text: clean, updatedAt: nowIso() }) }
    if (!jarvis) r.message = r.ai ? r.message.replace('Jarvis IA · ', 'Rangé par l’IA · ') : `Rangé · ${r.message}`
    await logJarvis(clean, item.source === 'app' ? 'capture' : 'siri', r)
    out.push(r)
  }
  return out
}

/** Transcrit les mémos vocaux de l'Inbox qui n'ont pas encore de texte. */
export async function transcribePendingAudio(onlyId?: string): Promise<number> {
  const db = currentDb()
  const items = await db.inbox.filter((i) => i.status === 'new' && i.kind === 'audio' && !i.text && !!i.attachmentId && !i.transcribeTried && (!onlyId || i.id === onlyId)).toArray()
  if (!items.length) return 0
  const ep = await aiEndpoint()
  if (!ep) return 0
  let n = 0
  for (const item of items) {
    const att = await db.attachments.get(item.attachmentId!)
    if (!att) { await db.inbox.update(item.id, { transcribeTried: true }); continue }
    try {
      const text = await transcribeAudio(ep, att.blob)
      await db.inbox.update(item.id, { text: text || undefined, transcribeTried: true, updatedAt: nowIso() })
      if (text) n++
    } catch (e) {
      await noteAiError(e)
      if (e instanceof AiError && e.status && e.status !== 429 && e.status !== 503) await db.inbox.update(item.id, { transcribeTried: true })
      break
    }
  }
  return n
}

/**
 * Briefing IA du tableau de bord, mis en cache par moment de la journée (matin, journée, soir) :
 * au plus 3 appels par jour. Renvoie null sans IA ; le briefing local s'affiche alors.
 */
export async function cachedAiBriefing(facts: string, part: 'morning' | 'day' | 'evening', day: string): Promise<string | null> {
  const db = currentDb()
  const key = `${day}:${part}`
  const cached = (await db.meta.get('aiBriefing'))?.value as { key: string; text: string } | undefined
  if (cached?.key === key) return cached.text
  const ep = await aiEndpoint()
  if (!ep) return null
  try {
    const text = await aiBriefing(ep, facts, part)
    await bumpAiCount()
    if (!text) return null
    await db.meta.put({ key: 'aiBriefing', value: { key, text } })
    return text
  } catch (e) {
    await noteAiError(e)
    return null
  }
}
