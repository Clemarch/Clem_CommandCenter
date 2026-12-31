/**
 * Exécution des commandes Jarvis : uniquement via la couche d'actions, toujours annulable.
 * Ce qui n'est pas compris part dans l'Inbox : rien n'est perdu.
 */
import { listKey, sameList, sameName } from './sameList'
import { pendingNew, readyToApply } from './linked'
import { destOf, getChoiceRules } from './choices'
import { limitWarning } from '../rules/limit'
import { describeChanges } from './proposal'
import { asksToCheck, plainCommand } from './gate'
import { abroad, countriesIn, projectCountries, projectOfCountry } from '../countries'
import type { Screen } from '../../app/nav'
import type { InboxItem } from '../../db/types'
import { nowIso, uid } from '../../lib/ids'
import { tokenize } from '../../lib/text'
import { relDay } from '../../lib/format'
import { SNOOZE_LABEL, type SnoozeKind } from '../rules/snooze'
import { fmtDuration } from '../rules/plan'
import { working } from '../../lib/busy'
import { parseBlockRequest, type BlockRequest } from './block'
import { essentialTitle } from '../rules/title'
import { findSituation } from '../rules/duplicates'
import { UndoLog, type Snapshot, type Undo } from '../actions/undo'
import { addJournal, captureAfter, getJournal, journalForAi, lastProposal, patchJournal, type Attached, type JournalEntry } from './journal'
import { gatherContext } from './context'
import { keepLink } from './keepLink'
import { findLink, pageAsContent, pageLabel, readLink, wellRead } from './link'
import {
  addListItem, captureInbox, createList, completeTask, createProject, createTask, currentDb, getMeta, incrementResolution,
  addProjectStage, canonicalizeTags, createResolution, deleteProject, deleteProjectStage, updateProject, updateProjectStage, deleteTask, logEvent, logThreadSession, saveNote, setItemDone, setMeta, setNoteMeta, snoozeTask, tidyTasks, updateTask,
} from '../actions'
import { entriesHere } from '../entries'
import { cleanTaskTitle, parseCommand, parseTask, stripTaskOrder, stripWake, stripCorrection, type Command, type Ctx, type LangRule, type LastAction, type Lesson } from './parse'
import { guessTarget, parseFocused, refersBack, soundsLikeCommand, type Target } from './focused'
import { askAi, looksMulti, newPlans, localIso, summarize, AiError, SURE, type AiEndpoint, type AiEngine, type AiPlan } from './ai'
import { getSyncConfig } from '../../bridge/mailbox'
import { dailyDataCheck, fixData, DATA_CHECK_ASK } from './checkup'
import { fillContent } from './capture'
import { isMore } from './moreActions'
import { deWho } from '../waiting'
import { normalizePhrase } from '../../lib/text'
import { guessProject } from '../projectGuess'
import { asksAdvice } from './adviceAsk'
import { asProject } from './undertaking'
import type { Mention } from './answer'
import { isDebrief, localDebriefNote } from '../debrief'

export interface JarvisResult {
  ok: boolean
  /** Phrase de retour, ex. « Ajouté à Courses : lait ». */
  message: string
  undo?: Undo
  screen?: Screen
  command?: Command
  /** Proposition de l'IA (pas assez sûre pour agir seule) : un bouton « Appliquer ». */
  apply?: () => Promise<JarvisResult>
  /** V0.63 : l'élément de l'Inbox qui garde cette proposition : le bandeau court et sa fiche le relisent. */
  proposal?: string
  /** Vrai si l'IA a servi. */
  ai?: boolean
  /** Question (Siri, Rappels) : l'interface ouvre la discussion avec Jarvis pour y répondre. */
  question?: string
  /** Échange gardé dans l'historique de Jarvis. */
  journalId?: string
  /** Déjà écrit dans la conversation (digest, briefing, imprévu) : le toast propose de l'ouvrir avec ce libellé. */
  chat?: string
  /** Proposition en attente (V0.23) : « ok », « oui », « la 2 » ou un bouton de la conversation l'applique. */
  pending?: PendingPlan[]
  /** Rien n'a été fait : la phrase reste dans la barre pour être reformulée. */
  keepText?: boolean
  /** Jarvis pose une question pour comprendre (V0.21) : la réponse choisie repart avec la phrase. */
  clarify?: { question: string; options: string[]; review?: string[] }
  /** Jarvis hésite : deux lectures possibles, à choisir d'un tap (V0.19). */
  choices?: Array<{ label: string; apply: () => Promise<JarvisResult> }>
  /** Hors ligne : la demande attend le réseau (V0.19). */
  queued?: boolean
  /** Ce que la commande a créé ou modifié : cible d'une correction « non, je voulais… ». */
  touched?: Omit<LastAction, 'at' | 'text'>
  /** Types d'actions faites (V0.23), gardés pour le banc d'essai. */
  kinds?: string[]
  /** V0.23 : texte de chaque action d'un lot, pour n'en annuler qu'une. */
  parts?: string[]
  /** V0.25 : incohérence relevée par Jarvis (la demande n'a pas été appliquée telle quelle). */
  warning?: string
  /** V1.02 : un conseil, étape par étape. */
  advice?: import('./advice').Advice
  /** V0.25 : pièce jointe lue avec la demande (PDF, page web, Instagram). */
  attached?: Attached
}

/** Une correction vaut pendant 30 minutes après l'action. */
export const LAST_TTL_MIN = 30
/** Notes mises en forme d'un coup (un appel IA par note, voire plus pour les longues). */
export const FORMAT_MAX = 15
let lastUndo: { id: string; undo: Undo } | null = null

export async function getRules(): Promise<LangRule[]> {
  return (await getMeta<LangRule[]>('jarvisRules')) ?? []
}

/** Ajoute ou remplace une règle de langage (même mot = même règle). */
export async function saveRule(rule: LangRule): Promise<void> {
  const rules = (await getRules()).filter((r) => !(r.word === rule.word && Boolean(r.listId) === Boolean(rule.listId) && Boolean(r.projectId) === Boolean(rule.projectId) && Boolean(r.resolutionId) === Boolean(rule.resolutionId)))
  await setMeta('jarvisRules', [rule, ...rules].slice(0, 100))
}

export async function deleteRule(word: string, at: string): Promise<void> {
  await setMeta('jarvisRules', (await getRules()).filter((r) => !(r.word === word && r.at === at)))
}

async function lastAction(now: Date = new Date()): Promise<LastAction | undefined> {
  const l = await getMeta<LastAction>('jarvisLast')
  if (!l || now.getTime() - new Date(l.at).getTime() > LAST_TTL_MIN * 60_000) return undefined
  return l
}

export async function rememberLast(text: string, r: JarvisResult, now: Date = new Date()) {
  if (!r.ok || !r.touched) return
  const prev = await lastAction(now)
  const created = r.touched.created || (prev?.id === r.touched.id && prev.created)
  await setMeta('jarvisLast', { ...r.touched, created, at: now.toISOString(), text: prev?.id === r.touched.id ? prev.text : text } satisfies LastAction)
  if (r.undo) lastUndo = { id: r.touched.id, undo: r.undo }
}

export async function buildCtx(now: Date = new Date(), said?: string): Promise<Ctx> {
  const db = currentDb()
  const [lists, listItems, resolutions, projects, tasks, notes, last, rules, focusProfiles, calendars, lessons] = await Promise.all([
    db.lists.filter((l) => !l.deletedAt).toArray(),
    db.listItems.filter((i) => !i.deletedAt && !i.done).toArray(),
    db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(),
    db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(),
    lastAction(now),
    getRules(),
    import('../focus').then((f) => f.getProfiles()).catch(() => []),
    import('../calendar').then(async (c) => {
      const [cals, set] = await Promise.all([c.getCalendars(), c.getCalSettings()])
      return cals.map((x) => ({ title: x.title, ...(x.id === set.sharedId ? { shared: true, ...(set.people?.[0] ? { with: set.people[0] } : {}) } : {}), ...(x.id === (set.defaultId ?? cals.find((y) => y.isDefault)?.id) ? { isDefault: true } : {}) }))
    }).catch(() => []),
    getLessons(),
  ])
  const events = await import('../calendar').then((c) => c.knownEvents()).catch(() => [])
  // V0.91 : ce qui vient d'être fait, ce qui attend dans l'Inbox, et l'instant présent
  const since = new Date(now); since.setDate(since.getDate() - 1); since.setHours(0, 0, 0, 0)
  const [done, waiting, focusing, mail] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt && t.status === 'done' && (t.completedAt ?? '') >= since.toISOString()).toArray(),
    db.inbox.filter((i) => !i.deletedAt && i.status === 'new').toArray(),
    import('../focus').then((f) => f.currentFocus()).catch(() => null),
    import('../mail').then((m) => m.cachedMail('todo')).catch(() => undefined),
  ])
  const soonNew = pendingNew(waiting)
  const running = focusing && Date.parse(focusing.end) > now.getTime() ? `focus « ${focusing.title} » en cours jusqu'à ${localIso(new Date(focusing.end)).slice(11, 16)}` : ''
  const mails = mail?.messages?.filter((x) => x.state === 'new' && x.kind !== 'aside').length ?? 0
  const nowLine = [running, mails ? `${mails} e-mail${mails > 1 ? 's' : ''} à traiter (look "mail")` : ''].filter(Boolean).join(' ; ')
  const memory = await import('./memory').then((m) => m.getMemory()).catch(() => [])
  const choiceRules = await getChoiceRules()
  const wordRules = await import('./wordRules').then((w) => w.getWordRules()).catch(() => undefined)
  const life = await import('../life/store').then((l) => l.lifeSummary()).catch(() => '')
  const horizon = now.getTime() + 14 * 864e5
  const saidDay = said ? (await import('./dates')).findDate(said, now)?.date : undefined
  const saidWords = new Set(tokenize(said ?? ''))
  const named = projects.filter((p) => tokenize(p.name).some((w) => saidWords.has(w))).map((p) => p.id)
  const soon = events.filter((e) => new Date(e.end).getTime() >= now.getTime() - 3600_000 && new Date(e.start).getTime() <= horizon)
    .sort((a, b) => a.start.localeCompare(b.start)).slice(0, 30)
  // V0.91 : le jour nommé est toujours là, même dans deux mois ou au bout d'une période chargée
  if (saidDay) for (const e of events) if (!soon.includes(e) && new Date(e.start).toDateString() === saidDay.toDateString()) soon.push(e)
  // V0.52 : le programme du voyage (jours proches, et le jour nommé) et les documents : Jarvis peut les corriger
  const { programForAi } = await import('../programEdit')
  const { sameMoment } = await import('../program')
  const program = await programForAi(now, 3, saidDay).catch(() => [])
  for (const p of program) if (!events.some((e) => sameMoment(e, p))) soon.push({ ...p, calendar: 'programme du voyage' })
  const docs = await import('../docs').then((d) => d.docsForAi(now)).catch(() => [])
  return {
    ...(docs.length ? { docs } : {}),
    ...(soon.length ? { events: soon.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, ...(e.allDay ? { allDay: true } : {}), ...(e.calendar ? { calendar: e.calendar } : {}) })) } : {}),
    lists: lists.map((l) => ({ id: l.id, name: l.name, slug: l.slug, ...(l.projectId ? { projectId: l.projectId } : {}) })),
    listItems: listItems.map((i) => ({ id: i.id, listId: i.listId, text: i.text })),
    resolutions: resolutions.map((r) => ({ id: r.id, name: r.name, slug: r.slug, description: r.description, autoTrack: r.autoTrack })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, projectId: t.projectId, dueAt: t.dueAt, importance: t.importance, urgency: t.urgency, ...(t.timed ? { timed: true } : {}), ...(t.waitingOn ? { waitingFor: t.waitingOn.who } : {}) })),
    ...(done.length ? { doneLately: done.sort((a, b) => b.completedAt!.localeCompare(a.completedAt!)).slice(0, 15).map((t) => ({ id: t.id, title: t.title })) } : {}),
    ...(waiting.length ? { inbox: waiting.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((i) => ({ id: i.id, label: (i.text ?? i.url ?? { photo: 'photo', audio: 'mémo vocal', text: 'texte', link: 'lien' }[i.kind]).replace(/\s+/g, ' ').slice(0, 80), ...(i.aiPlan ? { plan: i.aiPlan.summary.slice(0, 100) } : {}) })) } : {}),
    ...(soonNew.length ? { pendingNew: soonNew } : {}),
    ...(nowLine ? { nowLine: `En ce moment : ${nowLine}` } : {}),
    // Les plus récentes d'abord : c'est d'elles qu'on parle
    notes: [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((n) => ({ id: n.id, title: n.title, ...(n.projectId ? { projectId: n.projectId } : {}) })),
    ...(named.length ? { named } : {}),
    last,
    rules,
    focusProfiles: focusProfiles.map((p) => ({ name: p.name, minutes: p.minutes })),
    ...(calendars.length ? { calendars } : {}),
    ...(lessons.length ? { lessons } : {}),
    ...(choiceRules.length ? { choiceRules: choiceRules.map((r) => r.text) } : {}),
    ...(memory.length ? { memory: memory.map((f) => f.text) } : {}),
    ...(wordRules ? { wordRules } : {}),
    ...(life ? { life } : {}),
  }
}

const when = (iso?: string) => (iso ? ` · ${relDay(iso)}` : '')

/** V0.35 : les éléments d'une liste à puces (« • A • B », « - A\n- B ») ; un seul élément : rien. */
export function bulletItems(text: string): string[] {
  const parts = text.split(/\s*(?:[•◦▪●]|(?:^|\n)\s*[-*]\s)\s*/).map((x) => x.replace(/[.;,\s]+$/, '').trim()).filter((x) => x.length >= 3)
  const marks = (text.match(/[•◦▪●]/g)?.length ?? 0) + (text.match(/(?:^|\n)\s*[-*]\s/g)?.length ?? 0)
  return parts.length >= 2 && marks >= 2 ? parts : []
}

/** V0.35 : le projet d'une tâche sans projet, d'après ce que chaque projet contient déjà. */
async function guessProjectFor(text: string) {
  const db = currentDb()
  const [projects, tasks, notes, lists, listItems] = await Promise.all([
    db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(), db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(),
    db.notes.filter((n) => !n.deletedAt && !!n.projectId).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray(),
  ])
  return guessProject(text, { projects, tasks, notes, lists, listItems })?.project
}

/** V0.75 (banc d'essai) : tant qu'on écoute, une action décidée est relevée au lieu d'être faite. */
let watcher: ((cmd: Command) => void) | null = null
export function watchCommands(fn: (cmd: Command) => void): () => void { watcher = fn; return () => { watcher = null } }

/**
 * Exécute une commande. `saidAt` (V1.04) : quand la phrase a été dite, si ce n'est pas maintenant (Siri ou Rappels, l'app fermée ;
 * demande gardée hors ligne). Un « +1 sport » dit le soir et rangé le lendemain compte pour le soir.
 */
export async function execute(cmd: Command, saidAt?: Date): Promise<JarvisResult> {
  if (watcher) {
    watcher(cmd)
    return { ok: true, message: 'Essai', command: cmd, ...(cmd.kind === 'project' || cmd.kind === 'list' ? { touched: { type: cmd.kind, id: 'new', created: true, title: cmd.name } } : {}) }
  }
  const db = currentDb()
  const log = new UndoLog()
  const undo = () => log.undo()
  if (isMore(cmd)) return (await import('./more')).runMore(cmd)
  switch (cmd.kind) {
    case 'list': {
      // V0.98 : elle existe déjà : on range dedans, sans doublon
      const twin = (cmd.is ? await db.lists.get(cmd.is).then((l) => (l?.deletedAt ? undefined : l)) : undefined) ?? sameList(await db.lists.filter((l) => !l.deletedAt).toArray(), cmd.name, cmd.projectId)
      if (twin) return { ok: true, message: `Liste déjà là : ${twin.name}`, undo, screen: { kind: 'list', id: twin.id }, command: cmd, touched: { type: 'list', id: twin.id, created: false, title: twin.name } }
      const id = await createList(cmd.name, cmd.projectId)
      log.created(db.lists, id)
      return { ok: true, message: `Liste créée : ${cmd.name}`, undo, screen: { kind: 'list', id }, command: cmd, touched: { type: 'list', id, created: true, title: cmd.name } }
    }
    case 'listAdd': {
      const list = await db.lists.get(cmd.listId)
      if (!list) break
      const ids: string[] = []
      const [added, known]: string[][] = [[], []]
      const open = await db.listItems.filter((x) => x.listId === cmd.listId && !x.deletedAt && !x.done).toArray()
      for (const [i, it] of cmd.items.entries()) {
        // V1.01 : déjà dans la liste, pas encore coché : complété avec ce qui manque, sans doublon
        const twin = open.find((x) => listKey(x.text) === listKey(it))
        if (!twin) { ids.push(await addListItem(cmd.listId, it, cmd.rich?.[i] ?? {}, log)); added.push(it); continue }
        const extra = cmd.rich?.[i] ?? {}
        const other = extra.url && twin.url && extra.url !== twin.url && !twin.notes?.includes(extra.url) ? `Autre lien : ${extra.url}` : ''
        const notes = [twin.notes, extra.notes && !twin.notes?.includes(extra.notes) ? extra.notes : '', other].filter(Boolean).join('\n\n')
        const patch = { ...Object.fromEntries(Object.entries(extra).filter(([k, v]) => v !== undefined && twin[k as keyof typeof twin] === undefined)), ...(notes && notes !== twin.notes ? { notes } : {}) }
        if (Object.keys(patch).length) { await log.track(db.listItems, twin.id); await db.listItems.update(twin.id, { ...patch, updatedAt: nowIso() }) }
        ids.push(twin.id); known.push(it)
      }
      const said = [added.length ? `Ajouté à ${list.name} : ${added.join(', ').toLowerCase()}` : '', known.length ? `Déjà dans ${list.name} : ${known.join(', ').toLowerCase()}` : ''].filter(Boolean).join(' · ')
      return { ok: true, message: said, undo, screen: { kind: 'list', id: cmd.listId }, command: cmd, touched: { type: 'listItem', id: ids[ids.length - 1], created: known.at(-1) !== cmd.items.at(-1), title: cmd.items[cmd.items.length - 1] } }
    }
    case 'listCheck': {
      const it = await db.listItems.get(cmd.itemId)
      if (!it) break
      await setItemDone(it.id, true, { log, at: saidAt })
      return { ok: true, message: `Coché : ${it.text}`, undo, screen: { kind: 'list', id: it.listId }, command: cmd }
    }
    case 'task': {
      // V0.35 : « Avant jeudi 18h • A • B » : une liste à puces, c'est une tâche par puce (même échéance)
      const items = bulletItems(cmd.title)
      if (items.length >= 2 && !cmd.thread) {
        const done: JarvisResult[] = []
        for (const it of items) {
          const [head, ...rest] = it.split(/\s:\s/)
          const title = (rest.length && head.length >= 4 && head.length <= 70 ? head : it).trim()
          const details = rest.length && head.length >= 4 && head.length <= 70 ? rest.join(' : ').trim() : undefined
          done.push(await execute({ ...cmd, title: title[0].toUpperCase() + title.slice(1), details: [details, cmd.details].filter(Boolean).join('\n\n') || undefined }))
        }
        const ok = done.filter((x) => x.ok)
        return {
          ok: ok.length > 0, message: `${ok.length} tâches créées : ${ok.map((x) => x.message.replace(/^Tâche créée : /, '')).join(' ; ')}`,
          undo: async () => { for (const x of [...ok].reverse()) await x.undo?.() }, screen: ok[0]?.screen, command: cmd, touched: ok[0]?.touched,
        }
      }
      // Filet : une consigne (« crée une tâche pour… ») ne reste jamais dans le titre, d'où qu'il vienne
      // V0.39 : y compris la consigne d'un e-mail (« Jarvis crée une tâche à partir de cet e-mail… ») : l'objet du mail la remplace
      const bare = cleanTaskTitle(cmd.title, cmd.details ?? '')
      if (bare && bare !== cmd.title) cmd.title = bare
      // La même tâche existe déjà (même titre, ou V0.31 : même situation : n° de colis, de dossier, titre voisin récent) :
      // on la met à jour (date, nouvelles précisions) au lieu de faire un doublon
      if (!cmd.thread) {
        const key = norm(cmd.title)
        const open = await db.tasks.filter((t) => !t.deletedAt && t.status !== 'done').toArray()
        const same = open.find((t) => t.kind === 'task' && !t.recurrence && norm(t.title) === key)
        const twin = same && (cmd.dueAt || cmd.hardDeadline) ? same : findSituation(open, cmd.title, cmd.details ?? '')
        if (twin) {
          const news = cmd.details?.trim() && !(twin.details ?? '').includes(cmd.details.trim()) ? cmd.details.trim() : ''
          const stamp = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
          const u = await updateTask(twin.id, {
            ...(cmd.dueAt ? { dueAt: cmd.dueAt } : {}), ...(cmd.hardDeadline ? { hardDeadline: cmd.hardDeadline } : {}), ...(twin.status === 'drift' ? { status: 'active' as const } : {}),
            ...(news ? { details: [twin.details?.trim(), `${same ? '' : `${cmd.title} — `}${stamp} : ${news}`].filter(Boolean).join('\n\n') } : {}),
          })
          const date = cmd.hardDeadline ? ` · avant ${relDay(cmd.hardDeadline)}` : when(cmd.dueAt)
          const message = date ? `« ${twin.title} » existait déjà : je l’ai calée ${date.replace(/^ · /, '')}` : `« ${twin.title} » mise à jour (même situation)`
          return { ok: true, message, undo: u, screen: { kind: 'task', id: twin.id }, command: cmd, touched: { type: 'task', id: twin.id, created: false, title: twin.title } }
        }
      }
      // V0.35 : pas de projet donné : celui dont le vocabulaire correspond (Olympiastadion, Coach Ville → Finlande), sans IA
      const guessed = cmd.projectId ? undefined : await guessProjectFor(`${cmd.title} ${cmd.details ?? ''}`)
      const id = await createTask({
        title: cmd.title, details: cmd.details, kind: cmd.thread ? 'thread' : 'task', dueAt: cmd.dueAt, hardDeadline: cmd.hardDeadline,
        importance: cmd.importance, urgency: cmd.urgency, projectId: cmd.projectId ?? guessed?.id, tags: cmd.tags,
        followUpMin: cmd.followUpMin, alarm: cmd.alarm, nudgeEveryDays: cmd.nudgeEveryDays,
        ...(cmd.waitingOn ? { waitingOn: { ...cmd.waitingOn, since: nowIso() } } : {}),
      }, log)
      if (cmd.durationMin) await db.tasks.update(id, { durationMin: cmd.durationMin })
      if (cmd.arrival && cmd.dueAt) await (await import('./arrival')).linkArrival(id, cmd.arrival, cmd.dueAt)
      const what = cmd.thread ? 'Fil continu créé' : cmd.waitingOn ? 'En attente, relance prévue' : 'Tâche créée'
      const date = cmd.hardDeadline ? ` · avant ${relDay(cmd.hardDeadline)}` : when(cmd.dueAt)
      const extra = [cmd.thread && cmd.nudgeEveryDays ? `relance tous les ${cmd.nudgeEveryDays} jours` : '', cmd.followUpMin ? `relance +${cmd.followUpMin} min` : '', cmd.alarm ? 'alarme' : ''].filter(Boolean).join(', ')
      return { ok: true, message: `${what} : ${cmd.title}${date}${extra ? ` · ${extra}` : ''}${guessed ? ` · projet ${guessed.name}` : ''}`, undo, screen: { kind: 'task', id }, command: cmd, touched: { type: 'task', id, created: true, title: cmd.title } }
    }
    case 'complete': {
      const t = await db.tasks.get(cmd.taskId)
      const r = await completeTask(cmd.taskId, saidAt, new Date())
      return { ok: true, message: `Fait : ${t?.title ?? ''}${r.nextId ? ' · prochaine occurrence prévue' : ''}`, undo: r.undo, command: cmd }
    }
    case 'snooze': {
      const t = await db.tasks.get(cmd.taskId)
      // V0.91 : validée entre la proposition et la réponse : il n'y a plus rien à reporter
      if (!t || t.deletedAt || t.status === 'done') return { ok: false, message: t && !t.deletedAt ? `« ${t.title} » est déjà faite : rien à reporter` : 'Cette tâche n’existe plus', command: cmd }
      if (['+1h', 'tomorrow', 'later'].includes(cmd.to)) {
        const r = await snoozeTask(cmd.taskId, cmd.to as SnoozeKind)
        return { ok: true, message: `Reporté ${SNOOZE_LABEL[cmd.to as SnoozeKind].toLowerCase()} : ${t?.title ?? ''}${r.warning ? ` · ${r.warning}` : r.drifted ? ' · passée « à la dérive »' : ''}`, undo: r.undo, command: cmd }
      }
      const late = t && limitWarning(t, cmd.to, new Date())
      const u = await updateTask(cmd.taskId, { dueAt: cmd.to, snoozeCount: (t?.snoozeCount ?? 0) + 1, lastSnoozedAt: nowIso() })
      return { ok: true, message: `Reporté à ${relDay(cmd.to)} : ${t?.title ?? ''}${late ? ` · ${late}` : ''}`, undo: u, command: cmd, touched: { type: 'task', id: cmd.taskId, created: false, title: t?.title } }
    }
    case 'increment': {
      const r = await db.resolutions.get(cmd.resolutionId)
      for (let i = 0; i < cmd.n; i++) await incrementResolution(cmd.resolutionId, 1, cmd.comment, log, saidAt)
      return { ok: true, message: `${r?.name ?? 'Suivi'} +${cmd.n}${cmd.comment ? ` · ${cmd.comment}` : ''}`, undo, command: cmd }
    }
    case 'session': {
      const t = await db.tasks.get(cmd.taskId)
      const u = await logThreadSession(cmd.taskId, cmd.note, saidAt)
      return { ok: true, message: `Séance notée : ${t?.title ?? ''}`, undo: u, screen: { kind: 'task', id: cmd.taskId }, command: cmd }
    }
    case 'note': {
      // V1.01 : la même note, mot pour mot : le même contenu reçu deux fois
      const twin = await db.notes.filter((x) => !x.deletedAt && x.title === cmd.title.trim() && x.body === cmd.body && x.projectId === cmd.projectId).first()
      if (twin) return { ok: true, message: `Note déjà là : ${twin.title}`, undo, screen: { kind: 'note', id: twin.id }, command: cmd, touched: { type: 'note', id: twin.id, created: false, title: twin.title } }
      const n = await saveNote({ id: uid(), title: cmd.title, body: cmd.body, projectId: cmd.projectId }, log)
      if (cmd.tags.length) await setNoteMeta(n.id, { tags: [...n.tags, ...cmd.tags] })
      return { ok: true, message: `Note créée : ${cmd.title}`, undo, screen: { kind: 'note', id: n.id }, command: cmd, touched: { type: 'note', id: n.id, created: true, title: cmd.title } }
    }
    case 'project': {
      // V1.01 : un projet en cours du même nom sert, sans doublon
      const twin = sameName(await db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(), cmd.name)
      if (twin) return { ok: true, message: `Projet déjà là : ${twin.name}`, undo, screen: { kind: 'project', id: twin.id }, command: cmd, touched: { type: 'project', id: twin.id, created: false, title: twin.name } }
      const id = await createProject({ name: cmd.name, startDate: cmd.startDate, targetDate: cmd.targetDate, description: cmd.description })
      log.created(db.projects, id)
      return { ok: true, message: `Projet créé : ${cmd.name}${cmd.targetDate ? ` · avant ${relDay(cmd.targetDate)}` : ''}`, undo, screen: { kind: 'project', id }, command: cmd, touched: { type: 'project', id, created: true, title: cmd.name } }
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
      const asThread = p.thread ?? t.kind === 'thread'
      if (p.thread === true && t.kind !== 'thread') {
        Object.assign(patch, { kind: 'thread', recurrence: undefined, seriesId: undefined, dueAt: undefined, scheduledAt: undefined, nudgeEveryDays: p.nudgeEveryDays ?? t.nudgeEveryDays ?? 7, lastSessionAt: t.lastSessionAt ?? nowIso(), urgency: 0, urgencySource: 'rule' })
        said.push('devient un fil continu')
      } else if (p.thread === false && t.kind === 'thread') {
        Object.assign(patch, { kind: 'task', nudgeEveryDays: undefined })
        said.push('redevient une tâche')
      }
      if (p.nudgeEveryDays && asThread) { patch.nudgeEveryDays = p.nudgeEveryDays; said.push(p.nudgeEveryDays === 1 ? 'relance chaque jour' : `relance tous les ${p.nudgeEveryDays} jours`) }
      if (p.recurrence !== undefined && !asThread) {
        if (p.recurrence) {
          const unit = { day: 'jour', week: 'semaine', month: 'mois' }[p.recurrence.unit]
          Object.assign(patch, { recurrence: { mode: 'fixed', every: p.recurrence.every, unit: p.recurrence.unit }, seriesId: t.seriesId ?? t.id, dueAt: t.dueAt ?? patch.dueAt ?? nowIso(), scheduledAt: t.dueAt ?? nowIso() })
          said.push(p.recurrence.every === 1 ? `chaque ${unit}` : `tous les ${p.recurrence.every} ${unit}${unit === 'mois' ? '' : 's'}`)
        } else { patch.recurrence = undefined; said.push('ne se répète plus') }
      }
      if (p.dueAt !== undefined && !asThread) { patch.dueAt = p.dueAt ?? undefined; said.push(p.dueAt ? relDay(p.dueAt) : 'sans date') }
      if (p.hardDeadline !== undefined) { patch.hardDeadline = p.hardDeadline ?? undefined; said.push(p.hardDeadline ? `date limite ${relDay(p.hardDeadline)}` : 'sans date limite') }
      if (p.durationMin !== undefined) { patch.durationMin = p.durationMin ?? undefined; said.push(p.durationMin ? `durée ${fmtDuration(p.durationMin)}` : 'durée estimée') }
      if (p.details) { patch.details = p.details; said.push('détails réécrits') }
      if (p.tags) { patch.tags = await canonicalizeTags(p.tags); said.push(p.tags.length ? `mots-clés ${p.tags.join(', ')}` : 'sans mot-clé') }
      if (p.waitingOn !== undefined) { patch.waitingOn = p.waitingOn ? { who: p.waitingOn, since: nowIso(), kind: t.waitingOn?.kind ?? 'reply' } : undefined; said.push(p.waitingOn ? `en attente ${deWho(p.waitingOn)}` : 'n’attend plus personne') }
      if (p.addDetails) { patch.details = [(p.details ?? t.details)?.trim(), p.addDetails.trim()].filter(Boolean).join('\n'); said.push('détails complétés') }
      if (p.projectId !== undefined) {
        patch.projectId = p.projectId ?? undefined
        patch.stageId = undefined
        const pr = p.projectId ? await db.projects.get(p.projectId) : undefined
        said.push(pr ? `projet ${pr.name}` : 'hors projet')
      }
      if (p.stage !== undefined) {
        const home = await db.projects.get((patch.projectId as string | undefined) ?? t.projectId ?? '')
        const st = p.stage ? home?.stages?.find((x) => normalizePhrase(x.name) === normalizePhrase(p.stage!)) : undefined
        if (p.stage && !st) said.push(`étape « ${p.stage} » introuvable${home ? ` dans ${home.name}` : ''}`)
        else { patch.stageId = st?.id; said.push(st ? `étape ${st.name}` : 'sans étape') }
      }
      const u = await updateTask(cmd.taskId, patch)
      if (p.learn) { await saveRule(p.learn); said.push(`retenu : « ${p.learn.word}… » sera un fil${p.learn.nudgeEveryDays ? ` tous les ${p.learn.nudgeEveryDays} jours` : ''}`) }
      const warn = p.followUpMin && !t.dueAt && !patch.dueAt ? ' (ajoute une heure pour que la relance sonne)' : ''
      return { ok: true, message: `Modifié : ${p.title ?? t.title} · ${said.join(', ')}${warn}`, undo: u, screen: { kind: 'task', id: t.id }, command: cmd, touched: { type: 'task', id: t.id, created: false, title: p.title ?? t.title } }
    }
    case 'tidy': {
      const r = await tidyTasks()
      if (!r.repaired && !r.removed) return { ok: true, message: 'Rien à ranger : pas de doublon ni de titre à corriger', command: cmd }
      const parts = [r.removed ? `${r.removed} doublon${r.removed > 1 ? 's' : ''} retiré${r.removed > 1 ? 's' : ''}` : '', r.repaired ? `${r.repaired} titre${r.repaired > 1 ? 's' : ''} corrigé${r.repaired > 1 ? 's' : ''} (relance ou sonnerie réglée)` : ''].filter(Boolean)
      return { ok: true, message: `Rangé : ${parts.join(', ')}${r.titles.length ? ` · gardé : ${r.titles.slice(0, 2).join(', ')}` : ''}`, undo: r.undo, command: cmd }
    }
    case 'delete': {
      const { type, id } = cmd.target
      const table = type === 'task' ? db.tasks : type === 'note' ? db.notes : db.listItems
      const before = await (table as typeof db.tasks).get(id) as { title?: string; text?: string; deletedAt?: string } | undefined
      if (!before || before.deletedAt) break
      await log.track(table as typeof db.tasks, id)
      await (table as typeof db.tasks).update(id, { deletedAt: nowIso(), updatedAt: nowIso() })
      const label = type === 'task' ? 'Supprimée' : type === 'note' ? 'Note supprimée' : 'Retiré de la liste'
      return { ok: true, message: `${label} : ${before.title ?? before.text ?? ''}`, undo, command: cmd }
    }
    case 'toNote': {
      const t = await db.tasks.get(cmd.taskId)
      if (!t) break
      const n = await saveNote({ id: uid(), title: t.title, body: t.details ? `${t.title}\n\n${t.details}` : t.title, projectId: t.projectId }, log)
      if (t.tags.length) await setNoteMeta(n.id, { tags: t.tags })
      await log.track(db.tasks, t.id)
      await db.tasks.update(t.id, { deletedAt: nowIso(), updatedAt: nowIso() })
      return { ok: true, message: `Devenu une note : ${t.title}`, undo, screen: { kind: 'note', id: n.id }, command: cmd, touched: { type: 'note', id: n.id, created: true, title: t.title } }
    }
    case 'toList': {
      const [t, list] = await Promise.all([db.tasks.get(cmd.taskId), db.lists.get(cmd.listId)])
      if (!t || !list) break
      const itemId = await addListItem(list.id, t.title, {}, log)
      await log.track(db.tasks, t.id)
      await db.tasks.update(t.id, { deletedAt: nowIso(), updatedAt: nowIso() })
      return { ok: true, message: `Rangé dans ${list.name} : ${t.title}`, undo, screen: { kind: 'list', id: list.id }, command: cmd, touched: { type: 'listItem', id: itemId, created: true, title: t.title } }
    }
    case 'moveItem': {
      const [it, list] = await Promise.all([db.listItems.get(cmd.itemId), db.lists.get(cmd.listId)])
      if (!it || !list) break
      await log.track(db.listItems, it.id)
      await db.listItems.update(it.id, { listId: list.id, updatedAt: nowIso() })
      return { ok: true, message: `Déplacé dans ${list.name} : ${it.text}`, undo, screen: { kind: 'list', id: list.id }, command: cmd, touched: { type: 'listItem', id: it.id, created: false, title: it.text } }
    }
    case 'moveNote': {
      const n = await db.notes.get(cmd.noteId)
      if (!n) break
      await log.track(db.notes, n.id)
      await setNoteMeta(n.id, { projectId: cmd.projectId })
      const pr = cmd.projectId ? await db.projects.get(cmd.projectId) : undefined
      return { ok: true, message: `Note ${pr ? `rangée dans ${pr.name}` : 'sortie du projet'} : ${n.title}`, undo, screen: { kind: 'note', id: n.id }, command: cmd, touched: { type: 'note', id: n.id, created: false, title: n.title } }
    }
    case 'moveAll': {
      if (cmd.newProject && !cmd.projectId) return { ok: false, message: 'Projet à créer d’abord', command: cmd }
      const pr = cmd.projectId ? await db.projects.get(cmd.projectId) : undefined
      if (cmd.projectId && (!pr || pr.deletedAt)) return { ok: false, message: 'Je ne retrouve plus ce projet', command: cmd }
      const { setListProject } = await import('../actions')
      const to = cmd.projectId ?? undefined
      const moved = { task: [] as string[], note: [] as string[], list: [] as string[] }
      for (const { type, id } of cmd.targets) {
        const table = type === 'task' ? db.tasks : type === 'note' ? db.notes : db.lists
        const x = await (table as typeof db.notes).get(id) as { title?: string; name?: string; projectId?: string; deletedAt?: string } | undefined
        if (!x || x.deletedAt || x.projectId === to) continue
        await log.track(table as typeof db.notes, id)
        if (type === 'task') await updateTask(id, { projectId: to, stageId: undefined })
        else if (type === 'note') await setNoteMeta(id, { projectId: to ?? null })
        else await setListProject(id, to)
        moved[type].push(x.title ?? x.name ?? '')
      }
      const titles = [...moved.task, ...moved.note, ...moved.list]
      const where = pr ? `dans ${pr.name}` : 'hors de tout projet'
      if (!titles.length) return { ok: true, message: `Tout est déjà ${where}`, command: cmd }
      const count = (n: number, one: string) => (n ? `${n} ${one}${n > 1 ? 's' : ''}` : '')
      const counts = [count(moved.task.length, 'tâche'), count(moved.note.length, 'note'), count(moved.list.length, 'liste')].filter(Boolean).join(', ')
      return { ok: true, message: `Rangé ${where} : ${counts} (${titles.join(', ')})`, undo, command: cmd, ...(pr ? { screen: { kind: 'project' as const, id: pr.id } } : {}) }
    }
    case 'resolution': {
      const goal = cmd.goal ? ` · objectif ${cmd.goal.n} par ${{ week: 'semaine', month: 'mois', year: 'an' }[cmd.goal.per]}` : ''
      // Un suivi du même nom existe déjà : on le complète au lieu d'en créer un second
      const norm = (x: string) => x.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      const same = (await db.resolutions.toArray()).find((r) => !r.deletedAt && norm(r.name) === norm(cmd.name))
      if (same) {
        await log.track(db.resolutions, same.id)
        await db.resolutions.update(same.id, { ...(cmd.goal ? { goal: cmd.goal } : {}), ...(cmd.streak ? { streak: cmd.streak } : {}), ...(cmd.description ? { description: cmd.description } : {}), updatedAt: nowIso() })
        return { ok: true, message: `Suivi ${same.name} mis à jour${goal}`, undo, command: cmd }
      }
      const id = await createResolution({ name: cmd.name, description: cmd.description, goal: cmd.goal, streak: cmd.streak })
      log.created(db.resolutions, id)
      return { ok: true, message: `Suivi créé : ${cmd.name}${goal}`, undo, command: cmd }
    }
    case 'mergeNotes': {
      const { mergeNotes } = await import('./merge')
      const r = await mergeNotes(cmd)
      return r.ok && r.noteId
        ? { ok: true, message: r.message, undo: r.undo, screen: { kind: 'note', id: r.noteId }, command: cmd, touched: { type: 'note', id: r.noteId, created: true, title: cmd.title } }
        : { ok: false, message: r.message, command: cmd }
    }
    case 'noteEdit': {
      const n = await db.notes.get(cmd.noteId)
      if (!n) break
      await log.track(db.notes, n.id)
      const said: string[] = []
      if (cmd.title !== undefined || cmd.append) {
        await saveNote({ id: n.id, title: cmd.title ?? n.title, body: cmd.append ? `${n.body.trimEnd()}\n\n${cmd.append}` : n.body, projectId: n.projectId })
        if (cmd.title) said.push(`renommée « ${cmd.title} »`)
        if (cmd.append) said.push('complétée')
      }
      if (cmd.replace) {
        const body = (await db.notes.get(n.id))?.body ?? ''
        if (body.split(cmd.replace.from).length !== 2) {
          await log.undo()
          return { ok: false, message: body.includes(cmd.replace.from) ? `Ce passage est plusieurs fois dans « ${n.title} » : dis-m’en un peu plus` : `Je ne retrouve pas ce passage dans « ${n.title} »` }
        }
        await saveNote({ id: n.id, title: cmd.title ?? n.title, body: body.replace(cmd.replace.from, () => cmd.replace!.to), projectId: n.projectId })
        said.push('corrigée')
      }
      if (cmd.tags) { await setNoteMeta(n.id, { tags: cmd.tags }); said.push(cmd.tags.length ? `mots-clés ${cmd.tags.join(', ')}` : 'sans mot-clé') }
      if (cmd.pinned !== undefined) { await db.notes.update(n.id, { pinned: cmd.pinned || undefined, updatedAt: nowIso() }); said.push(cmd.pinned ? 'épinglée' : 'plus épinglée') }
      if (cmd.projectId !== undefined) {
        await setNoteMeta(n.id, { projectId: cmd.projectId })
        const pr = cmd.projectId ? await db.projects.get(cmd.projectId) : undefined
        said.push(pr ? `rangée dans ${pr.name}` : 'sortie du projet')
      }
      return { ok: true, message: `Note ${said.join(', ') || 'inchangée'} : ${cmd.title ?? n.title}`, undo, screen: { kind: 'note', id: n.id }, command: cmd, touched: { type: 'note', id: n.id, created: false, title: cmd.title ?? n.title } }
    }
    case 'projectEdit': {
      const pr = await db.projects.get(cmd.projectId)
      if (!pr) break
      if (cmd.remove) {
        const u = await deleteProject(pr.id)
        return { ok: true, message: `Projet supprimé : ${pr.name} (ses tâches et notes restent, sans projet)`, undo: u, command: cmd }
      }
      await log.track(db.projects, pr.id)
      const patch: Record<string, unknown> = {}
      if (cmd.name) patch.name = cmd.name
      if (cmd.status) patch.status = cmd.status
      if (cmd.emoji) patch.emoji = cmd.emoji
      const more: string[] = []
      if (cmd.description) { patch.description = cmd.description; more.push('description changée') }
      if (cmd.startDate !== undefined) { patch.startDate = cmd.startDate ?? undefined; more.push(cmd.startDate ? `début ${relDay(cmd.startDate)}` : 'sans date de début') }
      if (cmd.endDate !== undefined) { patch.targetDate = cmd.endDate ?? undefined; more.push(cmd.endDate ? `fin ${relDay(cmd.endDate)}` : 'sans date de fin') }
      await updateProject(pr.id, patch)
      for (const x of cmd.stages ?? []) {
        const st = (await db.projects.get(pr.id))?.stages?.find((y) => normalizePhrase(y.name) === normalizePhrase(x.name))
        if (x.remove) {
          if (!st) { more.push(`étape « ${x.name} » introuvable`); continue }
          for (const t of await db.tasks.where('projectId').equals(pr.id).filter((y) => y.stageId === st.id).toArray()) await log.track(db.tasks, t.id)
          await deleteProjectStage(pr.id, st.id)
          more.push(`étape ${st.name} retirée`)
        } else if (st) { await updateProjectStage(pr.id, st.id, { ...(x.rename ? { name: x.rename } : {}), ...(x.start ? { start: x.start } : {}), ...(x.end ? { end: x.end } : {}) }); more.push(`étape ${x.rename ?? st.name} changée`) }
        else { await addProjectStage(pr.id, { name: x.rename ?? x.name, start: x.start, end: x.end }); more.push(`étape ${x.rename ?? x.name} ajoutée`) }
      }
      const st = cmd.status ? ` · ${{ idea: 'en idée', active: 'actif', paused: 'en pause', done: 'terminé' }[cmd.status]}` : ''
      return { ok: true, message: `Projet ${cmd.name ? `renommé « ${cmd.name} »` : pr.name}${st}${more.map((x) => ` · ${x}`).join('')}`, undo, screen: { kind: 'project', id: pr.id }, command: cmd }
    }
    case 'link': {
      // Tâche ou note → projet : on la range dedans ; tâche ↔ note : un lien visible des deux côtés
      if (cmd.b.type === 'project') {
        const pr = await db.projects.get(cmd.b.id)
        if (!pr) break
        if (cmd.a.type === 'task') { const u = await updateTask(cmd.a.id, { projectId: pr.id, stageId: undefined }); const t = await db.tasks.get(cmd.a.id); return { ok: true, message: `Rangée dans ${pr.name} : ${t?.title ?? ''}`, undo: u, command: cmd } }
        await log.track(db.notes, cmd.a.id)
        await setNoteMeta(cmd.a.id, { projectId: pr.id })
        return { ok: true, message: `Note rangée dans ${pr.name}`, undo, command: cmd }
      }
      const note = cmd.a.type === 'note' ? cmd.a : cmd.b.type === 'note' ? cmd.b : null
      const other = note === cmd.a ? cmd.b : cmd.a
      if (!note || note.id === other.id) break
      // V0.57 : un lien qui existe déjà n'est pas recréé (plus de doublons en validant deux fois)
      const exists = await db.noteLinks.filter((l) => (l.fromId === note.id && l.toId === other.id) || (l.fromId === other.id && l.toId === note.id)).count()
      if (!exists) {
        const id = uid()
        await db.noteLinks.add({ id, fromId: note.id, toType: other.type as 'task' | 'note', toId: other.id, score: 1, reason: 'lié par Jarvis' })
        log.created(db.noteLinks, id)
      }
      const [n, o] = await Promise.all([db.notes.get(note.id), other.type === 'task' ? db.tasks.get(other.id) : db.notes.get(other.id)])
      return { ok: true, message: `Lié : « ${n?.title ?? 'note'} » ↔ « ${(o as { title?: string } | undefined)?.title ?? ''} »`, undo, command: cmd }
    }
    case 'ask': {
      // Jarvis hésite vraiment : il pose la question, la réponse repart avec la phrase d'origine
      return { ok: false, keepText: false, message: cmd.question, clarify: { question: cmd.question, options: cmd.options }, command: cmd }
    }
    case 'remember': {
      const { addFact } = await import('./memory')
      const r = await addFact(cmd.fact)
      return { ok: true, message: `Retenu : ${r.fact.text}. Tu peux le revoir dans Réglages › Ce que Jarvis sait de toi`, undo: r.undo, command: cmd }
    }
    case 'learn': {
      await saveRule(cmd.rule)
      return { ok: true, message: `Retenu : ${cmd.label}`, undo: async () => { await deleteRule(cmd.rule.word, cmd.rule.at) }, command: cmd }
    }
    case 'cancelLast': {
      const last = await lastAction()
      if (lastUndo && last && lastUndo.id === last.id) {
        await lastUndo.undo()
        lastUndo = null
        await setMeta('jarvisLast', null)
        return { ok: true, message: `Annulé : ${last.title ?? 'la dernière action'}`, command: cmd }
      }
      if (last?.created && last.type === 'event') {
        await (await import('../calendar')).removeEvent(last.id)
        await setMeta('jarvisLast', null)
        return { ok: true, message: `Annulé : ${last.title ?? 'l’événement'}`, command: cmd }
      }
      if (last?.created) {
        const r = await execute({ kind: 'delete', target: { type: (last.type === 'project' ? 'task' : last.type) as 'task' | 'note' | 'listItem', id: last.id } })
        if (last.type === 'project') await db.projects.update(last.id, { deletedAt: nowIso(), updatedAt: nowIso() })
        await setMeta('jarvisLast', null)
        return { ...r, message: `Annulé : ${last.title ?? ''}`, command: cmd, touched: undefined }
      }
      return { ok: false, message: 'Rien à annuler : je ne retrouve pas ma dernière action', command: cmd }
    }
    case 'formatNotes': {
      const { formatBody, isFormatted } = await import('../notes/format')
      const all = (await db.notes.filter((n) => !n.deletedAt).toArray()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const picked = cmd.noteIds ? all.filter((n) => cmd.noteIds!.includes(n.id)) : all.filter((n) => cmd.all || n.projectId === cmd.projectId)
      // une note précise est toujours refaite ; en lot, on saute celles déjà mises en forme
      const todo = picked.filter((n) => n.body.trim() && (cmd.noteIds || !isFormatted(n.body)))
      if (!todo.length) return { ok: false, message: picked.length ? 'Ces notes sont déjà mises en forme' : 'Aucune note trouvée', command: cmd }
      const batch = todo.slice(0, FORMAT_MAX)
      const ep = await aiEndpoint()
      let changed = 0
      let ai = false
      for (const n of batch) {
        const r = await formatBody(n.title, n.body, ep)
        if (ep) await bumpAiCount()
        ai ||= r.ai
        if (r.body.trim() === n.body.trim()) continue
        await saveNote({ id: n.id, title: n.title, body: r.body }, log)
        changed++
      }
      if (!changed) return { ok: false, message: ep ? 'Rien à changer : la mise en forme aurait modifié le texte, j’ai préféré ne pas toucher' : 'Rien à changer sans l’IA (hors ligne ?)', command: cmd }
      const one = batch.length === 1 ? batch[0] : undefined
      const rest = todo.length - batch.length
      const how = ai ? '' : ' (version simple, sans l’IA)'
      return {
        ok: true,
        message: `${one ? `Note mise en forme : ${one.title || 'sans titre'}` : `${changed} notes mises en forme`}${how}${rest > 0 ? ` · encore ${rest}, redemande pour la suite` : ''}`,
        undo, command: cmd, ai,
        screen: one ? { kind: 'note', id: one.id } : cmd.projectId ? { kind: 'project', id: cmd.projectId } : undefined,
        ...(one ? { touched: { type: 'note' as const, id: one.id, created: false, title: one.title } } : {}),
      }
    }
    case 'focusStart': {
      const { startFocus } = await import('../focus')
      const f = await startFocus({ minutes: cmd.minutes, taskId: cmd.taskId, title: cmd.title, profile: cmd.profile, rounds: cmd.rounds })
      const end = new Date(f.end)
      const hh = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`
      const plan = f.cycle ? `${f.cycle.rounds} × ${f.minutes} min (pauses ${f.cycle.rest} min)` : `${f.minutes} min`
      return { ok: true, message: `Focus ${plan}${f.taskId || cmd.title || cmd.profile ? ` : ${f.title}` : ''} · jusqu'à ${hh} · autorisées : ${f.allow.join(', ') || 'aucune'}`, undo: async () => { const { stopFocus } = await import('../focus'); await stopFocus() }, command: cmd }
    }
    case 'focusExtend': {
      const { extendFocus } = await import('../focus')
      const before = await getMeta('focus')
      const f = await extendFocus(cmd.minutes)
      if (!f) return { ok: false, message: 'Pas de focus en cours', command: cmd }
      const end = new Date(f.end)
      return { ok: true, message: `Focus prolongé de ${cmd.minutes} min · fin à ${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`, undo: async () => { await setMeta('focus', before); const { pushFocus } = await import('../focus'); void pushFocus() }, command: cmd }
    }
    case 'focusStop': {
      const { stopFocus } = await import('../focus')
      const r = await stopFocus()
      if (!r) return { ok: false, message: 'Pas de focus en cours', command: cmd }
      return { ok: true, message: `Focus terminé : ${r.actualMin} min sur ${r.session.title}`, command: cmd }
    }
    case 'focusProfile': {
      const F = await import('../focus')
      const before = await F.getProfiles()
      const restore = async () => { await currentDb().meta.put({ key: 'focusProfiles', value: before }); void F.pushFocus() }
      if (cmd.remove) {
        await F.deleteProfile(cmd.name)
        return { ok: true, message: `Profil de focus supprimé : ${cmd.name}`, undo: restore, command: cmd }
      }
      const cur = cmd.fromCurrent ? await F.currentFocus() : null
      const old = F.findProfile(cmd.name, before)
      const p = { name: cmd.name, minutes: cmd.minutes ?? cur?.minutes ?? old?.minutes ?? 25, allow: cmd.allow ?? cur?.allow ?? old?.allow ?? await F.getAllow() }
      await F.saveProfile(p)
      return { ok: true, message: `Profil de focus ${old ? 'modifié' : 'créé'} : ${p.name} · ${p.minutes} min · autorisées : ${p.allow.join(', ') || 'aucune'}. Dis « focus ${p.name.toLowerCase()} » pour le lancer`, undo: restore, command: cmd }
    }
    case 'focusAllow': {
      const { changeAllow, getAllow } = await import('../focus')
      if (cmd.forMin) {
        const { allowFor } = await import('../focus')
        const s = await allowFor(cmd.add, cmd.forMin)
        if (!s) return { ok: false, message: 'Pas de focus en cours', command: cmd }
        return { ok: true, message: `${cmd.add.join(', ')} autorisé${cmd.add.length > 1 ? 's' : ''} ${cmd.forMin} min, puis de nouveau bloqué${cmd.add.length > 1 ? 's' : ''}`, command: cmd }
      }
      const before = await getAllow()
      const list = await changeAllow({ add: cmd.add, remove: cmd.remove, only: cmd.only })
      return { ok: true, message: `Pendant le focus, apps autorisées : ${list.join(', ') || 'aucune (sauf Téléphone et Réglages)'}`, undo: async () => { await changeAllow({ add: before, only: true }) }, command: cmd }
    }
    case 'event': {
      const C = await import('../calendar')
      const { usualMinutes, WHOLE_DAY, withHours } = await import('../eventTime')
      const { getTrips } = await import('../tripImport')
      const trips = Object.values(await getTrips())
      // V0.73 : un début et une fin, toujours ; la journée entière est réservée aux villes
      const asked = cmd.allDay && !cmd.askTime && WHOLE_DAY.test(cmd.calendar ?? '')
      const fit = cmd.allDay && !asked ? withHours(cmd, (await import('../tripPlace')).tripPlaces(trips)) : cmd
      const guessed = Boolean(cmd.allDay && !fit.allDay)
      if (guessed && cmd.askTime) {
        const question = `À quelle heure commence « ${cmd.title} » ?`
        return { ok: false, keepText: false, message: question, clarify: { question, options: ['9h', '14h', '19h', 'Toute la journée'] }, command: cmd }
      }
      const noEnd = !fit.allDay && !fit.end
      const e = noEnd ? { ...fit, end: new Date(Date.parse(fit.start) + usualMinutes(fit.title) * 60_000).toISOString() } : fit
      // V1.01 : le même moment, déjà ajouté par une autre proposition
      const twin = (await C.knownEvents()).find((d) => listKey(d.title) === listKey(e.title) && Date.parse(d.start) === Date.parse(e.start) && Boolean(d.allDay) === Boolean(e.allDay))
      if (twin) {
        const confirmed = e.confirmed && (await C.getDrafts()).some((d) => d.id === twin.id && d.status === 'draft') ? await C.confirmEvent(twin.id) : undefined
        return { ok: true, message: `Déjà dans l’agenda : ${twin.title} · ${C.whenLabel(twin)}`, undo: confirmed ?? undo, command: e, touched: { type: 'event', id: twin.id, created: false, title: twin.title } }
      }
      const r = await C.addEvent({ title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, notes: e.notes, calendarHint: e.calendar, noAutoTasks: e.noAutoTasks, ...(e.confirmed ? { confirm: false } : {}) })
      const d = r.draft
      const where = d.calendarTitle ? ` (${d.calendarTitle})` : ''
      const extra = r.tasks.length ? ` · + ${r.tasks.length === 1 ? '1 tâche' : `${r.tasks.length} tâches`} (${(await Promise.all(r.tasks.map((id) => db.tasks.get(id)))).map((t) => t?.title.split(' — ')[0].toLowerCase()).join(', ')})` : ''
      const head = d.status === 'draft' ? `Événement à confirmer${where}` : `Agenda${where}`
      const unsure = guessed ? ' · heure estimée, à vérifier' : noEnd ? ` · fin estimée à ${new Date(d.end).toTimeString().slice(0, 5)}` : ''
      // V0.73 : le guide donne une autre heure : le billet gagne, et la question est posée
      const T = await import('../tripDiff')
      const clash = trips.length && !d.allDay && !guessed ? await T.guideClash({ id: d.id, title: d.title, start: d.start, end: d.end }, trips, [d]) : null
      const ask = clash ? T.clashAsk([clash]) : null
      return { ok: true, message: `${head} : ${d.title} · ${C.whenLabel(d)}${extra}${unsure}${ask ? `\n${ask.text}` : ''}`, undo: r.undo, command: e, touched: { type: 'event', id: d.id, created: true, title: d.title }, ...(ask ? { clarify: { question: ask.question, options: ask.options }, pending: ask.pending } : {}) }
    }
    case 'breakdown': {
      const parent = await db.tasks.get(cmd.taskId)
      if (!parent) break
      const { breakdownTask } = await import('../actions')
      const r = await breakdownTask(cmd.taskId, cmd.steps, { sequential: cmd.sequential }, log)
      const total = cmd.steps.reduce((a, x) => a + (x.durationMin ?? 0), 0)
      return {
        ok: true, message: `${parent.title} découpée en ${r.ids.length} étapes${total ? ` (${fmtDuration(total)} en tout)` : ''} : ${cmd.steps.map((x, i) => `${i + 1}. ${x.title}`).join(' · ')}`,
        undo, command: cmd, screen: { kind: 'task', id: parent.id }, touched: { type: 'task', id: parent.id, created: false, title: parent.title },
      }
    }
    case 'depend': {
      const [a, b] = await Promise.all([db.tasks.get(cmd.taskId), db.tasks.get(cmd.on)])
      if (!a || !b) break
      const { setDependency } = await import('../actions')
      try { await setDependency(cmd.taskId, cmd.on, cmd.remove, log) } catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) } }
      return { ok: true, message: cmd.remove ? `« ${a.title} » n’attend plus « ${b.title} »` : `« ${a.title} » attendra « ${b.title} » (elle sort du focus tant que l’autre n’est pas faite)`, undo, command: cmd, touched: { type: 'task', id: a.id, created: false, title: a.title } }
    }
    case 'eventEdit': {
      const C = await import('../calendar')
      const { followCalendar, editProgram } = await import('../programEdit')
      if ((await import('../program')).isProgram(cmd.eventId)) {
        const r = await editProgram(cmd.eventId, { ...(cmd.title ? { title: cmd.title } : {}), ...(cmd.start ? { start: cmd.start } : {}), ...(cmd.end ? { end: cmd.end } : {}) })
        return r.ok ? { ok: true, message: r.message, undo: r.undo, command: cmd, screen: { kind: 'project', id: r.projectId } } : { ok: false, message: r.message }
      }
      const was = (await C.knownEvents()).find((e) => e.id === cmd.eventId)
      // V0.73 : seule une ville peut passer en journée entière
      const whole = cmd.allDay && !(await import('../eventTime')).mayBeAllDay(cmd.title ?? was?.title ?? '', (await import('../tripPlace')).tripPlaces(Object.values(await (await import('../tripImport')).getTrips()))) ? undefined : cmd.allDay
      const r = await C.editAnyEvent(cmd.eventId, { ...(cmd.title ? { title: cmd.title } : {}), ...(cmd.start ? { start: cmd.start } : {}), ...(cmd.end ? { end: cmd.end } : {}), ...(whole !== undefined ? { allDay: whole } : {}), ...(cmd.location ? { location: cmd.location } : {}) })
      if (!r.ok) return { ok: false, message: r.message }
      // Le même moment dans le programme du voyage suit, sinon l'ancienne heure resterait affichée à côté
      const follow = was && !whole ? await followCalendar(was, { ...(cmd.title ? { title: cmd.title } : {}), ...(cmd.start ? { start: cmd.start } : {}), ...(cmd.end ? { end: cmd.end } : {}) }) : null
      return { ok: true, message: `Agenda modifié : ${r.title} · ${C.whenLabel({ start: r.start })}`, undo: async () => { await follow?.(); await r.undo() }, command: cmd }
    }
    case 'eventDelete': {
      const C = await import('../calendar')
      const { followCalendar, editProgram } = await import('../programEdit')
      if ((await import('../program')).isProgram(cmd.eventId)) {
        const r = await editProgram(cmd.eventId, { remove: true })
        return r.ok ? { ok: true, message: r.message, undo: r.undo, command: cmd, screen: { kind: 'project', id: r.projectId } } : { ok: false, message: r.message }
      }
      const was = (await C.knownEvents()).find((e) => e.id === cmd.eventId)
      const r = await C.removeAnyEvent(cmd.eventId)
      if (!r.ok) return { ok: false, message: r.message }
      const follow = was ? await followCalendar(was, { remove: true }) : null
      return { ok: true, message: `Retiré du Calendrier : ${r.title}`, ...(r.undo || follow ? { undo: async () => { await follow?.(); await r.undo?.() } } : {}), command: cmd }
    }
    case 'tripPlace': {
      const r = await (await import('../tripPlace')).setPlace(cmd)
      if (!r.ok) return { ok: false, message: r.message }
      const n = r.tickets.length
      return {
        ok: true, message: r.message, undo: r.undo, command: cmd, screen: { kind: 'project', id: r.projectId },
        ...(n ? {
          message: `${r.message}\nTu as ${n > 1 ? 'des billets' : 'un billet'} : ${r.tickets.map((e) => `« ${e.title} »`).join(', ')}.`,
          clarify: { question: n > 1 ? 'Je les retire aussi du Calendrier ?' : 'Je le retire aussi du Calendrier ?', options: [OPT_YES, OPT_NO] },
          pending: [{ summary: `Retirer du Calendrier : ${r.tickets.map((e) => e.title).join(', ')}`, commands: r.tickets.map((e) => ({ kind: 'eventDelete' as const, eventId: e.id })) }],
        } : {}),
      }
    }
    case 'programAdd': {
      const { addMoment } = await import('../programEdit')
      const r = await addMoment(cmd.title, new Date(cmd.start), cmd.end ? new Date(cmd.end) : undefined)
      return r.ok ? { ok: true, message: r.message, undo: r.undo, command: cmd, screen: { kind: 'project', id: r.projectId } } : { ok: false, message: r.message }
    }
    case 'docEdit': return (await import('./docCommands')).editDoc(cmd)
    case 'tripSync': return (await import('./tripCalendar')).syncTrip(new Date())
    case 'docDates': return (await import('./docCommands')).docProposal(cmd.docId, new Date())
    case 'docDelete': return (await import('./docCommands')).deleteDoc(cmd, new Date())
    case 'planDay': {
      const { planDay } = await import('../rules/plan')
      const { agendaEvents } = await import('../calendar')
      const { applyDayPlan } = await import('./answer')
      const all = await db.tasks.toArray()
      const now = new Date()
      const day = cmd.day === 'tomorrow' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8) : now
      const D = await import('./deepwork')
      const plan = planDay(all, now, await D.planOpts(await agendaEvents(), day))
      if (!plan.blocks.length) return { ok: true, message: plan.freeMinutes < 30 ? 'Journée déjà pleine : rien à caser de plus' : 'Rien de pressant à caler', command: cmd }
      const r = await applyDayPlan(plan)
      const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`
      return { ...r, message: `${cmd.day === 'tomorrow' ? 'Demain' : 'Ta journée'} : ${plan.blocks.map((b) => `${hm(b.start)} ${b.title}`).join(' · ')}${plan.left.length ? ` · pas de place pour ${plan.left.length}` : ''}`, command: cmd }
    }
    case 'health': {
      // V0.50 : Raccourci Santé : nuit et pas, gardés 60 jours ; une nuit courte allège la journée proposée
      const H = await import('../life/health')
      const before = await getMeta<import('../life/health').HealthLog>(H.HEALTH_KEY)
      await setMeta(H.HEALTH_KEY, H.mergeHealth(before ?? {}, cmd.input, new Date()))
      return { ok: true, message: `Santé notée : ${H.healthSaid(cmd.input)}`, undo: async () => { await setMeta(H.HEALTH_KEY, before ?? {}) }, command: cmd }
    }
    case 'placeHabit': return placeHabit(cmd.resolutionId, cmd.minutes)
    case 'deepWork': {
      const D = await import('./deepwork')
      const before = await D.getDeepWork()
      const patch = { ...cmd.patch }
      // Allumé sans heures et jamais réglé : la meilleure plage libre de ta semaine
      if (patch.on && !patch.start && !(await getMeta('deepWork'))) {
        const { knownEvents } = await import('../calendar')
        const s = D.suggestDeepWindow(await knownEvents(), new Date())
        if (s) Object.assign(patch, s)
      }
      const next = await D.setDeepWork(patch)
      const { knownEvents } = await import('../calendar')
      const inv = D.deepInvasions(next, await knownEvents(), new Date())
      return {
        ok: true, message: `C’est noté : ${D.describeDeep(next)}. Le plan du jour y mettra seulement le travail de fond.${inv.length ? ` ${inv.length} rendez-vous empiète${inv.length > 1 ? 'nt' : ''} dessus cette semaine (${inv.slice(0, 2).map((x) => x.event.title).join(', ')}).` : ''}`,
        undo: async () => { await setMeta('deepWork', before) }, command: cmd,
      }
    }
    case 'noteSynth': {
      const n = await db.notes.get(cmd.noteId)
      if (!n) break
      const { synthesize, withSection } = await import('./notesAi')
      const ep = await aiEndpoint()
      // V0.25 : le texte des PDF joints compte (une note créée depuis un PDF a un corps vide)
      const { noteContent, WHOLE_DOC, LOCKED } = await import('./noteText')
      const content = await noteContent(n, WHOLE_DOC)
      if (content === LOCKED) return { ok: false, message: `« ${n.title || 'Ce document'} » est verrouillé : l’IA n’a pas le droit de le lire (tu peux le déverrouiller sur sa fiche)` }
      const r = await synthesize(ep, n.title, content, cmd.mode)
      if (ep) await bumpAiCount()
      if (!r.md) return { ok: false, message: cmd.mode === 'plan' ? 'Pas d’action repérée dans cette note (l’IA aiderait : hors ligne ?)' : 'Rien à résumer', command: cmd }
      const heading = cmd.mode === 'plan' ? 'Plan d’action (Jarvis)' : 'Résumé (Jarvis)'
      await saveNote({ id: n.id, title: n.title, body: withSection(n.body, heading, r.md), projectId: n.projectId }, log)
      return { ok: true, ai: r.ai, message: `${cmd.mode === 'plan' ? 'Plan d’action' : 'Résumé'} ajouté en tête de « ${n.title || 'la note'} »${r.ai ? '' : ' (version simple, sans l’IA)'}`, undo, command: cmd, screen: { kind: 'note', id: n.id }, touched: { type: 'note', id: n.id, created: false, title: n.title } }
    }
    case 'extractTasks': {
      const n = await db.notes.get(cmd.noteId)
      if (!n) break
      const ep = await aiEndpoint()
      if (ep) {
        try {
          const ctx = await buildCtx()
          const { noteContent, WHOLE_DOC } = await import('./noteText')
          const plan = await askAi(ep, 'crée une tâche par action concrète demandée dans ce contenu (dates, durées, importance, urgence et projet compris) ; rien d’autre', ctx, new Date(), fetch, await noteContent(n, WHOLE_DOC), undefined, 'taches-note')
          await bumpAiCount()
          const tasks = plan.commands.filter((c) => c.kind === 'task')
          if (tasks.length) {
            // Chaque tâche garde le lien vers sa note (liaison transversale)
            const made: string[] = []
            const undos: Undo[] = []
            for (const c of tasks) {
              const r = await execute(c.kind === 'task' && !c.projectId && n.projectId ? { ...c, projectId: n.projectId } : c)
              if (!r.ok) continue
              if (r.undo) undos.push(r.undo)
              if (r.touched?.type === 'task') { await db.tasks.update(r.touched.id, { sourceNoteId: n.id }); made.push(r.touched.title ?? '') }
            }
            if (made.length) return { ok: true, ai: true, message: `${made.length} tâche${made.length > 1 ? 's' : ''} depuis « ${n.title || 'la note'} » : ${made.slice(0, 5).join(', ')}`, undo: async () => { for (const u of undos.reverse()) await u() }, command: cmd }
          }
        } catch (e) { await noteAiError(e) }
      }
      const { pendingNoteActions, createTaskFromNote } = await import('../actions')
      const found = await pendingNoteActions(n.id)
      if (!found.length) return { ok: false, message: 'Aucune action repérée dans cette note', command: cmd }
      const undos: Undo[] = []
      for (const a of found.slice(0, 10)) undos.push((await createTaskFromNote(n.id, a)).undo)
      return { ok: true, message: `${found.length} tâche${found.length > 1 ? 's' : ''} depuis « ${n.title || 'la note'} » : ${found.slice(0, 5).map((a) => a.title).join(', ')}`, undo: async () => { for (const u of undos.reverse()) await u() }, command: cmd }
    }
    case 'replan': {
      const r = await replanNow()
      return { ...r, command: cmd }
    }
    case 'batch': {
      const done: string[] = []
      const undos: Undo[] = []
      let touched: JarvisResult['touched']
      for (const c of cmd.commands) {
        const r = await execute(c)
        if (!r.ok) continue
        done.push(r.message)
        if (r.undo) undos.push(r.undo)
        touched = r.touched ?? touched
      }
      if (!done.length) break
      return { ok: true, message: done.join(' · '), undo: async () => { for (const u of undos.reverse()) await u() }, command: cmd, touched }
    }
  }
  return { ok: false, message: 'Élément introuvable' }
}

/**
 * Entrées traitées hors de la barre (raccourci, partage, Rappels, rangement auto) : elles vont aussi dans
 * la conversation Jarvis (V0.21), pour les retrouver, les annuler ou corriger Jarvis depuis l'app.
 */
export async function journalOutside(said: string, source: JarvisSource, r: JarvisResult, snapshots?: Snapshot[]) {
  if (!said.trim()) return
  const id = uid()
  r.journalId = id
  if (snapshots?.length) await captureAfter(snapshots)
  await addJournal({
    id, at: nowIso(), said: said.trim(), kind: 'command', reply: r.message, ok: r.ok, source,
    ...(r.ai ? { ai: true } : {}), ...(r.touched ? { touched: r.touched } : {}), ...(r.ok && snapshots?.length ? { snapshots } : {}),
  })
  const u = r.undo
  if (u) r.undo = async () => { await u(); await patchJournal(id, { undoneAt: nowIso() }) }
}

export async function logJarvis(text: string, source: string, result: JarvisResult) {
  await logEvent(result.ok ? 'jarvis.done' : 'jarvis.missed', 'jarvis', result.command?.kind ?? 'none', { text, source, ...(result.ai ? { ai: true } : {}) })
}

/**
 * Autonomie de Jarvis (V0.21), réglable dans Réglages › Jarvis IA :
 * - suggest : l'IA propose toujours, tu valides d'un toucher (les commandes claires restent immédiates, avec Annuler) ;
 * - balanced (défaut) : l'IA agit quand elle est sûre, demande sinon ; plusieurs suppressions sont confirmées ;
 * - auto : l'IA agit dès qu'elle est assez sûre, sans confirmation des suppressions (Annuler reste possible).
 */
export type Autonomy = 'suggest' | 'balanced' | 'auto'
export async function getAutonomy(): Promise<Autonomy> {
  return ((await currentDb().meta.get('jarvisAutonomy'))?.value as Autonomy | undefined) ?? 'balanced'
}
export const sureFor = (a: Autonomy) => (a === 'auto' ? 0.55 : a === 'suggest' ? 2 : SURE)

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
  const cfg = await getSyncConfig()
  return cfg ? { ...cfg, engine: await getAiEngine() } : null
}

/** Moteur de Jarvis (V0.23) : Auto (Haiku 5.5, Sonnet 5.5 pour les demandes difficiles) ou Sonnet 5.5 toujours. */
export async function getAiEngine(): Promise<AiEngine> {
  // V0.23 : Haiku 5.5 par défaut ; Sonnet 5.5 partout seulement si tu le choisis
  return (await getMeta<string>('aiEngine')) === 'sonnet' ? 'sonnet' : 'auto'
}
export async function setAiEngine(v: AiEngine): Promise<void> { await setMeta('aiEngine', v) }

/** Après un refus du serveur, on laisse l'IA tranquille un moment (clé absente : 6 h, plafond du mois : 12 h, quota : 1 h). */
export async function noteAiError(e: unknown) {
  const status = e instanceof AiError ? e.status : 0
  const db = currentDb()
  await db.meta.put({ key: 'aiLastError', value: e instanceof Error ? e.message : String(e) })
  // Plafond mensuel atteint (V0.29) : pause de 12 h, le Worker dira quand Claude repart
  if (status === 503 || status === 429 || status === 401 || status === 402) {
    const h = status === 402 ? 12 : status === 503 || status === 401 ? 6 : 1
    await db.meta.put({ key: 'aiPausedUntil', value: new Date(Date.now() + h * 3600_000).toISOString() })
  }
}

/** Exécute toutes les actions d'un plan IA, avec un seul Annuler pour l'ensemble. */
export async function executePlan(plan: Pick<AiPlan, 'commands'>, saidAt?: Date): Promise<JarvisResult> {
  // V0.52 : les dates d'un document se relisent toujours avant d'être ajoutées
  if (plan.commands.length === 1 && ['docDates', 'tripSync'].includes(plan.commands[0].kind)) return { ...(await execute(plan.commands[0])), ai: true }
  const results: JarvisResult[] = []
  const rec = UndoLog.recorder
  let created: string | undefined
  let createdList: string | undefined
  // V0.91 : ce qui part d'abord, ce qui arrive ensuite. Sinon, retirer « Randonnée vers les cascades » emportait le
  // « Bus pour les cascades » créé juste avant : même heure, mêmes mots.
  const drops = (c: Command) => c.kind === 'eventDelete'
  for (const c0 of [...plan.commands.filter(drops), ...plan.commands.filter((c) => !drops(c))]) {
    // « NEW » : rangé dans le projet (ou la liste) créé plus haut dans la même proposition
    let c: Command = (c0.kind === 'note' || c0.kind === 'task' || c0.kind === 'list' || c0.kind === 'moveAll') && c0.newProject && !c0.projectId && created ? { ...c0, projectId: created } : c0
    if (c.kind === 'listAdd' && c.newList && !c.listId) {
      if (!createdList) { results.push({ ok: false, message: 'Liste à créer d’abord' }); continue }
      c = { ...c, listId: createdList }
    }
    const from = rec?.length ?? 0
    const r = await execute(c, saidAt)
    if (r.ok && c.kind === 'project' && r.touched?.type === 'project') created = r.touched.id
    if (r.ok && c.kind === 'list' && r.touched?.type === 'list') createdList = r.touched.id
    // Chaque état d'avant garde le numéro de son action : on pourra n'annuler qu'elle (V0.23)
    if (rec && r.ok) { const part = results.filter((x) => x.ok).length; for (const s of rec.slice(from)) s.part = part }
    results.push(r)
  }
  const ok = results.filter((r) => r.ok)
  if (!ok.length) return { ok: false, message: results.length === 1 && (isMore(plan.commands[0]) || ['eventEdit', 'eventDelete', 'docEdit', 'noteEdit'].includes(plan.commands[0].kind)) ? results[0].message : 'Rien à faire', ai: true }
  const undo = async () => { for (const r of [...ok].reverse()) await r.undo?.() }
  // V0.91 : une action refusée se dit. Un moment déjà parti avec son double du Calendrier n'est pas un échec.
  const missed = [...new Set(results.filter((r) => !r.ok && !/^Je ne retrouve plus ce moment|^Élément introuvable/.test(r.message)).map((r) => r.message))]
  const message = `${ok.length === 1 ? ok[0].message : `${ok.length} actions · ${ok.map((r) => r.message).join(' · ')}`}${missed.length ? `\nPas fait : ${missed.join(' ; ')}` : ''}`
  const touched = [...ok].reverse().find((r) => r.touched)?.touched
  // V0.68 : une action du lot peut avoir une question à poser (« je retire aussi ceux-là ? »)
  const asks = [...ok].reverse().find((r) => r.clarify && r.pending?.length)
  return { ok: true, message: `Jarvis IA · ${message}`, undo, screen: ok.length === 1 ? ok[0].screen : undefined, command: ok[0].command, ai: true, touched, ...(asks ? { clarify: asks.clarify, pending: asks.pending } : {}), kinds: ok.flatMap((r) => r.kinds ?? r.command?.kind ?? []), ...(ok.length > 1 ? { parts: ok.map((r) => r.message) } : {}) }
}

/** Libellé d'un lien qu'on n'a pas pu lire. */
function unreadLabel(url: string): string {
  try {
    const u = new URL(url)
    if (/instagram\.com$/.test(u.hostname.replace(/^www\./, ''))) return /\/(?:reel|reels|tv)\//.test(u.pathname) ? 'Reel Instagram (non lu)' : 'Instagram (non lu)'
    return `${u.hostname.replace(/^www\./, '')} (non lu)`
  } catch { return 'Lien (non lu)' }
}

/** V0.56 : « Tafraout » ne va pas dans le projet Finlande, sauf si tu nommes ce projet toi-même. */
export async function inRightCountry(commands: Command[], said: string): Promise<Command[]> {
  if (!commands.some((c) => (c.kind === 'task' || c.kind === 'note') && c.projectId)) return commands
  const projects = await currentDb().projects.filter((p) => !p.deletedAt).toArray()
  const named = countriesIn(said)
  return commands.map((c) => {
    if ((c.kind !== 'task' && c.kind !== 'note') || !c.projectId) return c
    const p = projects.find((x) => x.id === c.projectId)
    const home = p ? projectCountries(p) : []
    const away = abroad(c.title, home)
    if (!away || named.some((x) => home.includes(x))) return c
    return { ...c, projectId: projectOfCountry(away, projects)?.id }
  })
}

/** Demande à l'IA ; null si pas d'IA, échec réseau ou rien d'actionnable. */
async function tryAi(text: string, ctx: Ctx, now?: Date, attached?: string): Promise<AiPlan | null> {
  aiUnreachable = false
  aiStumbled = null
  const ep = await aiEndpoint()
  if (!ep) { aiUnreachable = await offlineWithAi(); return null }
  try {
    // V0.25 : contexte total (objets liés, notes lues, fil de la conversation, fiches projets), choisi sur l'iPhone
    if (!ctx.total) {
      const total = await gatherContext(text, { journal: await getJournal(), pinned: ctx.focus, now, ...(attached ? { budget: 3000 } : {}) }).catch(() => null)
      if (total) ctx.total = total
    }
    const plan = await askAi(ep, text || 'exploite ce contenu', ctx, now, fetch, attached)
    await bumpAiCount()
    plan.commands = await inRightCountry(plan.commands, text)
    return plan.commands.length || plan.warning || plan.say || plan.advice ? plan : null
  } catch (e) {
    await noteAiError(e)
    aiUnreachable = !(e instanceof AiError && e.status)
    aiStumbled = e instanceof AiError && (e.why === 'timeout' || e.why === 'server') ? e.message : null
    return null
  }
}

// ─── V0.19 : hors ligne, les demandes pour l'IA attendent le réseau ─────────────

/** Vrai quand le dernier appel à l'IA a échoué faute de réseau (pas un refus, pas un réglage). */
let aiUnreachable = false
/** V0.75 : le réseau va bien, mais l'IA a été trop lente ou a eu un raté : ce qu'il faut dire. */
let aiStumbled: string | null = null
export const OPT_RETRY = 'Réessayer'
/** Rien n'a été fait : on le dit, et la même demande repart d'un toucher (son fichier joint n'est pas gardé). */
const stumbled = (attached?: AttachedContent): JarvisResult => {
  const lost = attached && attached.kind !== 'url'
  return { ok: false, keepText: false, message: `${aiStumbled}. Je n’ai rien changé.${lost ? ' Renvoie ta demande avec le même fichier.' : ''}`, ...(lost ? {} : { clarify: { question: 'Je réessaie ?', options: [OPT_RETRY, OPT_NO] } }) }
}
async function offlineWithAi(): Promise<boolean> {
  return typeof navigator !== 'undefined' && navigator.onLine === false && (await aiEnabled()) && Boolean(await getSyncConfig())
}

export interface QueuedAsk { said: string; at: string; focus?: Target[]; source?: JarvisSource }

export async function getJarvisQueue(): Promise<QueuedAsk[]> {
  return ((await currentDb().meta.get('jarvisQueue'))?.value as QueuedAsk[] | undefined) ?? []
}

async function queueAsk(q: QueuedAsk): Promise<JarvisResult> {
  const list = (await getJarvisQueue()).filter((x) => x.said !== q.said)
  await currentDb().meta.put({ key: 'jarvisQueue', value: [...list, q].slice(-20) })
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('cockpit:queued'))
  const cut = typeof navigator !== 'undefined' && navigator.onLine !== false
  return { ok: true, message: cut ? 'Connexion coupée : je garde ta demande et je réessaie tout seul' : 'Hors ligne : je m’en occupe dès que le réseau revient', queued: true }
}

/** Rejoue les demandes gardées hors ligne ; renvoie ce qui a été fait. */
export async function flushJarvisQueue(): Promise<JarvisResult[]> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return []
  const list = await getJarvisQueue()
  if (!list.length) return []
  // V0.75 : le Wi-Fi peut être là sans Internet : on vérifie d'abord, pour ne pas rejouer (et noter) dans le vide
  const cfg = await getSyncConfig()
  if (cfg && !(await fetch(`${cfg.url}/health`, { cache: 'no-store' }).then((r) => r.ok, () => false))) return []
  await currentDb().meta.put({ key: 'jarvisQueue', value: [] })
  const out: JarvisResult[] = []
  for (const q of list) {
    const r = await runJarvis(q.said, { focus: q.focus, source: q.source, keepIfMissed: true, saidAt: new Date(q.at) })
    out.push({ ...r, message: `${r.queued ? '' : `« ${short(q.said)} » → `}${r.message}` })
  }
  return out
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
export type JarvisSource = 'app' | 'siri' | 'shortcut' | 'share' | 'capture' | 'trip' | 'auto'
type RunOpts = { source?: JarvisSource; keepIfMissed?: boolean; fallback?: 'inbox' | 'task' | 'ask'; now?: Date; /** V1.04 : quand la phrase a été dite, si elle a attendu (app fermée, hors ligne). */ saidAt?: Date; focus?: Target[]; inboxId?: string; answer?: string; /** V0.23 : actions cochées dans l'écran de revue (indices). */ pick?: number[]; /** V0.25 : contenu joint (PDF lu, page lue). */ attached?: AttachedContent }
/** Contenu joint à une demande : son texte (envoyé à l'IA) et sa trace dans la conversation. */
export interface AttachedContent extends Attached { text: string }
export function runJarvis(text: string, opts: RunOpts = {}): Promise<JarvisResult> {
  // « Jarvis, contrôle des données » : le bilan de santé, à la demande
  if (DATA_CHECK_ASK.test(stripWake(text))) return working('Jarvis contrôle tes données…', () => runDataCheck(text))
  // V0.23 : « ok », « oui », « non », « la 2 », « merci » répondent à la dernière question de Jarvis, jamais une tâche
  return working('Jarvis s’en occupe…', async () => (await answerShort(text, opts)) ?? runJarvisNow(text, opts))
}

// ─── V0.23 : réponses courtes et propositions en attente ─────────────────────

export interface PendingPlan { summary: string; commands: Command[]; inboxId?: string }
const PENDING_MIN = 30
export const OPT_YES = 'Oui, applique'
export const OPT_NO = 'Non'
export const OPT_MAKE_TASK = 'Crée la tâche'
export const OPT_ANSWER = 'Réponds-moi'

const fold = (x: string) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, "'").replace(/[!.?…,;:\s]+$/g, '').replace(/\s+/g, ' ').trim()
const YES_RE = /^(?:(?:ok|okay|oki|okk|oui|ouais|yes|yep|ouep|vas[- ]y|go|d'?accord|dac|ca marche|c'?est bon|c'?est ok|valide|je valide|confirme|je confirme|applique|applique[- ]le|fais[- ]le|fais le|allez|banco|parfait|exactement|carrement|bien sur|tout a fait|absolument|👍|✅|👌)(?:,? ?(?:merci|vas[- ]y|go|parfait|c'?est bon|applique|fais[- ]le|super|top|jarvis))*)$/
/** V0.75 : « non laisse tomber », « en fait non, oublie », « rien, merci » : un refus en plusieurs morceaux reste un refus, il n'annule rien de déjà fait. */
const NO_PART = "(?:(?:en fait|finalement|ah|euh|bon|bah|ben) )?(?:non|nan|no|nope|laisse(?: tomber| comme ca| ca)?|oublie(?: ca| tout)?|pas maintenant|surtout pas|pas ca|pas la peine|pas besoin|c'est pas grave|pas grave|tant pis|rien|ne fais rien|fais rien|(?:ne |n')?(?:change|touche|annule|modifie)(?: a)? (?:rien|pas)|❌|👎)"
const NO_RE = new RegExp(`^${NO_PART}(?:[ ,.!]+(?:${NO_PART}|merci|jarvis|c'est bon|ca va))*$`)
const THANKS_RE = /^(?:merci(?: beaucoup| bien| jarvis)?|thanks|thx|cool|genial|super|top|nickel|bien|tres bien|bravo|bien joue|🙏|😊|🙂|❤️|ok merci|super merci|parfait merci)$/
const ORD: Record<string, number> = { '1': 1, '2': 2, '3': 3, '4': 4, premier: 1, premiere: 1, deuxieme: 2, second: 2, seconde: 2, troisieme: 3, quatrieme: 4 }
const NUM_RE = /^(?:(?:la|le|l'|option|choix|reponse|numero|n°|#)\s*)?(1|2|3|4|premiere?|deuxieme|seconde?|troisieme|quatrieme)$/

/** « ok » → oui, « non » → non, « la 2 » → 2, « merci » → remerciement ; sinon null. */
export function shortReply(text: string): 'yes' | 'no' | 'thanks' | number | null {
  // stripWake retire aussi « ok » et « merci » de politesse : ici on ne retire que « Jarvis, »
  const t = fold(text.replace(/^\s*(?:dis |hey |ok )?jarvis\s*[,:!-]?\s*/i, ''))
  if (!t || t.length > 40) return null
  if (YES_RE.test(t)) return 'yes'
  if (NO_RE.test(t)) return 'no'
  if (THANKS_RE.test(t)) return 'thanks'
  const m = t.match(NUM_RE)
  return m ? ORD[m[1]] ?? null : null
}

/** La dernière question de Jarvis encore ouverte (30 min), à laquelle une réponse courte se rapporte. */
async function openQuestion(now: Date): Promise<JournalEntry | null> {
  const j = await getJournal()
  for (const e of [...j].reverse().slice(0, 3)) {
    if (now.getTime() - new Date(e.at).getTime() > PENDING_MIN * 60_000) return null
    if (e.clarify && !e.clarify.answered && e.clarify.options.length) return e
  }
  return null
}

/** Une action hors du fil normal, gardée dans la conversation avec de quoi l'annuler. */
export async function journaled(said: string, opts: RunOpts, fn: () => Promise<JarvisResult>): Promise<JarvisResult> {
  UndoLog.recorder = []
  let r: JarvisResult
  try { r = await fn() } finally { /* l'enregistreur est relu juste après */ }
  const snapshots = UndoLog.recorder ?? []
  UndoLog.recorder = null
  await captureAfter(snapshots)
  if (r.journalId) return r
  const id = uid()
  r.journalId = id
  await addJournal({ id, at: (opts.now ?? new Date()).toISOString(), said: said.trim(), kind: r.advice ? 'question' : 'command', reply: r.message, ok: r.ok, ...(r.warning ? { warning: r.warning } : {}), ...(r.advice ? { advice: r.advice } : {}), ...(r.clarify ? { clarify: r.clarify } : {}), ...(r.pending?.length ? { pending: r.pending } : {}), ...(r.attached ? { attached: r.attached } : {}), ...(r.ai ? { ai: true } : {}), ...(r.touched ? { touched: r.touched } : {}), ...(r.ok && snapshots.length ? { snapshots } : {}), source: opts.source ?? 'app', ...(r.ok && r.parts ? { parts: r.parts } : {}), ...(r.ok && (r.kinds?.length || r.command) ? { kinds: r.kinds?.length ? r.kinds : [r.command!.kind] } : {}) })
  const u = r.undo
  if (u) r.undo = async () => { await u(); await patchJournal(id, { undoneAt: nowIso() }) }
  return r
}

/**
 * V0.51 : une réponse écrite (« v12 je voulais dire », « le 24 plutôt ») à la question que Jarvis vient de poser :
 * la demande d'origine repart avec la précision, au lieu d'une phrase sans contexte.
 */
async function answerInWords(text: string, opts: RunOpts, now: Date): Promise<JarvisResult | null> {
  const e = (await getJournal()).at(-1)
  const q = e?.clarify
  // V1.02 : après un conseil, la question est facultative : une nouvelle tâche dictée ensuite n'est pas sa réponse
  if (!e || !q || q.answered || e.advice || e.pending?.length || (e.source ?? 'app') !== 'app' || q.options.includes(OPT_MAKE_TASK)) return null
  if (now.getTime() - new Date(e.at).getTime() > PENDING_MIN * 60_000 || opts.attached) return null
  const t = stripWake(text).trim()
  if (!t || t.length > 200 || soundsLikeCommand(t)) return null
  // Une nouvelle demande (« ajoute du lait », « crée une tâche… ») n'est pas une réponse
  if (/^(?:ajoute|cr[ée]e|note|rappelle|mets|supprime|organise|planifie|retiens|cherche|trouve|lance|ouvre|montre)\b/i.test(t)) return null
  await patchJournal(e.id, { clarify: { ...q, answered: t } })
  return runJarvisNow(`${e.said} (précision : ${t})`, { ...opts, fallback: opts.fallback === 'task' ? 'inbox' : opts.fallback, focus: (e.focus as Target[] | undefined) ?? opts.focus })
}

/** Répond à une question de Jarvis : bouton touché (opts.answer = son id) ou réponse courte tapée. */
async function answerShort(text: string, opts: RunOpts): Promise<JarvisResult | null> {
  const now = opts.now ?? new Date()
  const j = opts.answer ? (await getJournal()).find((e) => e.id === opts.answer) ?? null : null
  const kind = opts.answer ? null : shortReply(text)
  if (!opts.answer && kind === null) return answerInWords(text, opts, now)
  const e = j ?? await openQuestion(now)
  if (!e?.clarify) {
    if (opts.answer) return null
    // Rien en attente : on ne crée surtout pas une tâche « Ok »
    const message = kind === 'thanks' ? 'Avec plaisir 🙂' : kind === 'no' ? 'D’accord, je ne fais rien' : kind === 'yes' ? '👍 (rien en attente : dis-moi ce que tu veux faire)' : 'Je n’ai pas de choix en attente'
    return journaled(text, opts, async () => ({ ok: true, message }))
  }
  const opt = e.clarify.options
  const option = opts.answer ? text
    : kind === 'yes' ? opt[0]
    : kind === 'no' ? (opt.find((o) => /^(?:non|laisser|aucune?|rien)/i.test(o)) ?? OPT_NO)
    : typeof kind === 'number' ? opt[kind - 1]
    : null
  if (kind === 'thanks') return journaled(text, opts, async () => ({ ok: true, message: 'Avec plaisir 🙂' }))
  // V1.02 : « ok » après un conseil l'approuve ; il ne choisit pas la première réponse à la question
  if (e.advice && !opts.answer && typeof kind === 'string' && !opt.some((o) => fold(o) === (kind === 'yes' ? 'oui' : 'non'))) return journaled(text, opts, async () => ({ ok: true, message: kind === 'yes' ? '👍' : 'D’accord' }))
  if (!option) return journaled(text, opts, async () => ({ ok: false, message: `Choisis entre : ${opt.map((o, i) => `${i + 1}. ${o}`).join(' · ')}` }))
  await patchJournal(e.id, { clarify: { ...e.clarify, answered: option } })
  const said = opts.answer ? option : text
  const meta = await getMeta<{ journalId: string; plans: PendingPlan[]; at: string }>('jarvisPending')
  // V0.23 : chaque proposition garde ses plans dans son message, une ancienne reste applicable
  const plans = (e.pending as PendingPlan[] | undefined) ?? (meta?.journalId === e.id ? meta.plans : undefined)
  if (e.source === 'plan' || plans) {
    if (meta?.journalId === e.id) await setMeta('jarvisPending', null)
    const idx = opt.indexOf(option)
    const plan = plans ? (option === OPT_YES ? plans[0] : plans[idx]) : undefined
    const pick = option === OPT_YES && opts.pick && plan && opts.pick.length < plan.commands.length ? opts.pick : undefined
    // V0.46 : hygiène des données : ce qui est décoché ou refusé n'est plus reproposé avant 14 jours
    if (e.source === 'hygiene' && plans?.[0]) await import('./hygiene').then((H) => H.onReviewAnswered(plans[0].commands, pick, option === OPT_YES && pick?.length !== 0, now))
    if (!plan || /^(?:non|aucune?)/i.test(option) || pick?.length === 0) return journaled(said, opts, async () => ({ ok: true, message: 'D’accord, je ne change rien' }))
    // V0.57 : une proposition d'hygiène n'applique que ce qui n'est pas déjà fait (aucun doublon, même validée tard)
    if (e.source === 'hygiene') {
      const todo = await import('./hygiene').then((H) => H.stillToDo(plan.commands))
      const keep = (pick ?? plan.commands.map((_, i) => i)).filter((i) => todo.includes(i))
      if (!keep.length) return journaled(said, opts, async () => ({ ok: true, message: 'Déjà fait : rien à changer' }))
      const skipped = (pick ?? plan.commands.map((_, i) => i)).length - keep.length
      return journaled(said, opts, async () => {
        const r = await executePlan({ commands: validated(plan.commands.filter((_, i) => keep.includes(i))) })
        return skipped && r.ok ? { ...r, message: `${r.message} (${skipped} déjà fait${skipped > 1 ? 's' : ''}, laissé${skipped > 1 ? 's' : ''} tel${skipped > 1 ? 's' : ''} quel${skipped > 1 ? 's' : ''})` } : r
      })
    }
    const shown = pick ? `${pick.length} sur ${plan.commands.length}` : said
    return journaled(shown === said ? said : `Seulement ${shown}`, opts, async () => {
      if (plan.inboxId) return applyInboxPlan(plan.inboxId, pick)
      return executePlan({ commands: validated(await readyToApply(pick ? withDeps(plan.commands, pick) : plan.commands)) })
    })
  }
  if (option === OPT_MAKE_TASK) {
    const ctx = await buildCtx(now)
    const t = stripWake(e.said)
    return journaled(said, opts, () => execute(parseTask(t, ctx, now) ?? { kind: 'task', title: t[0].toUpperCase() + t.slice(1), tags: [] }))
  }
  if (option === OPT_ANSWER) {
    const { answerQuestion } = await import('./answer')
    const a = await answerQuestion(e.said, { now, preferAi: true })
    return journaled(said, opts, async () => ({ ok: true, ...(a.ai ? { ai: true } : {}), message: a.reply ?? a.text, ...(a.advice ? { advice: a.advice } : {}) }))
  }
  if (e.source === 'digest') return journaled(said, opts, () => answerDigest(option))
  if (e.source === 'autoplan') return journaled(said, opts, async () => (option === 'Laisser' || option === OPT_NO ? { ok: true, message: 'D’accord, ta journée reste libre' } : applyProposedPlan(now)))
  if (e.source === 'replan') return journaled(said, opts, async () => (option === 'Laisser' || option === OPT_NO ? { ok: true, message: 'D’accord, je laisse comme c’est' } : replanNow(now)))
  if (e.source === 'check') {
    const { CHECK_SEE } = await import('./checkup')
    if (option === CHECK_SEE || option === OPT_NO) return journaled(said, opts, async () => ({ ok: true, message: 'Le détail est dans Suivi › Santé des données', screen: undefined }))
    const r = await fixDataNow()
    return journaled(said, opts, async () => r)
  }
  if (/^(?:non|laisser|aucune?)$/i.test(option)) return journaled(said, opts, async () => ({ ok: true, message: 'D’accord' }))
  // V0.75 : l'IA avait échoué : la même demande, telle quelle
  if (option === OPT_RETRY) return runJarvisNow(e.said, { ...opts, answer: undefined, fallback: 'ask', keepIfMissed: false, focus: (e.focus as Target[] | undefined) ?? opts.focus })
  // Question ordinaire : la phrase d'origine repart, avec la précision
  return runJarvisNow(`${e.said} (précision : ${option})`, { ...opts, answer: undefined, fallback: 'inbox', keepIfMissed: false, focus: (e.focus as Target[] | undefined) ?? opts.focus })
}

/** Réponses rapides sous un message (V0.23) : la tâche touchée est faite, pour demain, ou plus tard. Journalisé et annulable. */
export const QUICK = { done: 'Fait', tomorrow: 'Demain', later: 'Plus tard' } as const
export function quickTaskReply(taskId: string, title: string, k: keyof typeof QUICK): Promise<JarvisResult> {
  const cmd: Command = k === 'done' ? { kind: 'complete', taskId } : { kind: 'snooze', taskId, to: k }
  return journaled(`${QUICK[k]} : ${title}`, { source: 'app' }, () => execute(cmd))
}

/** Contrôle des données (V0.21) : à la demande, ou une fois par jour au démarrage. */
export async function runDataCheck(said?: string): Promise<JarvisResult> {
  // V0.22 : une fois par semaine (ou à la demande), l'IA cherche contradictions et infos périmées dans les notes
  const { coherenceCheck } = await import('./checkup')
  await coherenceCheck(await aiEndpoint(), { force: Boolean(said) }).then((n) => (n !== null ? bumpAiCount() : undefined)).catch(() => null)
  const r = await dailyDataCheck({ force: Boolean(said), said: said?.trim() })
  if (!r) return { ok: true, message: 'Contrôle déjà fait aujourd’hui' }
  return { ok: true, message: r.message, journalId: r.journalId }
}

/** « Corriger avec l'IA » depuis la conversation ou la page Suivi. */
export function fixDataNow(): Promise<JarvisResult> {
  return working('Jarvis corrige tes données…', async () => {
    const r = await fixData()
    return { ok: true, ai: true, message: r.message, ...(r.undo ? { undo: r.undo } : {}), ...(r.journalId ? { journalId: r.journalId } : {}) }
  })
}
async function adviseNow(text: string, opts: RunOpts, advise = false): Promise<JarvisResult> {
  return journaled(text, opts, async () => {
    const { answerQuestion } = await import('./answer')
    const journal = await getJournal()
    const history = journal.slice(-2).flatMap((e) => [{ role: 'user' as const, content: e.said }, { role: 'assistant' as const, content: e.reply }])
    const a = await answerQuestion(text, { ...(opts.now ? { now: opts.now } : {}), history, preferAi: true, journal, ...(advise ? { advise } : {}), ...(opts.focus?.length ? { focus: opts.focus.filter((f) => f.type !== 'listItem') as Mention[] } : {}) })
    return { ok: !a.failed, ...(a.ai ? { ai: true } : {}), message: a.reply ?? a.text, ...(a.advice ? { advice: a.advice } : {}), ...(a.advice?.ask ? { clarify: a.advice.ask } : a.failed ? { clarify: { question: 'Je réessaie ?', options: [OPT_RETRY, OPT_NO] } } : {}), ...(a.warning ? { warning: a.warning } : {}) }
  })
}

async function runJarvisNow(text: string, opts: RunOpts = {}): Promise<JarvisResult> {
  const clean = stripWake(text)
  // V0.80 : « Mission : trouve… » prépare un plan, à lancer depuis la page Jarvis
  const wanted = opts.attached ? null : (await import('./mission')).missionAsk(clean)
  if (wanted) {
    return journaled(text, opts, async () => {
      const { newMission } = await import('./mission')
      try {
        const m = await newMission(wanted, await getSyncConfig(), opts.now)
        if (m.state === 'failed') return { ok: false, message: m.reason ?? 'Je ne peux pas mener cette mission' }
        return { ok: true, message: `Plan prêt : ${m.title}. ${m.steps.length} étapes, environ ${(m.estimate ?? 0.1).toFixed(2).replace('.', ',')} $. Lance-le dans la page Jarvis, section Missions.`, screen: { kind: 'jarvis', missions: true } }
      } catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) } }
    })
  }
  // V1.02 : un conseil ne passe jamais par le chemin des actions, d'où qu'il vienne (Siri, raccourci, réponse à une question)
  if (!opts.attached && clean && asksAdvice(text) && await aiEndpoint()) return adviseNow(text, opts)
  const ctx = await buildCtx(opts.now, clean)
  const autonomy = await getAutonomy()
  const journal = await getJournal()
  if (journal.length) ctx.history = journalForAi(journal)
  const prop = lastProposal(journal, opts.now)
  if (prop) ctx.proposal = { open: prop.open, lines: prop.lines }
  // Chaque état « avant » est copié : l'action pourra être annulée depuis l'historique, même plus tard
  UndoLog.recorder = []
  const focus = (opts.focus ?? []).filter((f) => f.type === 'task' || f.type === 'note' || f.type === 'project' || f.type === 'listItem')
  if (focus.length) ctx.focus = focus
  const objects = focus.filter((f) => f.type !== 'project')
  let result: JarvisResult | null = null
  let fromTrip: JarvisResult | null = null
  let local: Command | null = null
  // V0.25 : un lien dans la phrase est lu (page web, Instagram) ; un PDF joint arrive déjà lu sur l'iPhone
  let attached = opts.attached
  const link = !attached && clean ? findLink(clean) : undefined
  if (link) {
    const ep = await aiEndpoint()
    const page = ep ? await readLink(ep, link) : null
    if (page && wellRead(page)) attached = { kind: 'url', label: pageLabel(page), url: link, text: pageAsContent(page) }
    // V0.26 : lien à analyser ou ranger, mais illisible (Instagram fermé, page privée) : l'IA le sait, elle ne fait pas semblant
    else if (ep && clean.replace(link, '').trim().split(/\s+/).filter(Boolean).length <= 6) {
      attached = { kind: 'url', label: page ? pageLabel(page) : unreadLabel(link), url: link, text: `${page ? pageAsContent(page) : `[Lien : ${link}]`}\n(contenu non lu : ${page ? 'la page ne donne presque rien sans connexion' : 'la page n’a pas pu être lue (privée, bloquée ou hors ligne)'})` }
    }
  }
  // Objet ouvert à l'écran (cité d'office) : une action claire s'applique à lui, sinon la phrase suit le chemin normal
  const soft = objects.length > 0 && objects.every((o) => o.auto)
  const softAny = soft && clean && !attached ? parseFocused(clean, objects, ctx, opts.now) : null
  // V0.56 : « c'est fait mais il manque l'attestation » : une phrase nuancée va d'abord à l'IA, la règle reste en secours
  const aiReady = Boolean(await aiEndpoint())
  const softCmd = softAny && (!aiReady || plainCommand(clean, softAny)) ? softAny : null

  // « Une seule tâche pour cet après-midi, afin de… » : un bloc de temps, sur la tâche citée ou une nouvelle
  const block = clean ? parseBlockRequest(clean, opts.now ?? new Date()) : null
  // « Trouve-moi le site pour faire ça » : sur la tâche citée (ou retrouvée par ses mots), le lien va dans ses détails
  const { asksForSite, findSiteForTask } = await import('./site')
  const siteFor = clean && asksForSite(clean) ? (objects.find((o) => o.type === 'task')?.id ?? (guessTarget(clean, ctx)?.type === 'task' ? guessTarget(clean, ctx)!.id : undefined)) : undefined
  // V0.22 : « résume », « plan d'action », « crée les tâches » sur une note citée ou ouverte
  const { noteIntent } = await import('./notesAi')
  const noteFor = clean ? objects.find((o) => o.type === 'note') : undefined
  const ni = noteFor ? noteIntent(clean) : null
  // V0.52 : sans IA, un PDF daté est quand même exploité : ses dates sont lues sur l'iPhone
  const offline = attached?.kind === 'pdf' && attached.noteId && !(await aiEndpoint()) ? await (await import('./docCommands')).proposalForNote(attached.noteId, opts.now ?? new Date()) : null
  if (offline) result = { ...offline, attached: { kind: 'pdf', label: attached!.label, noteId: attached!.noteId } }
  else if (attached) {
    // Un contenu à exploiter (itinéraire, billet, page, publication) : c'est l'IA qui le lit et propose
    const plan = await tryAi(clean, ctx, opts.now, `${attached.label}\n${attached.text}`)
    // « @contenu » : la note reçoit le texte lu en entier (capture, page), pas un résumé
    if (plan) {
      plan.commands = fillContent(plan.commands, attached.text)
      // V0.81 : le lien collé reste sur l'élément, sans note en double
      if (attached.url) {
        const kept = keepLink(plan.commands, { url: attached.url, contenu: attached.text, said: clean })
        if (kept.length !== plan.commands.length) { plan.lines = undefined; plan.summary = summarize(kept, ctx) }
        plan.commands = kept
      }
    }
    result = plan ? aiOutcome(plan) ?? (plan.commands.length >= 3 || plan.commands.some((c) => c.kind === 'event' || c.kind === 'delete') && plan.commands.length > 1 || autonomy === 'suggest' || plan.confidence < sureFor(autonomy)
      ? { ok: false, ai: true, keepText: false, ...pickOne(plan), message: withExtras(proposalText(plan, 'D’après ce contenu, je propose'), plan) }
      : withPlanText(await executePlan(plan), plan))
      : aiUnreachable ? await queueAsk({ said: text.trim(), at: nowIso(opts.saidAt), focus, source: opts.source })
      : aiStumbled ? stumbled(attached)
      : { ok: false, ai: true, message: (await aiEndpoint()) ? `Je n’ai rien trouvé d’utile à faire avec « ${short(attached.label)} ». Dis-moi ce que tu veux en tirer (événements, tâches, note…).` : 'Il me faut l’IA pour exploiter ce contenu (Réglages › Jarvis)' }
    result.attached = { kind: attached.kind, label: attached.label, ...(attached.url ? { url: attached.url } : {}), ...(attached.noteId ? { noteId: attached.noteId } : {}) }
  }
  // V0.51 : « génère les événements de mon itinéraire » : lu sur l'iPhone, rien n'est inventé
  else if (clean && !(aiReady && asksToCheck(clean)) && (fromTrip = await (await import('./tripCalendar')).tripEventsFromPhrase(clean, opts.now))) result = fromTrip
  // V0.52 : « le bus est à 9h », « c'est payé », « l'échéance est le 12 » : le programme ou le document, sans IA
  else if (clean && !objects.some((o) => !o.auto && o.type === 'task') && (local = await (await import('./docCommands')).localPhrase(clean, ctx, journal, objects, opts.now ?? new Date(), aiReady))) result = local.kind === 'docDates' ? await (await import('./docCommands')).docProposal(local.docId, opts.now ?? new Date()) : await execute(local)
  // V0.49 : un compte rendu dicté : note structurée + tâches + relances, toujours relu avant d'agir s'il y a plus qu'une note
  else if (clean && isDebrief(clean)) result = await runDebrief(clean, ctx, opts)
  else if (noteFor && ni) result = await execute(ni === 'extract' ? { kind: 'extractTasks', noteId: noteFor.id } : { kind: 'noteSynth', noteId: noteFor.id, mode: ni })
  else if (siteFor) result = await findSiteForTask(siteFor)
  else if (block) result = await planBlock(block, objects.filter((o) => o.type === 'task'))
  else if (softCmd) result = await execute(softCmd, opts.saidAt)
  else if (objects.length && !soft && clean) {
    // 1. Une tâche ou une note citée : la phrase parle d'elle, l'intention peut être n'importe où
    const cmd = parseFocused(clean, objects, ctx, opts.now)
    if (cmd && (!aiReady || plainCommand(clean, cmd))) result = await execute(cmd, opts.saidAt)
    else {
      // 2. L'IA, avec les objets cités en évidence ; jamais de nouvelle tâche qui reprend la phrase
      const plan = await tryAi(clean, ctx, opts.now)
      const early = plan ? aiOutcome(plan) : null
      if (plan?.advice) { UndoLog.recorder = null; return adviseNow(text, opts, true) }
      if (early) result = early
      else if (plan && plan.confidence >= sureFor(autonomy) && (autonomy === 'auto' || plan.commands.length < BIG_PLAN)) result = withPlanText(await executePlan(plan, opts.saidAt), plan)
      else if (plan) result = { ok: false, ai: true, keepText: true, ...pickOne(plan) }
      else if (cmd) result = await execute(cmd, opts.saidAt)
      else if (aiUnreachable) result = await queueAsk({ said: text.trim(), at: nowIso(opts.saidAt), focus, source: opts.source })
      else if (aiStumbled) result = stumbled()
      else {
        // 3. Rien de sûr : on demande, la phrase reste dans la barre pour la reformuler
        const name = objects.map((o) => `« ${short(o.label)} »`).join(', ')
        result = { ok: false, keepText: true, message: `Je n’ai pas compris quoi faire avec ${name}. Essaie « supprime », « c’est fait », « reporte à lundi », « urgent », « renomme en … »` }
      }
    }
  } else {
    // V0.23 : « retiens que… » va dans la mémoire de Jarvis (avant la lecture locale, qui en ferait une note)
    const { parseRemember } = await import('./memory')
    const fact = clean ? parseRemember(clean) : null
    let cmd: Command | null = fact ? { kind: 'remember', fact } : clean ? parseCommand(clean, ctx, opts.now) : null
    // Un lien n'a rien à faire dans un titre (lu ou non) : il va dans les détails de la tâche
    if (cmd?.kind === 'task' && link && cmd.title.includes(link)) {
      const title = cmd.title.split(link).join(' ').replace(/\s+/g, ' ').replace(/[\s:,–-]+$/, '').trim()
      cmd = { ...cmd, title: title || 'Ouvrir le lien', details: [cmd.details, link].filter(Boolean).join('\n') }
    }
    // V0.22 : « protège mes matinées de 9h à 11h30 » (deep work), « replanifie », « organise ma journée »
    // V0.75 : « protège mes matinées de 9h à 11h30 » se lisait comme une tâche
    if (cmd?.kind === 'task' && /^(?:prot[èe]ge|bloque)[- ]?(?:moi )?\s*(?:mes|ma|les)\b/i.test(clean) && (await import('./deepwork')).parseDeepWork(clean)) cmd = null
    if (!cmd && clean) {
      const { parseDeepWork } = await import('./deepwork')
      const dw = parseDeepWork(clean)
      if (dw) cmd = { kind: 'deepWork', patch: dw }
      else if (/^(?:mon |le )?digest(?: du (matin|soir))?$|^(?:fais(?:[- ]moi)? )?(?:le |mon )?bilan(?: du jour| du soir| de (?:la )?journ[ée]e)?$/i.test(clean)) {
        const h = (opts.now ?? new Date()).getHours()
        const kind = /matin/i.test(clean) ? 'morning' : /soir|bilan/i.test(clean) ? 'evening' : h >= 15 ? 'evening' : 'morning'
        result = (await runDigest(opts.now ?? new Date(), kind, text.trim())) ?? { ok: true, message: 'Digest prêt dans la conversation' }
      }
      else if (/^(?:briefing|pr[ée]pare(?:[- ]moi)? (?:ma|mon|la|le) (?:prochaine? )?(?:r[ée]union|rdv|rendez-vous|call|point)|qu'?est[- ]ce que je dois savoir pour (?:ma|mon|la|le))/i.test(clean.replace(/[’]/g, "'"))) {
        const b = await meetingBriefing(opts.now ?? new Date())
        const jid = uid()
        result = { ok: true, message: b ? b.text : 'Pas de rendez-vous dans les 24 prochaines heures', journalId: jid }
        await addJournal({ id: jid, at: (opts.now ?? new Date()).toISOString(), said: text.trim(), kind: 'question', reply: result.message, ok: true, source: 'briefing' })
      }
      else if (/^(?:replanifie|re-?planifie|j'?ai (?:un|eu un) impr[ée]vu|d[ée]cale ce qui (?:chevauche|d[ée]borde)|r[èe]gle les conflits)\b/i.test(clean.replace(/[’]/g, "'"))) cmd = { kind: 'replan' }
      else if (/^(?:organise|planifie|cale|time[- ]?block)(?:[- ]moi)? (?:ma|la) (journ[ée]e|matin[ée]e)\b|^cale mes t[âa]ches\b/i.test(clean)) cmd = { kind: 'planDay', day: 'today' }
      else if (/^(?:organise|planifie|pr[ée]pare)(?:[- ]moi)? (?:ma journ[ée]e de )?demain\b/i.test(clean)) cmd = { kind: 'planDay', day: 'tomorrow' }
    }
    // « …, tu peux la supprimer » sans @ : la tâche est retrouvée par ses mots, ou c'est celle que Jarvis vient de toucher
    if (!cmd && clean && soundsLikeCommand(text)) {
      const back = refersBack(clean) && ctx.last && (ctx.last.type === 'task' || ctx.last.type === 'note' || ctx.last.type === 'listItem')
        ? { type: ctx.last.type as Target['type'], id: ctx.last.id, label: ctx.last.title ?? '' } : undefined
      const target = guessTarget(clean, ctx) ?? back
      if (target) { ctx.focus = [target]; cmd = parseFocused(clean, [target], ctx, opts.now) }
    }
    // V0.23.1 : une création de tâche part d'abord à Claude (Haiku), qui comprend mieux les nuances
    // (« assez important », « pour fin de journée ») ; le découpage local reste en secours, hors ligne ou IA coupée.
    // V0.49 : une délégation ou une réponse attendue reconnue reste locale (l'IA en ferait une tâche ordinaire)
    const preferAi = cmd?.kind === 'task' && !cmd.waitingOn
    // V0.56 : un ordre nuancé (condition, exception, raison) aussi : la règle n'en lirait qu'un bout
    const nuanced = Boolean(cmd && aiReady && !plainCommand(clean, cmd))
    if (!result && clean && (!cmd || preferAi || nuanced || looksMulti(clean))) {
      const plan = await tryAi(clean, ctx, opts.now)
      // Pas sûre d'une phrase nuancée : l'IA propose, la règle n'agit pas à sa place
      const rule = nuanced ? null : cmd
      // Plusieurs suppressions décidées par l'IA : on montre avant d'agir (une erreur coûterait cher)
      const risky = plan?.ask ? true : plan && autonomy !== 'auto' ? plan.commands.filter((c) => c.kind === 'delete').length >= 2 : false
      const early = plan ? aiOutcome(plan) : null
      // V0.25 : un gros lot (itinéraire → événements et billets, rangement) se relit d'abord, case par case
      const big = plan && autonomy !== 'auto' && plan.commands.length >= BIG_PLAN
      if (plan?.advice) { UndoLog.recorder = null; return adviseNow(text, opts, true) }
      if (early) result = early
      else if (plan && big) result = { ok: false, ai: true, keepText: false, ...pickOne(plan), message: withExtras(proposalText(plan, 'Je propose'), plan) }
      else if (plan && risky) result = { ok: false, ai: true, keepText: true, ...pickOne(plan), message: withExtras(proposalText(plan, plan.ask ? 'Je propose' : 'À confirmer, avant de supprimer'), plan) }
      else if (plan && plan.confidence >= sureFor(autonomy) && (plan.commands.length > 1 || !cmd || preferAi || nuanced)) result = withPlanText(await executePlan(plan, opts.saidAt), plan)
      else if (plan && autonomy === 'suggest' && !rule) result = { ok: false, ai: true, keepText: true, ...pickOne(plan) }
      else if (plan && !rule && plan.alt?.commands.length) result = { ok: false, ai: true, keepText: true, ...pickOne(plan) }
      else if (plan && !rule) {
        const id = opts.inboxId ?? await captureInbox({ kind: 'text', text: clean })
        await currentDb().inbox.update(id, { autoTried: true, aiPlan: inboxPlan(plan, ctx) })
        result = {
          ok: false, ai: true, message: `${proposalText(plan, 'Pas sûr, je propose')}\n(gardé dans l’Inbox en attendant)`, screen: { kind: 'inbox' }, proposal: id,
          apply: () => applyInboxPlan(id), clarify: { question: 'J’applique ?', options: [OPT_YES, OPT_NO], ...reviewOf(plan) }, pending: [{ summary: plan.summary, commands: plan.commands, inboxId: id }],
        }
      }
    }
    if (result) { /* déjà traité par l'IA */ }
    // V0.91 : un changement de plans ne se devine pas sans l'IA : la demande attend, l'agenda ne bouge pas
    else if (clean && newPlans(clean) && aiUnreachable) result = await queueAsk({ said: text.trim(), at: nowIso(opts.saidAt), source: opts.source })
    else if (clean && newPlans(clean) && aiStumbled) result = stumbled()
    else if (cmd) result = await execute(asProject(cmd, clean, opts.now ?? new Date()), opts.saidAt)
    else if (clean && aiUnreachable && (soundsLikeCommand(text) || looksMulti(clean))) result = await queueAsk({ said: text.trim(), at: nowIso(opts.saidAt), source: opts.source })
    else if (clean && aiStumbled && (soundsLikeCommand(text) || looksMulti(clean) || opts.fallback === 'ask')) result = stumbled()
    else if (clean && soundsLikeCommand(text)) {
      // Une consigne (« tu peux supprimer ») ne devient jamais une tâche : on demande de quoi il s'agit
      result = { ok: false, keepText: true, message: 'Je ne vois pas de quoi tu parles : donne-moi un mot de son titre (ex. « supprime la tâche bateau »)' }
    } else if (clean && opts.fallback === 'ask' && stripTaskOrder(clean) !== clean.trim()) {
      // V0.24 : « crée une tâche … » dit clairement ce qu'il faut faire, même sans IA
      result = await execute(parseTask(clean, ctx, opts.now) ?? { kind: 'task', title: stripTaskOrder(clean), tags: [] })
    } else if (clean && opts.fallback === 'ask') {
      // V0.23 : dans la conversation, une phrase floue n'est jamais une tâche d'office, on demande
      result = { ok: false, keepText: false, message: `Je ne suis pas sûr de ce que tu veux avec « ${short(clean)} ».`, clarify: { question: 'C’est une tâche à créer ?', options: [OPT_MAKE_TASK, OPT_ANSWER, OPT_NO] } }
    } else if (clean && opts.fallback === 'task') {
      // Barre « Nouvelle tâche » du Cockpit : une phrase sans commande reste une tâche simple
      result = await execute(asProject(parseTask(clean, ctx, opts.now) ?? { kind: 'task', title: clean[0].toUpperCase() + clean.slice(1), tags: [] }, clean, opts.now ?? new Date()))
    } else if (opts.keepIfMissed !== false && clean) {
      const id = await captureInbox({ kind: 'text', text: clean })
      result = { ok: false, message: 'Pas compris : je l’ai mis dans l’Inbox', undo: async () => { await currentDb().inbox.delete(id) }, screen: { kind: 'inbox' } }
    } else result = { ok: false, message: 'Pas compris' }
  }
  const snapshots = UndoLog.recorder ?? []
  UndoLog.recorder = null
  await captureAfter(snapshots)
  await learnFrom(clean, ctx, result, opts.now)
  watchUndo(clean, result)
  if (clean && !result.journalId) {
    const id = uid()
    result.journalId = id
    await addJournal({
      id, at: (opts.now ?? new Date()).toISOString(), said: text.trim(), kind: 'command', reply: result.message, ok: result.ok,
      ...(result.ai ? { ai: true } : {}), ...(focus.length ? { focus } : {}), ...(result.touched ? { touched: result.touched } : {}),
      ...(result.ok && snapshots.length ? { snapshots } : {}), source: opts.source ?? 'app',
      ...(result.clarify ? { clarify: result.clarify } : {}),
      ...(result.ok && (result.kinds?.length || result.command) ? { kinds: result.kinds?.length ? result.kinds : [result.command!.kind] } : {}),
      ...(result.ok && result.parts ? { parts: result.parts } : {}),
      ...(result.pending?.length ? { pending: result.pending } : {}),
      ...(result.attached ? { attached: result.attached } : {}),
      ...(result.warning ? { warning: result.warning } : {}),
    })
    // Proposition en attente : « ok » ou un bouton l'appliquera (une seule à la fois, la plus récente)
    if (result.pending?.length) {
      // V0.26 : une proposition affinée remplace la précédente (plus de double liste à cocher)
      if (prop?.open && prop.id !== id) {
        const old = journal.find((x) => x.id === prop.id)
        if (old?.clarify) await patchJournal(prop.id, { clarify: { ...old.clarify, answered: 'Remplacée par la version suivante' } })
      }
      await setMeta('jarvisPending', { journalId: id, plans: result.pending, at: nowIso() })
      // Appliqué depuis le bandeau : la question est close, un « ok » plus tard ne la rejoue pas
      const close = async (label: string) => { await setMeta('jarvisPending', null); if (result!.clarify) await patchJournal(id, { clarify: { ...result!.clarify, answered: label } }) }
      const a = result.apply
      if (a) result.apply = async () => { await close(OPT_YES); return a() }
      if (result.choices) result.choices = result.choices.map((c) => ({ ...c, apply: async () => { await close(c.label); return c.apply() } }))
    }
    // Annuler depuis le bandeau : l'historique le note aussi
    const u = result.undo
    if (u) result.undo = async () => { await u(); await patchJournal(id, { undoneAt: nowIso() }) }
  }
  await rememberLast(clean, result, opts.now)
  await logJarvis(clean, opts.source ?? 'app', result)
  return result
}

const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const words = (x: string) => new Set(x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 4))

/** Pose un bloc de temps : la tâche citée (si la phrase parle d'elle, ou « une seule tâche ») ou une nouvelle. */
async function planBlock(b: BlockRequest, cited: Target[]): Promise<JarvisResult> {
  const db = currentDb()
  const minutes = Math.round((b.end.getTime() - b.start.getTime()) / 60_000)
  const when = `${b.label} (${hm(b.start)}–${hm(b.end)})`
  const content = b.title ? essentialTitle(b.title) || b.title : ''
  const live = (await Promise.all(cited.map((c) => db.tasks.get(c.id)))).filter((t): t is NonNullable<typeof t> => Boolean(t && !t.deletedAt && t.status !== 'done'))
  const bw = words(content)
  let target = live.find((t) => !content || b.single || [...words(t.title)].some((w) => bw.has(w)))
  // Rien de cité, mais la tâche existe déjà (« réserver le bateau ») : on la cale au lieu d'en faire un doublon
  if (!target && !cited.length && content) {
    const open = await db.tasks.filter((t) => !t.deletedAt && t.status !== 'done' && t.kind === 'task').toArray()
    target = open.find((t) => { const tw = words(t.title); return tw.size >= 2 && [...tw].every((w) => bw.has(w)) })
  }
  const undos: Undo[] = []
  if (target) {
    // Le titre garde ce que la phrase ajoute (« et l'hébergement pour la prochaine île »)
    const title = content && ![...bw].every((w) => words(target.title).has(w)) ? content : target.title
    undos.push(await updateTask(target.id, { title, dueAt: b.start.toISOString(), timed: true, durationMin: minutes, ...(target.status === 'drift' ? { status: 'active' as const } : {}) }))
    // « Une seule tâche » : les autres tâches citées sont regroupées dans celle-ci
    const merged = b.single ? live.filter((t) => t.id !== target.id) : []
    for (const t of merged) undos.push(await deleteTask(t.id))
    const also = merged.length ? ` J’ai regroupé ${merged.map((t) => `« ${short(t.title)} »`).join(', ')} dedans.` : ''
    return {
      ok: true, message: `Compris : ${b.single ? `une seule tâche ${when}, « ${title} »` : `« ${title} » ${when}`}. C’est calé.${also}`,
      undo: async () => { for (const u of [...undos].reverse()) await u() }, screen: { kind: 'task', id: target.id },
      touched: { type: 'task', id: target.id, title, created: false },
    }
  }
  const title = content || 'Bloc de travail'
  const log = new UndoLog()
  const id = await createTask({ title, dueAt: b.start.toISOString(), tags: [] }, log)
  await currentDb().tasks.update(id, { timed: true, durationMin: minutes })
  return {
    ok: true, message: `Compris : une tâche ${when}, « ${title} ». C’est calé.`,
    undo: () => log.undo(), screen: { kind: 'task', id }, touched: { type: 'task', id, title, created: true },
  }
}

/** V0.26 : un doute ou une incohérence relevés par l'IA = jamais appliqué en silence, gardé dans l'Inbox avec l'alerte. */
export const held = (plan: AiPlan): boolean => !!plan.warning || !!plan.doubts?.length
export const heldText = (plan: AiPlan): string => [plan.warning ? `\n⚠️ ${plan.warning}` : '', ...(plan.doubts ?? []).map((d) => `\n– ${d}`)].join('')
/** V1.01 : la liste visée garde son nom : si sa création est annulée avant ton accord, la proposition la recrée. */
const withMade = (cmds: Command[], ctx?: Ctx): Command[] => cmds.map((c) => {
  const l = c.kind === 'listAdd' && c.listId && !c.made ? ctx?.lists.find((x) => x.id === c.listId) : undefined
  return l ? { ...c, made: { name: l.name, ...(l.projectId ? { projectId: l.projectId } : {}) } } as Command : c
})
export const inboxPlan = (plan: AiPlan, ctx?: Ctx): NonNullable<InboxItem['aiPlan']> => ({
  commands: withMade(plan.commands, ctx), summary: plan.summary, confidence: plan.confidence,
  ...(plan.lines && plan.lines.length > 1 ? { lines: plan.lines } : {}), ...(plan.say ? { say: plan.say } : {}),
  ...(plan.warning ? { warning: plan.warning } : {}), ...(plan.doubts?.length ? { doubts: plan.doubts } : {}),
  changes: describeChanges(plan, ctx),
  ...(plan.fiche ? { fiche: plan.fiche, first: plan.choices ? '' : destOf(plan.commands, ctx ?? { lists: [], projects: [] }) } : {}),
  ...(plan.choices ? { choice: 0, choices: plan.choices.map((c) => ({ ...c, commands: withMade(c.commands as Command[], ctx), changes: describeChanges({ commands: c.commands as Command[], lines: c.lines, summary: c.summary }, ctx) })) } : {}),
})

/**
 * V0.26 : ce que tu as validé (revue cochée, « ok », bouton) ne repasse pas par « à confirmer » :
 * les événements partent directement vers le Calendrier de l'iPhone.
 */
export function validated(cmds: Command[]): Command[] {
  return cmds.map((c) => (c.kind === 'event' || c.kind === 'mail' ? { ...c, confirmed: true } : c))
}

/** À partir de 4 actions d'un coup, Jarvis montre la liste à cocher avant d'agir (sauf en mode Autonome). */
/** V0.50 : pose dans l'agenda les séances qui manquent cette semaine (tâches reliées au suivi : cochées = +1). Un seul Annuler. */
export async function placeHabit(resolutionId: string, minutes = 60, now: Date = new Date()): Promise<JarvisResult> {
  const db = currentDb()
  const r = await db.resolutions.get(resolutionId)
  if (!r) return { ok: false, message: 'Suivi introuvable' }
  if (r.goal?.per !== 'week') return { ok: false, message: `« ${r.name} » n’a pas d’objectif par semaine. Donne-lui en un (« objectif ${r.name.toLowerCase()} 3 fois par semaine »), puis je place les séances.` }
  const [entries, tasks] = await Promise.all([entriesHere(r.id), db.tasks.filter((t) => !t.deletedAt).toArray()])
  const { habitSlots, missingThisWeek } = await import('../life/habits')
  const left = missingThisWeek(r, entries, tasks, now)
  if (!left) return { ok: true, message: `${r.name} : rien à placer, l’objectif de la semaine est atteint ou déjà prévu` }
  const { agendaEvents } = await import('../calendar')
  const D = await import('./deepwork')
  const conf = await D.getDeepWork()
  const deep = [0, 1, 2, 3, 4, 5, 6].map((i) => D.deepWindow(conf, new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))).filter((w): w is { start: Date; end: Date } => Boolean(w))
  const slots = habitSlots({ tasks, events: await agendaEvents(), entries, resolutionId: r.id, deep }, now, left, minutes)
  if (!slots.length) return { ok: false, message: `Pas de créneau libre d’ici dimanche pour ${r.name.toLowerCase()} (${left} séance${left > 1 ? 's' : ''} à caser)` }
  const log = new UndoLog()
  for (const s of slots) {
    const id = await createTask({ title: `Séance : ${r.name}`, dueAt: s.start.toISOString(), importance: 1, urgency: 1 }, log)
    await db.tasks.update(id, { timed: true, durationMin: minutes, resolutionId: r.id })
  }
  const fmt = (d: Date) => d.toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '') + ` ${d.getHours()}h${d.getMinutes() ? String(d.getMinutes()).padStart(2, '0') : ''}`
  return { ok: true, message: `${r.name} : ${slots.length} séance${slots.length > 1 ? 's' : ''} placée${slots.length > 1 ? 's' : ''} (${slots.map((s) => fmt(s.start)).join(', ')})${slots.length < left ? ` · pas de place pour ${left - slots.length}` : ''}`, undo: () => log.undo() }
}

/** V0.49 : compte rendu après réunion. L'IA en tire note, tâches et relances ; sans IA, la dictée devient la note. */
async function runDebrief(clean: string, ctx: Ctx, opts: RunOpts): Promise<JarvisResult> {
  const now = opts.now ?? new Date()
  const plan = await tryAi(clean, ctx, now)
  if (plan) {
    const early = aiOutcome(plan)
    if (early) return early
    // La note du CR, même si l'IA l'a oubliée
    if (!plan.commands.some((c) => c.kind === 'note' || c.kind === 'noteEdit')) {
      const n = localDebriefNote(clean, now)
      plan.commands.unshift({ kind: 'note', title: n.title, body: n.body, tags: ['cr'] })
    }
    if (plan.commands.length === 1) return withPlanText(await executePlan(plan), plan)
    return { ok: false, ai: true, keepText: false, ...pickOne(plan), message: withExtras(proposalText(plan, 'Compte rendu : je propose'), plan) }
  }
  const n = localDebriefNote(clean, now)
  const r = await execute({ kind: 'note', title: n.title, body: n.body, tags: ['cr'] })
  return { ...r, message: `${r.message}${aiUnreachable ? ' · hors ligne : tâches et relances à tirer plus tard (« crée les tâches » dans la note)' : ''}` }
}

const BIG_PLAN = 4
export const OPT_FIX = 'Corriger comme proposé'
export const OPT_KEEP = 'Garder ma demande'

/** « À vérifier : … » : les doutes de l'IA, à la suite du message. */
function withExtras(message: string, plan: Pick<AiPlan, 'doubts'>): string {
  return plan.doubts?.length ? `${message}\nÀ vérifier :\n${plan.doubts.map((d) => `– ${d}`).join('\n')}` : message
}

/** Une action appliquée : la réponse de Jarvis (s'il en a une) d'abord, ses doutes ensuite. */
function withPlanText(r: JarvisResult, plan: AiPlan): JarvisResult {
  if (!r.ok) return r
  const msg = r.message.replace(/^Jarvis IA · /, '')
  return { ...r, message: withExtras(plan.say ? `${plan.say}\n${msg}` : r.message, plan) }
}

/**
 * V0.25 : ce que Jarvis répond avant toute action.
 * - une incohérence relevée : rien n'est appliqué, la correction et la demande telle quelle sont proposées ;
 * - une simple réponse (question, information) : elle s'affiche, sans rien créer.
 * null : un plan ordinaire, à appliquer ou proposer comme avant.
 */
export function aiOutcome(plan: AiPlan): JarvisResult | null {
  // V0.51 : une question n'est pas une action à valider. Seule, elle est posée avec ses vraies réponses ;
  // mêlée à d'autres actions, elle devient un point à vérifier.
  const asks = plan.commands.filter((c): c is Extract<Command, { kind: 'ask' }> => c.kind === 'ask')
  if (asks.length && asks.length === plan.commands.length) {
    const { question, options } = asks[0]
    const message = [plan.warning ? `⚠️ ${plan.warning}` : '', plan.say ?? '', question].filter(Boolean).join('\n')
    return { ok: false, ai: true, keepText: false, ...(plan.warning ? { warning: plan.warning } : {}), message: withExtras(message, plan), clarify: { question, options }, command: asks[0] }
  }
  if (asks.length) {
    const keep = plan.commands.map((c) => c.kind !== 'ask')
    if (plan.lines?.length === plan.commands.length) plan.lines = plan.lines.filter((_, i) => keep[i])
    plan.commands = plan.commands.filter((_, i) => keep[i])
    plan.doubts = [...(plan.doubts ?? []), ...asks.map((a) => a.question)]
    if (plan.lines?.length) plan.summary = plan.lines.join(' · ')
  }
  if (plan.warning) {
    const lead = `⚠️ ${plan.warning}`
    if (!plan.commands.length) return { ok: true, ai: true, warning: plan.warning, message: withExtras(plan.say ? `${lead}\n${plan.say}` : lead, plan) }
    const alt = plan.alt
    if (alt?.commands.length) {
      const pend = (p: AiPlan): PendingPlan => ({ summary: p.summary, commands: p.commands })
      return {
        ok: false, ai: true, keepText: false, warning: plan.warning,
        message: withExtras(`${lead}\n\n${proposalText(plan, 'Je propose plutôt')}\nOu, telle quelle : ${alt.summary}.`, plan),
        apply: () => executePlan(plan),
        choices: [{ label: OPT_FIX, apply: () => executePlan(plan) }, { label: OPT_KEEP, apply: () => executePlan(alt) }],
        clarify: { question: 'Je fais quoi ?', options: [OPT_FIX, OPT_KEEP, 'Aucune'] }, pending: [pend(plan), pend(alt)],
      }
    }
    return { ok: false, ai: true, keepText: false, warning: plan.warning, ...pickOne(plan), message: withExtras(`${lead}\n\n${proposalText(plan, 'Je propose')}`, plan) }
  }
  if (!plan.commands.length) return { ok: true, ai: true, message: withExtras(plan.say ?? 'Rien à faire', plan) }
  return null
}

/** Une proposition, ou deux lectures au choix quand l'IA en donne une seconde : une action par ligne, puis la question. */
function pickOne(plan: AiPlan, inboxId?: string): Pick<JarvisResult, 'message' | 'apply' | 'choices' | 'clarify' | 'pending'> {
  const alt = plan.alt
  // V0.91 : ton toucher vaut accord : un e-mail à trier ne redemande pas
  const agreed = (p: AiPlan) => executePlan({ ...p, commands: p.commands.map((c) => (c.kind === 'mail' ? { ...c, confirmed: true } : c)) })
  const pend = (p: AiPlan): PendingPlan => ({ summary: p.summary, commands: p.commands, ...(inboxId ? { inboxId } : {}) })
  if (!alt?.commands.length || alt.summary === plan.summary) {
    return {
      message: proposalText(plan, 'Je propose'), apply: () => agreed(plan),
      clarify: { question: 'J’applique ?', options: [OPT_YES, OPT_NO], ...reviewOf(plan) }, pending: [pend(plan)],
    }
  }
  return {
    message: `J’hésite entre deux lectures :\n1. ${plan.summary}\n2. ${alt.summary}`,
    apply: () => agreed(plan),
    choices: [{ label: plan.summary, apply: () => agreed(plan) }, { label: alt.summary, apply: () => agreed(alt) }],
    clarify: { question: 'Laquelle ?', options: [short(plan.summary, 60), short(alt.summary, 60), 'Aucune'] }, pending: [pend(plan), pend(alt)],
  }
}

/** Écran de revue (V0.23) : à partir de 2 actions, chacune se coche ou se décoche avant d'appliquer. */
function reviewOf(plan: Pick<AiPlan, 'lines' | 'commands'>): { review?: string[] } {
  return plan.commands.length >= 2 && plan.lines?.length === plan.commands.length ? { review: plan.lines } : {}
}

/** « Je propose 3 changements :\n• …\n• … » : lisible d'un coup d'œil, même quand il y en a beaucoup. */
export function proposalText(plan: Pick<AiPlan, 'summary' | 'lines' | 'commands'>, lead: string): string {
  const lines = plan.lines?.length ? plan.lines : [plan.summary]
  if (lines.length === 1) return `${lead} : ${lines[0]}.`
  const shown = lines.slice(0, 8)
  return `${lead} ${lines.length} changements :\n${shown.map((l) => `• ${l}`).join('\n')}${lines.length > shown.length ? `\n… et ${lines.length - shown.length} autres` : ''}`
}

export const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s)

// ─── V0.18 : Jarvis apprend de tes corrections ───────────────────────────────

const LESSONS_MAX = 30
/** Annuler juste après une action, puis redemander autrement (5 min) : c'est une leçon. */
const UNDO_WINDOW_MIN = 5

export async function getLessons(): Promise<Lesson[]> {
  return (await getMeta<Lesson[]>('jarvisLessons')) ?? []
}
export async function saveLesson(l: Lesson): Promise<void> {
  const all = (await getLessons()).filter((x) => x.said !== l.said)
  await setMeta('jarvisLessons', [l, ...all].slice(0, LESSONS_MAX))
}
export async function forgetLesson(at: string): Promise<void> {
  await setMeta('jarvisLessons', (await getLessons()).filter((x) => x.at !== at))
}

/** Le bouton Annuler d'une action de Jarvis note ce qui a été défait, pour apprendre de la phrase suivante. */
function watchUndo(text: string, r: JarvisResult) {
  if (!r.ok || !r.undo || !text) return
  const undo = r.undo
  const wrong = r.message.replace(/^Jarvis IA · /, '')
  r.undo = async () => {
    await undo()
    await setMeta('jarvisUndone', { text, wrong, at: nowIso() })
  }
}

async function learnFrom(text: string, ctx: Ctx, r: JarvisResult, now: Date = new Date()) {
  if (!r.ok || !text) return
  const right = r.message.replace(/^Jarvis IA · /, '')
  // « non, je voulais… » juste après une action : la phrase d'origine, l'erreur, la bonne action
  const corr = stripCorrection(text)
  if (corr.found && corr.rest && ctx.last) {
    await saveLesson({ said: ctx.last.text, wrong: ctx.last.title ? `${ctx.last.created ? 'créer' : 'modifier'} « ${ctx.last.title} »` : 'autre chose', right, at: now.toISOString() })
    return
  }
  const undone = await getMeta<{ text: string; wrong: string; at: string } | null>('jarvisUndone')
  if (undone && now.getTime() - new Date(undone.at).getTime() < UNDO_WINDOW_MIN * 60_000 && undone.text !== text) {
    await saveLesson({ said: undone.text, wrong: undone.wrong, right, at: now.toISOString() })
    await setMeta('jarvisUndone', null)
  }
}

/** Exécute les commandes Siri en attente et les annonce à l'interface (toast). */
let announced: JarvisResult[] = []
export async function runPendingAndAnnounce(): Promise<void> {
  const results = await runPendingJarvisInbox()
  if (!results.length) return
  announced.push(...results)
  window.dispatchEvent(new Event('jarvis:results'))
}
/** Annonce des résultats faits hors d'une action de l'utilisateur (rangement au démarrage…). */
export function announce(results: JarvisResult[]): void {
  if (!results.length) return
  announced.push(...results)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jarvis:results'))
}
/** L'interface récupère les résultats à annoncer (même ceux arrivés avant son montage). */
export function takeAnnounced(): JarvisResult[] {
  const r = announced
  announced = []
  return r
}

/**
 * Replanifie maintenant (V0.22) : les tâches calées qui chevauchent un rendez-vous ou dont le créneau est passé
 * glissent au prochain trou libre (ou à demain). Un seul Annuler pour tout.
 */
export async function replanNow(now: Date = new Date()): Promise<JarvisResult> {
  const db = currentDb()
  const { replanConflicts } = await import('../rules/plan')
  const { agendaEvents } = await import('../calendar')
  const { rhythmOpts } = await import('../rhythm')
  const moves = replanConflicts(await db.tasks.toArray(), await agendaEvents(), now, await rhythmOpts(now))
  if (!moves.length) return { ok: true, message: 'Rien ne chevauche : ta journée tient' }
  const log = new UndoLog()
  for (const m of moves) {
    await log.track(db.tasks, m.taskId)
    await db.tasks.update(m.taskId, m.tomorrow ? { dueAt: m.to.toISOString(), timed: false, updatedAt: nowIso() } : { dueAt: m.to.toISOString(), timed: true, durationMin: m.minutes, updatedAt: nowIso() })
  }
  const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`
  return { ok: true, message: `Replanifié : ${moves.map((m) => `${m.title} → ${m.tomorrow ? 'demain' : hm(m.to)}${m.why === 'passé' ? ' (créneau passé)' : ''}`).join(' · ')}`, undo: () => log.undo() }
}

/**
 * Imprévu (V0.22) : à chaque passage, si des tâches calées chevauchent un rendez-vous ou ont laissé passer leur créneau,
 * Jarvis replanifie seul (Autonome) ou le propose une fois dans sa conversation.
 */
export async function watchConflicts(now: Date = new Date()): Promise<JarvisResult | null> {
  const { conflictMoves, movesKey, replanReply } = await import('./asks')
  const moves = await conflictMoves(now)
  if (!moves.length) return null
  const key = movesKey(moves)
  if ((await getMeta<string>('replanAsked')) === key) return null
  await setMeta('replanAsked', key)
  const autonomy = await getAutonomy()
  const id = uid()
  if (autonomy === 'auto') {
    const r = await replanNow(now)
    await addJournal({ id, at: now.toISOString(), said: 'Imprévu dans la journée', kind: 'command', reply: r.message, ok: r.ok, source: 'replan' })
    return { ...r, journalId: id, chat: 'Voir' }
  }
  const reply = replanReply(moves)
  await addJournal({ id, at: now.toISOString(), said: 'Imprévu dans la journée', kind: 'question', reply, ok: true, source: 'replan', clarify: { question: 'Je décale ?', options: ['Décaler', 'Laisser'] } })
  return { ok: true, message: moves.length === 1 ? `« ${moves[0].title} » ne tient plus : je la décale ?` : `${moves.length} tâches ne tiennent plus : je les décale ?`, journalId: id, chat: 'Répondre' }
}

/**
 * Autopilote (V0.42) : à la première ouverture de la journée (6 h à 14 h), Jarvis prépare le plan du jour avec ton
 * rythme (marge autour des rendez-vous, durées corrigées, meilleures heures). En Autonome, il le pose (avec Annuler) ;
 * sinon il le propose une fois dans sa conversation. Réglages › Journée et tâches pour l'arrêter.
 */
export async function watchDayPlan(now: Date = new Date()): Promise<JarvisResult | null> {
  if ((await getMeta<boolean>('autoplan')) === false) return null
  if (now.getHours() < 6 || now.getHours() >= 14) return null
  const today = now.toDateString()
  if ((await getMeta<string>('autoplanDay')) === today) return null
  const db = currentDb()
  const { planDay } = await import('../rules/plan')
  const { agendaEvents } = await import('../calendar')
  const D = await import('./deepwork')
  const plan = planDay(await db.tasks.toArray(), now, await D.planOpts(await agendaEvents()))
  // Rien à caler (ou une seule chose) : on ne dérange pas, on réessaiera demain
  if (plan.blocks.length < 2) return null
  await setMeta('autoplanDay', today)
  const lines = (await import('./asks')).blockLines(plan.blocks)
  const id = uid()
  if ((await getAutonomy()) === 'auto') {
    const { applyDayPlan } = await import('./answer')
    const r = await applyDayPlan(plan)
    const message = `Journée calée : ${lines}`
    await addJournal({ id, at: now.toISOString(), said: 'Plan du jour', kind: 'command', reply: message, ok: r.ok, source: 'autoplan' })
    return { ...r, message, journalId: id, chat: 'Voir' }
  }
  await setMeta('autoplanBlocks', plan.blocks.map((b) => ({ ...b, start: b.start.toISOString(), end: b.end.toISOString() })))
  await addJournal({ id, at: now.toISOString(), said: 'Plan du jour', kind: 'question', reply: `Je te propose : ${lines}.`, ok: true, source: 'autoplan', clarify: { question: 'Je cale ta journée ?', options: ['Caler', 'Laisser'] } })
  return { ok: true, message: `Plan du jour prêt (${plan.blocks.length} blocs) : je le cale ?`, journalId: id, chat: 'Répondre' }
}

/** Réponse au plan proposé : les blocs gardés au moment de la proposition, s'ils sont encore à venir. */
async function applyProposedPlan(now: Date): Promise<JarvisResult> {
  const saved = (await getMeta<Array<{ taskId: string; title: string; start: string; end: string; minutes: number; why: string }>>('autoplanBlocks')) ?? []
  const { stillOpen } = await import('./asks')
  const open = await stillOpen(saved.map((b) => b.taskId))
  const blocks = saved.filter((b) => new Date(b.start) > now && open.has(b.taskId)).map((b) => ({ ...b, start: new Date(b.start), end: new Date(b.end) }))
  if (!blocks.length) return { ok: true, message: 'Ces créneaux sont passés : demande « organise ma journée » pour un plan à jour' }
  const { applyDayPlan } = await import('./answer')
  return applyDayPlan({ blocks })
}

/** Briefing du prochain rendez-vous (V0.22), ou null s'il n'y en a pas dans les 24 h. */
export async function meetingBriefing(now: Date = new Date(), withinMin = 24 * 60) {
  const db = currentDb()
  const B = await import('./briefing')
  const { knownEvents } = await import('../calendar')
  const ev = B.nextMeeting(await knownEvents(), now, withinMin)
  if (!ev) return null
  const { loadGraph } = await import('../network')
  const [g, tasks, notes] = await Promise.all([loadGraph(now), db.tasks.toArray(), db.notes.toArray()])
  return B.buildBriefing(ev, g, { tasks, notes }, now)
}

/** Une heure avant un rendez-vous, son briefing arrive dans la conversation (une fois). */
export async function watchMeetings(now: Date = new Date()): Promise<JarvisResult | null> {
  const b = await meetingBriefing(now, 75)
  if (!b || b.minutesUntil < 0) return null
  const seen = (await getMeta<string[]>('briefed')) ?? []
  const key = `${b.event.id}@${b.event.start}`
  if (seen.includes(key)) return null
  await setMeta('briefed', [...seen, key].slice(-40))
  const id = uid()
  await addJournal({ id, at: now.toISOString(), said: `Avant « ${b.event.title} »`, kind: 'question', reply: `Briefing : ${b.text}`, ok: true, source: 'briefing' })
  return { ok: true, message: `Briefing prêt pour « ${b.event.title} »`, journalId: id, chat: 'Voir' }
}

/** Digest du matin ou du soir (V0.22), une fois par jour chacun ; `force` pour « Jarvis, mon digest ». */
export async function runDigest(now: Date = new Date(), force?: 'morning' | 'evening', said?: string): Promise<JarvisResult | null> {
  const D = await import('./digest')
  const last = (await getMeta<{ morning?: string; evening?: string }>('digestDone')) ?? {}
  const kind = force ?? D.dueDigest(now, last)
  if (!kind) return null
  const db = currentDb()
  const { knownEvents } = await import('../calendar')
  const [tasks, resolutions, entries, events] = await Promise.all([db.tasks.toArray(), db.resolutions.toArray(), entriesHere(), knownEvents()])
  const d = kind === 'morning' ? D.morningDigest({ tasks, events, resolutions, entries }, now) : D.eveningDigest({ tasks, events, resolutions, entries }, now)
  await setMeta('digestDone', { ...last, [kind]: now.toDateString() })
  await setMeta('digestLeft', d.leftIds)
  const id = uid()
  await addJournal({ id, at: now.toISOString(), said: said || (kind === 'morning' ? 'Digest du matin' : 'Digest du soir'), kind: 'question', reply: d.text, ok: true, source: 'digest', clarify: { question: 'On fait quoi ?', options: d.options } })
  return { ok: true, message: d.text, journalId: id, chat: 'Voir' }
}

/** Réponse à un choix du digest. */
export async function answerDigest(option: string): Promise<JarvisResult> {
  const D = await import('./digest')
  if (option === D.OPT_POSTPONE) {
    const ids = (await getMeta<string[]>('digestLeft')) ?? []
    const { snoozeMany } = await import('../actions')
    const live = (await currentDb().tasks.bulkGet(ids)).filter((t) => t && !t.deletedAt && t.status === 'active').map((t) => t!.id)
    if (!live.length) return { ok: true, message: 'Plus rien à reporter' }
    const r = await snoozeMany(live, 'tomorrow')
    return { ok: true, message: `${r.count} tâche${r.count > 1 ? 's' : ''} reportée${r.count > 1 ? 's' : ''} à demain`, undo: r.undo }
  }
  return runJarvis(option === D.OPT_PLAN_TOMORROW ? 'organise demain' : 'organise ma journée', { source: 'auto', keepIfMissed: false })
}

export interface MeaningHit { type: string; id: string; label: string; why: string; page?: number }

/**
 * Recherche par le sens (V0.22) : mots et liens du réseau (sans IA), puis, si l'IA est là,
 * mots voisins (synonymes, domaine) et tri des candidats par l'IA, qui garde ce qui répond vraiment.
 */
export async function searchByMeaning(q: string, opts: { ai?: boolean; fetchImpl?: typeof fetch } = {}): Promise<{ hits: MeaningHit[]; ai: boolean }> {
  const query = q.trim()
  if (query.length < 2) return { hits: [], ai: false }
  const D = await import('../docIndex')
  // V0.72 : les passages des documents d'abord ; la phrase ne sort de l'iPhone que si tu le demandes
  const inDocs = (await D.searchPassages(query, { k: 5, sense: opts.ai }).catch(() => [])).map((p): MeaningHit => ({ type: 'doc', id: p.docId, label: p.title, why: `${p.page ? `page ${p.page} : ` : ''}${D.excerptOf(p.text, query)}`, ...(p.page ? { page: p.page } : {}) }))
  const { loadGraph } = await import('../network')
  const { retrieve } = await import('../rules/graph')
  const g = await loadGraph()
  const ep = opts.ai ? await aiEndpoint() : null
  const N = await import('./notesAi')
  let words: string[] = []
  if (ep) { words = await N.expandQuery(ep, query, opts.fetchImpl); await bumpAiCount() }
  const seen = new Map<string, { node: { type: string; id: string; label: string; text: string }; score: number }>()
  for (const r of [...retrieve(g, query, 20), ...(words.length ? retrieve(g, `${query} ${words.join(' ')}`, 25) : [])]) {
    const cur = seen.get(r.node.key)
    if (!cur || cur.score < r.score) seen.set(r.node.key, r)
  }
  const ranked = [...seen.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 25)
  const local = ranked.slice(0, 10).map(([, r]) => ({ type: r.node.type, id: r.node.id, label: r.node.label, why: 'mots et liens proches' }))
  if (!ep) return { hits: [...inDocs, ...local], ai: false }
  const { notes: lockedNotes } = await (await import('../docLock')).aiBlocked()
  const cands = ranked.map(([key, r]) => ({ key, type: r.node.type, id: r.node.id, label: r.node.label, snippet: lockedNotes.has(r.node.id) ? '' : r.node.text }))
  const best = await N.rankCandidates(ep, query, cands, opts.fetchImpl)
  await bumpAiCount()
  if (!best) return { hits: [...inDocs, ...local], ai: false }
  return { hits: [...inDocs, ...best.map((c) => ({ type: c.type, id: c.id, label: c.label, why: c.why }))], ai: true }
}

/** Briefing d'un rendez-vous précis (V0.22) : ce qui s'y rattache dans tes notes et tâches. */
export async function briefingFor(eventId: string, now: Date = new Date()) {
  const db = currentDb()
  const { knownEvents } = await import('../calendar')
  const ev = (await knownEvents()).find((e) => e.id === eventId)
  if (!ev) return null
  const B = await import('./briefing')
  const { loadGraph } = await import('../network')
  const [g, tasks, notes] = await Promise.all([loadGraph(now), db.tasks.toArray(), db.notes.toArray()])
  return B.buildBriefing(ev, g, { tasks, notes }, now)
}

// Inbox (rangement des captures, partages, photos, e-mails) : voir ./inbox
export { applyInboxPlan, withDeps, autoFileEnabled, runPendingJarvisInbox, transcribePendingAudio, readPendingPhotos } from './inbox'
import { applyInboxPlan, runPendingJarvisInbox, withDeps } from './inbox'
