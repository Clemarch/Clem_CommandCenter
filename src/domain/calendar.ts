/**
 * Capture d'événements (V0.14) : un billet, une invitation, une capture, un e-mail partagé ou une
 * phrase dite à Jarvis devient un événement du Calendrier de l'iPhone.
 *
 * - Le Cockpit garde les événements à créer dans meta « calOut » (brouillons) et les dépose dans le
 *   casier « to-calendar » de la boîte aux lettres (toujours la liste complète des opérations en attente).
 * - Le script Scriptable « Cockpit Sync » les crée (ou les modifie, ou les retire) dans le bon calendrier,
 *   puis renvoie dans to-cockpit un dépôt « COCKPIT-CALS/1 » : la liste des calendriers modifiables
 *   et le résultat de chaque opération.
 * - Le calendrier est choisi ainsi : celui que la phrase nomme, sinon le calendrier partagé si la phrase
 *   parle de la personne avec qui il est partagé ou de « nous », sinon le calendrier par défaut (réglable).
 * - Pour un vol ou un train, des tâches utiles sont ajoutées (enregistrement la veille, départ).
 */
import { giftPerson, mentions } from './rules/people'
import { withProgram, type ProgramTrip } from './program'
import { nowIso, uid } from '../lib/ids'
import { stripAccents } from '../lib/text'
import { createTask, currentDb, deleteTask, getMeta, setMeta, updateTask } from './actions'
import type { CalEvent } from './rules/dashboard'
import type { Task } from '../db/types'
import { taskHasClock } from './rules/clock'
import { recordCalendar, type Undo } from './actions/undo'

export interface CalInfo { id: string; title: string; color?: string; isDefault?: boolean }

export type DraftStatus = 'draft' | 'pending' | 'added' | 'remove' | 'removed' | 'error'

export interface CalDraft {
  id: string
  title: string
  start: string
  end: string
  allDay?: boolean
  location?: string
  notes?: string
  calendarId?: string
  calendarTitle?: string
  /** draft : attend ta confirmation ; pending : envoyé au script ; added : dans le Calendrier ; remove : à retirer. */
  status: DraftStatus
  iosId?: string
  error?: string
  /** Tâches créées avec l'événement (enregistrement, départ) : suivent ses changements d'heure. */
  taskIds?: string[]
  /** Créneau d'une tâche à heure fixe (V0.15) : l'événement suit la tâche (heure, titre, fait, supprimée). */
  taskId?: string
  /** Événement de ton Calendrier (pas créé par le Cockpit) modifié ou retiré par Jarvis (V0.22) : seuls les champs changés sont touchés. */
  external?: boolean
  createdAt: string
  updatedAt: string
}

export interface EventInput {
  title: string
  start: string
  end?: string
  allDay?: boolean
  location?: string
  notes?: string
  /** Nom de calendrier dit par l'utilisateur, « partagé », ou la phrase entière (on y cherche un nom). */
  calendarHint?: string
  /** Identifiant de calendrier choisi à la main (feuille d'édition). */
  calendarId?: string
  /** Pas de tâches automatiques (l'IA les a déjà proposées). */
  noAutoTasks?: boolean
  /** Force la confirmation (proposition) ou l'envoi direct, quel que soit le réglage. */
  confirm?: boolean
}

/** V0.73 : créneau d'une visite ou d'un repas dans le calendrier « Voyage » (voir tripMirror.ts), au lieu d'une tâche. */
export const MOMENT = 'moment:'
export const isMoment = (d: Pick<CalDraft, 'taskId'>): boolean => Boolean(d.taskId?.startsWith(MOMENT))

export const CALS_HEADER = 'COCKPIT-CALS/1'
export const SCRIPTABLE_RUN = 'scriptable:///run/Cockpit%20Sync?mode=agenda'

const norm = (s: string) => stripAccents(s.toLowerCase()).replace(/[’']/g, "'").replace(/[^a-z0-9@.' ]+/g, ' ').replace(/\s+/g, ' ').trim()

// ─── Réglages et calendriers ────────────────────────────────────────────────

export async function getCalendars(): Promise<CalInfo[]> {
  return (await getMeta<{ at: string; cals: CalInfo[] }>('calendarList'))?.cals ?? []
}

export interface CalSettings { defaultId?: string; sharedId?: string; ask: boolean; /** V0.75 : avec qui l'agenda est partagé, d'après tes listes de cadeaux. */ people?: string[] }

export async function getCalSettings(): Promise<CalSettings> {
  const [defaultId, sharedId, ask] = await Promise.all([getMeta<string>('calDefault'), getMeta<string>('calShared'), getMeta<boolean>('calAsk')])
  const people = sharedId ? (await currentDb().lists.filter((l) => !l.deletedAt).toArray()).flatMap((l) => giftPerson(l.name) ?? []) : []
  return { defaultId: defaultId || undefined, sharedId: sharedId || undefined, ask: ask === true, ...(people.length ? { people } : {}) }
}

/** Mots qui désignent le calendrier partagé ; le prénom, lui, vient de tes listes (« Cadeaux Camille »). */
const SHARED = /\b(?:nous deux|pour nous|on (?:va|ira|doit)|tous les deux|toutes les deux|ensemble|commun|partage|couple|famille|notre agenda|notre calendrier)\b/

/**
 * Choisit le calendrier : nommé dans la phrase, sinon le partagé (son prénom, « nous »), sinon le défaut,
 * sinon le calendrier par défaut de l'iPhone. undefined : on ne connaît encore aucun calendrier
 * (le script choisira son calendrier par défaut).
 */
export function pickCalendar(hint: string | undefined, cals: CalInfo[], s: Pick<CalSettings, 'defaultId' | 'sharedId' | 'people'>): CalInfo | undefined {
  const byId = (id?: string) => (id ? cals.find((c) => c.id === id) : undefined)
  const h = ` ${norm(hint ?? '')} `
  if (h.trim()) {
    // Le nom le plus long d'abord : « Famille Dupont » avant « Famille »
    for (const c of [...cals].sort((a, b) => b.title.length - a.title.length)) {
      const t = norm(c.title)
      if (t.length >= 3 && h.includes(` ${t} `)) return c
    }
    if (SHARED.test(h) || /^ partage /.test(h) || s.people?.some((p) => mentions(h, p))) {
      const shared = byId(s.sharedId)
      if (shared) return shared
    }
  }
  return byId(s.defaultId) ?? cals.find((c) => c.isDefault) ?? cals[0]
}

// ─── Brouillons ─────────────────────────────────────────────────────────────

export async function getDrafts(): Promise<CalDraft[]> {
  return (await getMeta<CalDraft[]>('calOut')) ?? []
}

async function saveDrafts(list: CalDraft[]) {
  await setMeta('calOut', list)
}

async function patchDraft(id: string, f: (d: CalDraft) => CalDraft | null): Promise<CalDraft | null> {
  const list = await getDrafts()
  const i = list.findIndex((d) => d.id === id)
  if (i < 0) return null
  const next = f(list[i])
  if (next) list[i] = { ...next, updatedAt: nowIso() }
  else list.splice(i, 1)
  await saveDrafts(list)
  return next
}

/** Fin par défaut : 1 h après (journée entière : le soir du même jour). */
export function defaultEnd(start: string, allDay?: boolean): string {
  const d = new Date(start)
  if (allDay) { const e = new Date(d); e.setHours(23, 59, 0, 0); return e.toISOString() }
  return new Date(d.getTime() + 3600_000).toISOString()
}

/** Journée entière : du début du premier jour à la fin du dernier (hôtel du 12 au 15 = 4 jours). */
function allDaySpan(start: string, end?: string): { start: string; end: string } {
  const s = new Date(start); s.setHours(0, 0, 0, 0)
  const e = new Date(end && new Date(end) > s ? end : s); e.setHours(23, 59, 0, 0)
  return { start: s.toISOString(), end: e.toISOString() }
}

/** Tâches utiles autour d'un événement : vol (enregistrement la veille, départ pour l'aéroport), train (départ). */
export function eventTasks(ev: Pick<CalDraft, 'title' | 'start' | 'allDay' | 'notes' | 'location'>, now: Date = new Date()): Array<{ title: string; dueAt: string; alarm?: boolean; importance: 1 | 2 | 3 }> {
  if (ev.allDay) return []
  const start = new Date(ev.start)
  if (start <= now) return []
  const text = ` ${norm([ev.title, ev.location, ev.notes].filter(Boolean).join(' '))} `
  const name = ev.title
  const at = (minBefore: number) => new Date(Math.max(start.getTime() - minBefore * 60_000, now.getTime() + 5 * 60_000)).toISOString()
  const out: Array<{ title: string; dueAt: string; alarm?: boolean; importance: 1 | 2 | 3 }> = []
  if (/\b(?:vol|avion|flight|aeroport|airport|embarquement|boarding|airlines?|air france|easyjet|ryanair|transavia|vueling|lufthansa|klm|terminal \d)\b/.test(text)) {
    out.push({ title: `Faire l'enregistrement en ligne — ${name}`, dueAt: at(24 * 60), importance: 2 })
    out.push({ title: `Partir pour l'aéroport — ${name}`, dueAt: at(150), alarm: true, importance: 3 })
  } else if (/\b(?:train|tgv|ouigo|sncf|inoui|eurostar|thalys|intercites|ter|gare)\b/.test(text)) {
    out.push({ title: `Partir pour la gare — ${name}`, dueAt: at(45), alarm: true, importance: 2 })
  }
  return out
}

/**
 * Ajoute un événement : brouillon (si tu as demandé de confirmer) ou envoyé au Calendrier.
 * Les tâches liées sont créées tout de suite. Annuler retire tout.
 */
export async function addEvent(input: EventInput, now: Date = new Date()): Promise<{ draft: CalDraft; tasks: string[]; undo: Undo }> {
  const [cals, s] = await Promise.all([getCalendars(), getCalSettings()])
  const cal = input.calendarId ? cals.find((c) => c.id === input.calendarId) : pickCalendar(input.calendarHint, cals, s)
  let start = new Date(input.start).toISOString()
  let end = input.end && new Date(input.end) > new Date(start) ? new Date(input.end).toISOString() : defaultEnd(start, input.allDay)
  if (input.allDay) ({ start, end } = allDaySpan(start, input.end))
  const draft: CalDraft = {
    id: `ccev:${uid().slice(0, 12)}`,
    title: input.title.trim().slice(0, 140) || 'Événement',
    start, end,
    ...(input.allDay ? { allDay: true } : {}),
    ...(input.location ? { location: input.location.slice(0, 200) } : {}),
    ...(input.notes ? { notes: input.notes.slice(0, 2000) } : {}),
    ...(cal ? { calendarId: cal.id, calendarTitle: cal.title } : {}),
    status: (input.confirm ?? s.ask) ? 'draft' : 'pending',
    createdAt: nowIso(now), updatedAt: nowIso(now),
  }
  const tasks: string[] = []
  if (!input.noAutoTasks) {
    for (const t of eventTasks(draft, now)) {
      tasks.push(await createTask({ title: t.title, dueAt: t.dueAt, alarm: t.alarm, importance: t.importance, tags: ['agenda'] }))
    }
  }
  if (tasks.length) draft.taskIds = tasks
  await saveDrafts([...(await getDrafts()), draft])
  void pushCalendarSoon()
  const undo = async () => { await removeEvent(draft.id) }
  recordCalendar(draft.id, { undo: 'drop', id: draft.id } satisfies CalInverse)
  return { draft, tasks, undo }
}

/** Modifie un événement (titre, heure, calendrier…). Déjà dans le Calendrier : il y sera modifié. */
export async function updateEvent(id: string, patch: Partial<Pick<CalDraft, 'title' | 'start' | 'end' | 'allDay' | 'location' | 'notes' | 'calendarId'>>): Promise<CalDraft | null> {
  const cals = await getCalendars()
  let shift = 0
  const next = await patchDraft(id, (d) => {
    const n: CalDraft = { ...d, ...patch }
    if (patch.calendarId !== undefined) n.calendarTitle = cals.find((c) => c.id === patch.calendarId)?.title ?? d.calendarTitle
    if (patch.start) shift = new Date(patch.start).getTime() - new Date(d.start).getTime()
    if (patch.start && !patch.end) n.end = new Date(new Date(d.end).getTime() + shift).toISOString()
    if (n.allDay) Object.assign(n, allDaySpan(n.start, n.end))
    else if (new Date(n.end) <= new Date(n.start)) n.end = defaultEnd(n.start, n.allDay)
    if (d.status !== 'draft') n.status = 'pending'
    delete n.error
    return n
  })
  // V0.68 : l'ancienne heure ne reste pas affichée à côté de la nouvelle en attendant le script
  if (next?.iosId && next.status === 'pending') await patchCalendarCache(next.iosId, () => null)
  // L'heure change : les tâches liées (enregistrement, départ) suivent
  if (next && shift && next.taskIds?.length) {
    for (const tid of next.taskIds) {
      const t = await currentDb().tasks.get(tid)
      if (t?.dueAt && t.status !== 'done' && !t.deletedAt) await updateTask(tid, { dueAt: new Date(new Date(t.dueAt).getTime() + shift).toISOString() })
    }
  }
  void pushCalendarSoon()
  return next
}

/** Confirme un brouillon : il part vers le Calendrier. */
export async function confirmEvent(id: string): Promise<Undo> {
  await patchDraft(id, (d) => ({ ...d, status: 'pending' }))
  void pushCalendarSoon()
  return async () => { await patchDraft(id, (d) => (d.status === 'pending' ? { ...d, status: 'draft' } : d)) }
}

/** Retire un événement (et ses tâches pas encore faites). S'il est déjà dans le Calendrier, le script l'efface. */
export async function removeEvent(id: string): Promise<void> {
  const d = (await getDrafts()).find((x) => x.id === id)
  if (!d) return
  for (const tid of d.taskIds ?? []) {
    const t = await currentDb().tasks.get(tid)
    if (t && !t.deletedAt && t.status !== 'done') await deleteTask(tid)
  }
  // Jamais parti (brouillon) : on l'oublie. Sinon le script doit peut-être l'effacer.
  await patchDraft(id, (x) => (x.status === 'draft' ? null : { ...x, status: 'remove', taskIds: undefined }))
  // V0.68 : la copie du Calendrier l'oublie tout de suite, sans attendre le script
  if (d.iosId) await patchCalendarCache(d.iosId, () => null)
  void pushCalendarSoon()
}

/** Réessaie après une erreur du script. */
export async function retryEvent(id: string): Promise<void> {
  await patchDraft(id, (d) => { const n = { ...d, status: 'pending' as const }; delete n.error; return n })
  void pushCalendarSoon()
}

/** Ce que l'accueil montre : à confirmer, en route, en erreur, et ce qui vient d'être ajouté (24 h). */
export function visibleDrafts(list: CalDraft[], now: Date = new Date()): CalDraft[] {
  return list
    .filter((d) => !d.taskId && !d.external && !d.id.startsWith('deep:'))
    .filter((d) => d.status === 'draft' || d.status === 'pending' || d.status === 'error'
      || (d.status === 'added' && now.getTime() - new Date(d.updatedAt).getTime() < 24 * 3600_000 && new Date(d.end) > now))
    .sort((a, b) => a.start.localeCompare(b.start))
}

/** Événements pas encore dans le Calendrier, montrés dans l'agenda du jour (le plan en tient compte). */
export function draftsAsEvents(list: CalDraft[]): CalEvent[] {
  // Les créneaux de tâches ne comptent pas : la tâche est déjà dans l'agenda
  return list.filter((d) => !d.taskId && !d.external && !d.id.startsWith('deep:')).filter((d) => d.status === 'draft' || d.status === 'pending' || d.status === 'error').map((d) => ({
    id: d.id, title: d.title, start: d.start, end: d.end, ...(d.allDay ? { allDay: true } : {}),
    ...(d.calendarTitle ? { calendar: d.calendarTitle } : {}), ...(d.location ? { location: d.location } : {}),
  }))
}

// ─── Échange avec le script ─────────────────────────────────────────────────

export interface CalOp { id: string; op: 'save' | 'remove'; t?: string; s?: string; e?: string; a?: number; l?: string; n?: string; cal?: string; calId?: string; ios?: string; k?: 1 }

/** Les opérations que le script doit faire. */
/** Notes envoyées au Calendrier : assez pour l'essentiel, sans faire déborder le casier (long itinéraire). */
const NOTES_OUT = 1200

export function opsOf(list: CalDraft[]): CalOp[] {
  const out: CalOp[] = []
  for (const d of list) {
    if (d.status === 'pending' && d.external) {
      // Événement à toi : le script ne change que l'heure, le titre et le lieu (ni les notes, ni le calendrier)
      out.push({ id: d.id, op: 'save', k: 1, t: d.title, s: d.start, e: d.end, a: d.allDay ? 1 : 0, ...(d.location ? { l: d.location } : {}), ...(d.calendarTitle ? { cal: d.calendarTitle } : {}), ...(d.iosId ? { ios: d.iosId } : {}) })
    } else if (d.status === 'pending') {
      out.push({
        id: d.id, op: 'save', t: d.title, s: d.start, e: d.end, a: d.allDay ? 1 : 0,
        ...(d.location ? { l: d.location } : {}), ...(d.notes ? { n: d.notes.slice(0, NOTES_OUT) } : {}),
        ...(d.calendarTitle ? { cal: d.calendarTitle } : {}), ...(d.calendarId ? { calId: d.calendarId } : {}), ...(d.iosId ? { ios: d.iosId } : {}),
      })
    } else if (d.status === 'remove') out.push({ id: d.id, op: 'remove', ...(d.iosId ? { ios: d.iosId } : {}), s: d.start })
  }
  return out
}

const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h >>> 0) }

/** Dépose les opérations en attente (si elles ont changé). true si un dépôt a eu lieu.
 * V0.26 : un dépôt refusé n'est plus silencieux (calPushError, affiché à l'accueil et dans Jarvis),
 * et les mêmes opérations sont redéposées après 10 min tant qu'elles attendent (le script a pu
 * vider le casier sans les créer) : le script reconnaît un événement déjà créé, pas de doublon. */
export async function pushCalendarOut(cfg?: { url: string; token: string } | null, fetchImpl: typeof fetch = fetch, opts: { force?: boolean; now?: Date } = {}): Promise<boolean> {
  const conf = cfg === undefined ? await (await import('../bridge/mailbox')).getSyncConfig() : cfg
  if (!conf) return false
  // V0.73 : les rappels d'arrivée suivent leur trajet, le calendrier « Voyage » suit le programme
  await import('./jarvis/arrival').then((m) => m.followArrivals()).catch(() => [])
  await import('./tripMirror').then((m) => m.syncTripEvents()).catch(() => 0)
  await syncTaskEvents().catch(() => 0)
  await syncDeepEvents().catch(() => 0)
  const ops = opsOf(await getDrafts())
  const body = JSON.stringify(ops)
  const fp = ops.length ? hash(body) : ''
  const now = (opts.now ?? new Date()).getTime()
  const at = Date.parse((await getMeta<string>('calPushAt')) ?? '') || 0
  if (!opts.force && fp === ((await getMeta<string>('calPushHash')) ?? '') && (!ops.length || now - at < 10 * 60_000)) return false
  if (ops.length) {
    let res: Response
    try {
      res = await fetchImpl(`${conf.url}/box/to-calendar?replace=1`, { method: 'POST', cache: 'no-store', body, headers: { Authorization: `Bearer ${conf.token}`, 'Content-Type': 'text/plain; charset=utf-8' } })
    } catch {
      throw new Error('Boîte aux lettres injoignable (hors ligne ?)')
    }
    if (!res.ok) {
      const msg = res.status === 413 ? `trop d’événements d’un coup (${Math.round(body.length / 1024)} ko) : la boîte aux lettres doit être mise à jour` : `erreur ${res.status}`
      await setMeta('calPushError', `Envoi vers le Calendrier refusé : ${msg}`)
      throw new Error(`Boîte aux lettres : ${msg}`)
    }
  }
  await setMeta('calPushHash', fp)
  await setMeta('calPushAt', new Date(now).toISOString())
  if (await getMeta<string>('calPushError')) await setMeta('calPushError', '')
  return ops.length > 0
}

let soon: Promise<unknown> | null = null
/** Dépôt rapide après un changement (hors ligne : la synchro suivante réessaie ; une erreur reste notée). */
export function pushCalendarSoon(): Promise<unknown> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve()
  soon = (soon ?? Promise.resolve()).then(() => pushCalendarOut().catch(() => false))
  return soon
}

/**
 * Dépose puis lance le script (bouton « Ajouter maintenant ») : l'événement arrive dans la seconde.
 * `confirmDrafts` : les brouillons « à confirmer » partent aussi (bouton de Jarvis : la demande vaut accord).
 * Si le dépôt échoue, Scriptable n'est pas ouvert pour rien : l'erreur remonte, avec sa raison.
 */
export async function addNow(opts: { confirmDrafts?: boolean; open?: boolean } = {}): Promise<number> {
  if (opts.confirmDrafts) {
    const list = await getDrafts()
    // Brouillons à confirmer, et ceux que le script avait refusés : ils repartent
    const drafts = list.filter((d) => (d.status === 'draft' || d.status === 'error') && !d.taskId && !d.id.startsWith('deep:'))
    if (drafts.length) await saveDrafts(list.map((d) => (drafts.includes(d) ? { ...d, status: 'pending' as const, error: undefined, updatedAt: nowIso() } : d)))
  }
  await pushCalendarOut(undefined, fetch, { force: true })
  const waiting = opsOf(await getDrafts()).length
  if (opts.open !== false && typeof window !== 'undefined') window.location.href = SCRIPTABLE_RUN
  return waiting
}

interface CalsPacket { v?: unknown; cals?: Array<{ id?: unknown; t?: unknown; c?: unknown; d?: unknown }>; done?: Array<{ id?: unknown; op?: unknown; ok?: unknown; ios?: unknown; err?: unknown }> }

/** Lit le retour du script : calendriers modifiables et résultat de chaque opération. */
export async function applyCalendarBack(text: string, now: Date = new Date()): Promise<{ done: number; errors: number }> {
  let data: CalsPacket
  try { data = JSON.parse(text.slice(text.indexOf('\n') + 1)) as CalsPacket } catch { return { done: 0, errors: 0 } }
  if (typeof data.v === 'string') await setMeta('scriptVersion', data.v.slice(0, 12))
  if (Array.isArray(data.cals)) {
    const cals: CalInfo[] = data.cals.filter((c) => typeof c.id === 'string' && typeof c.t === 'string').slice(0, 50).map((c) => ({
      id: String(c.id), title: String(c.t).slice(0, 60), ...(typeof c.c === 'string' ? { color: c.c.replace(/^#?/, '#').slice(0, 9) } : {}), ...(c.d ? { isDefault: true } : {}),
    }))
    if (cals.length) await setMeta('calendarList', { at: nowIso(now), cals })
  }
  let done = 0
  let errors = 0
  if (Array.isArray(data.done) && data.done.length) {
    const list = await getDrafts()
    for (const r of data.done) {
      const d = list.find((x) => x.id === r.id)
      if (!d) continue
      if (r.ok) {
        done++
        if (r.op === 'remove') d.status = 'removed'
        else if (d.status === 'pending') { d.status = 'added'; if (typeof r.ios === 'string') d.iosId = r.ios }
        else if (d.status === 'remove' && typeof r.ios === 'string') d.iosId = r.ios // créé juste avant d'être retiré : le prochain passage l'efface
        delete d.error
      } else if (d.status === 'pending' || d.status === 'remove') {
        errors++
        d.status = d.status === 'remove' ? 'removed' : 'error'
        d.error = typeof r.err === 'string' ? r.err.slice(0, 200) : 'Erreur du script'
      }
      d.updatedAt = nowIso(now)
    }
    // Ménage : on oublie ce qui est retiré, et ce qui est passé depuis plus de 2 jours
    const keep = list.filter((d) => d.status !== 'removed' && !(d.status === 'added' && now.getTime() - new Date(d.end).getTime() > 2 * 864e5))
    await saveDrafts(keep)
  }
  return { done, errors }
}

// ─── Tâches à heure fixe → créneaux d'1 h dans le Calendrier (V0.15) ───────

export interface TaskCalSettings { on: boolean; calendarId?: string; minutes: number }

/** Réglage : actif par défaut, dans le calendrier choisi, sinon celui où tes tâches vont déjà, sinon le défaut. */
export async function getTaskCal(): Promise<TaskCalSettings & { calendar?: CalInfo }> {
  const [v, cals, s] = await Promise.all([getMeta<Partial<TaskCalSettings>>('calTasks'), getCalendars(), getCalSettings()])
  const on = v?.on ?? true
  const minutes = v?.minutes && v.minutes >= 15 ? v.minutes : 60
  // V0.75 : sans choix fait dans les réglages, les tâches restent dans le calendrier où elles sont déjà
  const used = v?.calendarId ? undefined : [...(await getDrafts())].reverse().find((d) => d.taskId && !isMoment(d) && d.calendarId && cals.some((c) => c.id === d.calendarId))?.calendarId
  const calendar = (v?.calendarId ? cals.find((c) => c.id === v.calendarId) : undefined)
    ?? (used ? cals.find((c) => c.id === used) : undefined)
    ?? (s.defaultId ? cals.find((c) => c.id === s.defaultId) : undefined)
    ?? cals.find((c) => c.isDefault)
  return { on, minutes, ...(v?.calendarId ?? used ? { calendarId: v?.calendarId ?? used } : {}), ...(calendar ? { calendar } : {}) }
}

export async function setTaskCal(patch: Partial<TaskCalSettings>): Promise<void> {
  const cur = (await getMeta<Partial<TaskCalSettings>>('calTasks')) ?? {}
  await setMeta('calTasks', { ...cur, ...patch })
  void pushCalendarSoon()
}

const DAY = 864e5

/**
 * Heure de la tâche, si elle en a une : « me la remontrer le », sinon la deadline quand elle tombe en journée.
 * Minuit (juste une date) ou une deadline de fin de journée (23 h) ne donnent pas de créneau.
 */
export function taskSlot(t: Pick<Task, 'dueAt' | 'hardDeadline'> & { timed?: boolean }): Date | null {
  const pick = (iso: string | undefined, lateOk: boolean) => {
    if (!iso) return null
    const d = new Date(iso)
    if (d.getHours() === 0 && d.getMinutes() === 0) return null
    return !lateOk && d.getHours() >= 23 ? null : d
  }
  // V0.21 : « dans la journée » (9 h pile sans heure choisie) n'est pas un rendez-vous : pas de créneau,
  // sinon le Calendrier se remplit de blocs à 9 h qui ne correspondent à rien dans le Cockpit
  if (t.dueAt) return taskHasClock({ dueAt: t.dueAt, timed: t.timed }) ? pick(t.dueAt, true) : null
  return pick(t.hardDeadline, false)
}

/** Durée du créneau : celle de la tâche (fiche, bloc étiré, « de 14 h à 18 h »), sinon le réglage. */
export const slotMinutes = (t: Pick<Task, 'durationMin'>, fallback: number) => (t.durationMin && t.durationMin >= 5 ? t.durationMin : fallback)

/**
 * Calendrier → Cockpit (V0.21) : un créneau de tâche déplacé ou étiré dans l'app Calendrier
 * déplace la tâche (heure et durée). Seulement pour les créneaux déjà posés (« added ») :
 * un changement fait dans le Cockpit et pas encore envoyé garde la main.
 */
export async function pullTaskMoves(events: CalEvent[], now: Date = new Date()): Promise<string[]> {
  const list = await getDrafts()
  const byIos = new Map(events.map((e) => [e.id, e]))
  const moved: string[] = []
  let dirty = false
  for (const d of list) {
    if (!d.taskId || isMoment(d) || !d.iosId || d.status !== 'added') continue
    const e = byIos.get(d.iosId)
    if (!e || e.allDay) continue
    const s = new Date(e.start).getTime()
    const en = new Date(e.end).getTime()
    if (Math.abs(s - new Date(d.start).getTime()) < 60_000 && Math.abs(en - new Date(d.end).getTime()) < 60_000) continue
    const t = await currentDb().tasks.get(d.taskId)
    if (!t || t.deletedAt || t.status !== 'active') continue
    const minutes = Math.max(5, Math.round((en - s) / 60_000))
    await currentDb().tasks.update(t.id, { dueAt: new Date(s).toISOString(), timed: true, durationMin: minutes, updatedAt: nowIso(now) })
    d.start = new Date(s).toISOString()
    d.end = new Date(en).toISOString()
    d.updatedAt = nowIso(now)
    dirty = true
    moved.push(t.title)
  }
  if (dirty) await saveDrafts(list)
  return moved
}

/**
 * Met les tâches à heure fixe dans le Calendrier : un créneau (1 h par défaut) par tâche active datée,
 * de la veille à 30 jours. L'événement suit la tâche : reporté avec elle, renommé avec elle, retiré si
 * la tâche est supprimée, perd son heure, ou est faite avant le créneau. Fait pendant ou après : il reste.
 * Renvoie le nombre de changements.
 */
export async function syncTaskEvents(now: Date = new Date()): Promise<number> {
  const conf = await getTaskCal()
  // Le calendrier déjà utilisé devient le choix des réglages : il ne change plus tout seul
  if (conf.calendarId && !(await getMeta<Partial<TaskCalSettings>>('calTasks'))?.calendarId) await setTaskCal({ calendarId: conf.calendarId })
  const tasks = await currentDb().tasks.toArray()
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const want = new Map<string, { title: string; start: string; end: string }>()
  if (conf.on) {
    for (const t of tasks) {
      if (t.deletedAt || t.status !== 'active' || t.kind !== 'task') continue
      const at = taskSlot(t)
      if (!at || at.getTime() < now.getTime() - DAY || at.getTime() > now.getTime() + 30 * DAY) continue
      if (want.size >= 60) break
      want.set(t.id, { title: t.title.slice(0, 140), start: at.toISOString(), end: new Date(at.getTime() + slotMinutes(t, conf.minutes) * 60_000).toISOString() })
    }
  }
  const list = await getDrafts()
  let changes = 0
  const out: CalDraft[] = []
  for (const d of list) {
    if (!d.taskId || isMoment(d)) { out.push(d); continue }
    const w = want.get(d.taskId)
    want.delete(d.taskId)
    if (d.status === 'remove' || d.status === 'removed') {
      // Retrait en cours, mais la tâche revient avec une heure : on le reprend
      if (w) { out.push({ ...d, ...w, status: 'pending', updatedAt: nowIso(now) }); changes++ } else out.push(d)
      continue
    }
    if (w) {
      const calId = conf.calendar?.id
      const moved = w.title !== d.title || w.start !== d.start || w.end !== d.end || (calId && calId !== d.calendarId)
      if (moved) {
        changes++
        out.push({ ...d, ...w, ...(conf.calendar ? { calendarId: conf.calendar.id, calendarTitle: conf.calendar.title } : {}), status: 'pending', error: undefined, updatedAt: nowIso(now) })
      } else out.push(d)
      continue
    }
    const t = byId.get(d.taskId)
    const doneDuring = t?.status === 'done' && t.completedAt && t.completedAt >= d.start
    const overdue = t && !t.deletedAt && t.status === 'active' && taskSlot(t) && new Date(d.start).getTime() < now.getTime() - DAY
    if (conf.on && (doneDuring || overdue)) { out.push(d); continue }
    changes++
    // Le script l'efface du Calendrier (ou l'oublie s'il ne l'a jamais créé)
    out.push({ ...d, status: 'remove', updatedAt: nowIso(now) })
  }
  for (const [taskId, w] of want) {
    changes++
    out.push({
      id: `cctask:${taskId}`, taskId, ...w, notes: 'Tâche du Cockpit : coche-la dans le Cockpit ou dans Rappels.',
      ...(conf.calendar ? { calendarId: conf.calendar.id, calendarTitle: conf.calendar.title } : {}),
      status: 'pending', createdAt: nowIso(now), updatedAt: nowIso(now),
    })
  }
  if (changes) await saveDrafts(out)
  return changes
}

/** Identifiants iOS des créneaux de tâches : à ne pas compter deux fois dans l'agenda. */
export function taskEventIds(list: CalDraft[]): Set<string> {
  return new Set(list.filter((d) => d.taskId && d.iosId).map((d) => d.iosId!))
}

/** Date courte lisible : « ven. 12 déc. 10:35 », « sam. 13 déc. (journée) ». */
export function whenLabel(d: Pick<CalDraft, 'start' | 'allDay'>): string {
  const x = new Date(d.start)
  const days = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.']
  const months = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']
  const day = `${days[x.getDay()]} ${x.getDate()} ${months[x.getMonth()]}`
  return d.allDay ? `${day} (journée)` : `${day} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`
}

// ─── V0.22 : Jarvis modifie et retire aussi les événements de ton Calendrier ───

/** Version du script Scriptable, apprise par son retour (V0.22+). */
export async function scriptVersion(): Promise<number> {
  const v = await getMeta<string>('scriptVersion')
  const m = v?.match(/V0\.(\d+)/)
  return m ? +m[1] : 0
}

/** Tous les événements connus : ceux du Calendrier (envoyés par le script) et ceux créés par le Cockpit pas encore posés. */
export async function knownEvents(): Promise<CalEvent[]> {
  const [cal, drafts] = await Promise.all([getMeta<{ events?: CalEvent[] }>('calendar'), getDrafts()])
  const mine = taskEventIds(drafts)
  return [...(cal?.events ?? []).filter((e) => !mine.has(e.id)), ...draftsAsEvents(drafts)]
}

/**
 * V0.51 : l'agenda complet, programme du voyage compris, pour les créneaux libres et la journée proposée.
 * `knownEvents` reste le vrai Calendrier (rappels, comptes rendus, modification d'un rendez-vous).
 */
export async function agendaEvents(): Promise<CalEvent[]> {
  const [events, trips] = await Promise.all([knownEvents(), getMeta<Record<string, ProgramTrip>>('trips')])
  return withProgram(events, Object.values(trips ?? {}))
}

async function patchCalendarCache(id: string, fn: (e: CalEvent) => CalEvent | null): Promise<CalEvent | undefined> {
  const cal = await getMeta<{ at: string; events?: CalEvent[] }>('calendar')
  const before = cal?.events?.find((e) => e.id === id)
  if (!cal?.events || !before) return undefined
  const events = cal.events.flatMap((e) => (e.id === id ? (fn(e) ? [fn(e)!] : []) : [e]))
  await setMeta('calendar', { ...cal, events })
  return before
}

export type EventPatch = Partial<Pick<CalDraft, 'title' | 'start' | 'end' | 'allDay' | 'location'>>

/**
 * Modifie un événement, qu'il vienne du Cockpit (brouillon) ou de ton Calendrier.
 * Renvoie un message d'erreur lisible si ce n'est pas possible.
 */
export async function editAnyEvent(id: string, patch: EventPatch): Promise<{ ok: true; title: string; start: string; undo: Undo } | { ok: false; message: string }> {
  const drafts = await getDrafts()
  const own = drafts.find((d) => d.id === id && !d.taskId)
  if (own) {
    const before = { title: own.title, start: own.start, end: own.end, allDay: own.allDay, location: own.location }
    const next = await updateEvent(id, patch)
    if (!next) return { ok: false, message: 'Événement introuvable' }
    recordCalendar(id, { undo: 'edit', id, patch: before } satisfies CalInverse)
    return { ok: true, title: next.title, start: next.start, undo: async () => { await updateEvent(id, before) } }
  }
  const ev = (await getMeta<{ events?: CalEvent[] }>('calendar'))?.events?.find((e) => e.id === id)
  if (!ev) return { ok: false, message: 'Événement introuvable dans ton Calendrier' }
  if ((await scriptVersion()) < 22) return { ok: false, message: 'Pour modifier un événement de ton Calendrier, mets à jour le script « Cockpit Sync » (V0.22, docs/CALENDRIER.md)' }
  let start = patch.start ?? ev.start
  let end = patch.end ?? (patch.start ? new Date(new Date(ev.end).getTime() + (new Date(patch.start).getTime() - new Date(ev.start).getTime())).toISOString() : ev.end)
  if (new Date(end) <= new Date(start)) end = defaultEnd(start, patch.allDay ?? ev.allDay)
  const allDay = patch.allDay ?? ev.allDay
  if (allDay) ({ start, end } = allDaySpan(start, end))
  const did = `ccext:${id.slice(0, 40)}`
  const draft: CalDraft = {
    id: did, iosId: id, external: true, title: (patch.title ?? ev.title).slice(0, 140), start, end, ...(allDay ? { allDay: true } : {}),
    ...((patch.location ?? ev.location) ? { location: patch.location ?? ev.location } : {}), ...(ev.calendar ? { calendarTitle: ev.calendar } : {}),
    status: 'pending', createdAt: nowIso(), updatedAt: nowIso(),
  }
  await saveDrafts([...drafts.filter((d) => d.id !== did), draft])
  const old = await patchCalendarCache(id, (e) => ({ ...e, title: draft.title, start, end, ...(allDay ? { allDay: true } : {}), ...(draft.location ? { location: draft.location } : {}) }))
  if (old) recordCalendar(id, { undo: 'edit', id, patch: { title: old.title, start: old.start, end: old.end, allDay: Boolean(old.allDay), location: old.location ?? '' } } satisfies CalInverse)
  void pushCalendarSoon()
  return {
    ok: true, title: draft.title, start,
    undo: async () => {
      if (!old) return
      await saveDrafts([...(await getDrafts()).filter((d) => d.id !== did), { ...draft, title: old.title, start: old.start, end: old.end, allDay: old.allDay, location: old.location, updatedAt: nowIso() }])
      await patchCalendarCache(id, () => old)
      void pushCalendarSoon()
    },
  }
}

/** Retire un événement, du Cockpit ou de ton Calendrier. */
export async function removeAnyEvent(id: string): Promise<{ ok: true; title: string; undo?: Undo } | { ok: false; message: string }> {
  const drafts = await getDrafts()
  const own = drafts.find((d) => d.id === id && !d.taskId)
  if (own) {
    await removeEvent(id)
    const inverse: CalInverse = { undo: 'restore', event: { id, title: own.title, start: own.start, end: own.end, ...(own.allDay ? { allDay: true } : {}), ...(own.location ? { location: own.location } : {}), ...(own.calendarTitle ? { calendar: own.calendarTitle } : {}) }, ...(own.notes ? { notes: own.notes } : {}), ...(own.status === 'draft' ? { draft: true } : {}) }
    recordCalendar(id, inverse)
    return { ok: true, title: own.title, undo: () => undoCalendar(inverse) }
  }
  const ev = (await getMeta<{ events?: CalEvent[] }>('calendar'))?.events?.find((e) => e.id === id)
  if (!ev) return { ok: false, message: 'Événement introuvable dans ton Calendrier' }
  const did = `ccext:${id.slice(0, 40)}`
  // Créé par le Cockpit : sa trace part avec lui
  await saveDrafts([...drafts.filter((d) => d.id !== did && !(d.iosId === id && !d.taskId)), {
    id: did, iosId: id, external: true, title: ev.title, start: ev.start, end: ev.end, ...(ev.allDay ? { allDay: true } : {}),
    ...(ev.calendar ? { calendarTitle: ev.calendar } : {}), status: 'remove', createdAt: nowIso(), updatedAt: nowIso(),
  }])
  await patchCalendarCache(id, () => null)
  void pushCalendarSoon()
  const inverse: CalInverse = { undo: 'restore', event: ev }
  recordCalendar(id, inverse)
  return { ok: true, title: ev.title, undo: () => undoCalendar(inverse) }
}

/** V0.68 : l'opération qui défait une modification du Calendrier, gardée dans l'historique de Jarvis. */
export type CalInverse = { undo: 'drop'; id: string } | { undo: 'edit'; id: string; patch: EventPatch } | { undo: 'restore'; event: CalEvent; notes?: string; draft?: boolean }

export async function undoCalendar(x: CalInverse): Promise<void> {
  if (x.undo === 'drop') return removeEvent(x.id)
  if (x.undo === 'edit') { await editAnyEvent(x.id, x.patch); return }
  const ev = x.event
  const list = await getDrafts()
  const own = list.find((d) => d.id === ev.id)
  if (own) { await patchDraft(ev.id, (d) => ({ ...d, status: x.draft ? 'draft' : 'pending' })); void pushCalendarSoon(); return }
  const did = `ccext:${ev.id.slice(0, 40)}`
  if (list.find((d) => d.id === did)?.status === 'remove') {
    // Le script n'est pas encore passé : il suffit de ne plus demander le retrait
    await saveDrafts(list.filter((d) => d.id !== did))
    const cal = await getMeta<{ at: string; events?: CalEvent[] }>('calendar')
    if (cal?.events && !cal.events.some((e) => e.id === ev.id)) await setMeta('calendar', { ...cal, events: [...cal.events, ev] })
    void pushCalendarSoon()
    return
  }
  // Déjà effacé par le script : il est recréé à l'identique, dans le même calendrier
  const cal = (await getCalendars()).find((c) => c.title === ev.calendar)
  await addEvent({ title: ev.title, start: ev.start, end: ev.end, ...(ev.allDay ? { allDay: true } : {}), ...(ev.location ? { location: ev.location } : {}), ...(x.notes ? { notes: x.notes } : {}), ...(cal ? { calendarId: cal.id } : {}), noAutoTasks: true, confirm: Boolean(x.draft) })
}

/**
 * Plages de deep work dans le Calendrier (V0.22, si « bloquer dans l'agenda » est choisi) :
 * 7 jours glissants, retirées si la protection est coupée ou la plage changée.
 */
export async function syncDeepEvents(now: Date = new Date()): Promise<number> {
  const D = await import('./jarvis/deepwork')
  const conf = await D.getDeepWork()
  const want = new Map(D.deepSlots(conf, now).map((x) => [x.id, x]))
  const cal = (await getTaskCal()).calendar
  const list = await getDrafts()
  let changes = 0
  const out: CalDraft[] = []
  for (const d of list) {
    if (!d.id.startsWith(D.DEEP_PREFIX)) { out.push(d); continue }
    const w = want.get(d.id)
    want.delete(d.id)
    if (w) {
      if (d.status === 'remove' || d.status === 'removed' || d.start !== w.start || d.end !== w.end) { changes++; out.push({ ...d, start: w.start, end: w.end, status: 'pending', updatedAt: nowIso(now) }) } else out.push(d)
      continue
    }
    // Passée : on l'oublie ; sinon le script la retire
    if (new Date(d.end) < now) { if (d.status === 'remove') out.push(d); continue }
    if (d.status !== 'remove' && d.status !== 'removed') { changes++; out.push({ ...d, status: 'remove', updatedAt: nowIso(now) }) } else out.push(d)
  }
  for (const w of want.values()) {
    changes++
    out.push({ id: w.id, title: D.DEEP_TITLE, start: w.start, end: w.end, notes: 'Plage de concentration protégée par le Cockpit.', ...(cal ? { calendarId: cal.id, calendarTitle: cal.title } : {}), status: 'pending', createdAt: nowIso(now), updatedAt: nowIso(now) })
  }
  if (changes) await saveDrafts(out)
  return changes
}
