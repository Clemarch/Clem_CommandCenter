/**
 * Pont PWA ↔ app Rappels (via Raccourcis iOS et le presse-papier).
 *
 * Pourquoi un format TEXTE ligne à ligne plutôt que du JSON ?
 * Les Raccourcis iOS découpent très bien du texte (« Séparer le texte » par
 * lignes, puis par « | »), alors que produire/lire du JSON y est fragile
 * (guillemets dans les titres). Le JSON reste accepté en import.
 *
 * Paquet Cockpit → Rappels :
 *   COCKPIT/1 TO_REMINDERS 2026-12-06T09:00:00.000Z
 *   ccid:<uuid>|<liste Rappels>|<priorité Haute/Moyenne/Basse/Aucune, suivie d'options « ;r5 » (relance 5 min après), « ;alarme » (sonnerie) et « ;muet » (Bark s'en charge : Rappels ne sonne pas)>|<échéance « 2026-12-07 09:00 » heure locale, ou vide>|<fait 1/0>|<titre>
 *
 * Paquet Rappels → Cockpit :
 *   COCKPIT/1 TO_COCKPIT
 *   <liste Rappels>|<fait 1/0 ou Oui/Non>|<ccid:… ou ccin:… ou vide>|<titre>
 *
 * Identifiants anti-doublons :
 *   ccid:<uuid>  objet né dans le Cockpit (écrit dans les notes du rappel)
 *   ccin:<id>    capture née dans Rappels (écrite par le Raccourci « Vers Cockpit »)
 */
import type { List, ListItem, Task } from '../db/types'
import { limitAlertsAhead } from '../domain/rules/limit'
import { quadrant, quietUntil, threadDueDay } from '../domain/rules/matrix'
import { atHour } from '../domain/rules/time'
import { addDays, format, startOfDay } from 'date-fns'

export const BRIDGE_HEADER = 'COCKPIT/1'
/**
 * Noms des listes dans l'app Rappels : les mêmes que dans le Cockpit, sans préfixe
 * (« Courses », « Idées cadeaux »), plus « Inbox » (captures) et « Tâches ».
 * L'ancien préfixe « Cockpit · » est encore accepté à la lecture et retiré.
 */
export const LEGACY_PREFIX = 'Cockpit · '
export const INBOX_LIST = 'Inbox'
export const TASKS_LIST = 'Tâches'

/** Nom de liste Rappels → nom normalisé (sans l'ancien préfixe « Cockpit · »). */
export function reminderListName(name: string): string {
  const n = name.trim()
  return n.startsWith(LEGACY_PREFIX) ? n.slice(LEGACY_PREFIX.length).trim() : n
}

export type ReminderPriority = 'Haute' | 'Moyenne' | 'Basse' | 'Aucune'

export interface OutgoingReminder {
  ccid: string
  list: string
  priority: ReminderPriority
  /** Options après la priorité : « r5 » = relance 5 min après l'échéance, « alarme » = sonnerie type réveil. */
  options?: string
  dueAt?: string
  done: boolean
  title: string
  hash: string
}

export interface IncomingReminder {
  list: string
  done: boolean
  ccid?: string
  ccin?: string
  title: string
  /** V1.04 : l'heure du dépôt (ligne « #at »). Une case cochée compte ce jour-là, pas le jour où l'app s'ouvre. */
  at?: string
}

/** FNV-1a 32 bits → 8 caractères hex. Sert à ne pas réexporter un rappel inchangé. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Une ligne de paquet ; un titre géant (texte collé, PDF) est coupé pour ne pas bloquer la synchro. */
const clean = (s: string) => {
  const t = s.replace(/[\r\n]+/g, ' ').replace(/\|/g, '¦').trim()
  return t.length > 300 ? `${t.slice(0, 297).replace(/\s+\S*$/, '')}…` : t
}

const nextMorning = (now: Date) => (atHour(now) > now ? atHour(now) : atHour(addDays(now, 1)))

/** V0.83 : quand Rappels fait sonner, une critique sans date sonne à ces heures. Avant, elle prenait l'heure de sa création, déjà passée, et ne sonnait jamais. */
export const REMINDER_HOURS = [9, 14, 19] as const
const nextSlot = (now: Date) => REMINDER_HOURS.map((h) => atHour(now, h)).find((d) => d > now) ?? atHour(addDays(now, 1), REMINDER_HOURS[0])

/** V0.97 : une tâche remise à faire prend un nouveau rappel, « <id>.r<fois> » : l'ancien reste coché dans Rappels. */
export const taskCcid = (t: Pick<Task, 'id' | 'reopened'>, n = t.reopened ?? 0): string => (n ? `${t.id}.r${n}` : t.id)
/** V1.04 : un élément de liste décoché aussi prend un nouveau rappel : l'ancien, coché, revenait le cocher pendant 7 jours. */
export const itemCcid: (i: Pick<ListItem, 'id' | 'reopened'>, n?: number) => string = taskCcid
/** L'identifiant Cockpit derrière celui d'un rappel. */
export const idOfCcid = (ccid: string): string => ccid.replace(/\.[rs]\d+$/, '')

function taskReminder(t: Task, now: Date, rings = false): OutgoingReminder {
  const q = quadrant(t)
  const priority: ReminderPriority = q === 'IU' ? 'Haute' : q === 'I' ? 'Moyenne' : q === 'U' ? 'Basse' : 'Aucune'
  let due: string | undefined
  // V0.44.1 : sans date, l'échéance est la création de la tâche (stable). Avec « maintenant », le paquet changeait
  // à chaque minute : Rappels recevait un nouveau dépôt à chaque synchro, et un test échouait à cheval sur une minute.
  // V0.69 : la date limite approche et rien d'autre n'est prévu avant : la prochaine relance avant elle, pas l'heure même de la limite
  const chosen = t.dueAt && new Date(t.dueAt) > now
  const beforeLimit = chosen ? undefined : limitAlertsAhead(t, now)[0]
  if (beforeLimit && beforeLimit <= addDays(now, 1)) due = beforeLimit.toISOString()
  // Limite encore loin, sans « Quand » : chaque matin, comme une tâche importante
  else if (q === 'IU' && !t.dueAt && beforeLimit) due = nextMorning(now).toISOString()
  else if (q === 'IU' && rings && !t.dueAt && !t.hardDeadline && !t.windowStart) due = nextSlot(now).toISOString()
  else if (q === 'IU') due = t.dueAt ?? t.hardDeadline ?? t.windowStart ?? t.createdAt ?? now.toISOString()
  else if (q === 'I') {
    // Échéance lointaine : premier rappel quand la tâche remonte dans le Cockpit, pas chaque matin d'ici là
    const quiet = quietUntil(t, now)
    due = t.dueAt && new Date(t.dueAt) > now ? t.dueAt : (quiet ? atHour(quiet) : nextMorning(now)).toISOString()
  } else if (q === 'U') due = t.windowStart ?? t.dueAt
  else due = t.dueAt
  // Champs ajoutés par la V0.3 (relance et sonnerie) : lus sans dépendre de leur déclaration.
  const extra = t as Task & { followUpMin?: number; alarm?: boolean }
  const opts: string[] = []
  if (due && extra.followUpMin && extra.followUpMin > 0) opts.push(`r${Math.round(extra.followUpMin)}`)
  if (due && extra.alarm) opts.push('alarme')
  const base = { ccid: taskCcid(t), list: TASKS_LIST, priority, ...(opts.length ? { options: opts.join(';') } : {}), dueAt: due, done: t.status === 'done', title: clean(t.title) }
  return { ...base, hash: shortHash(JSON.stringify(base)) }
}

/**
 * Fils continus dans Rappels. Un rappel coché le reste : chaque tour du fil (une séance = un tour) a donc son
 * propre identifiant, « <id du fil>.s<tour> ». Cocher le rappel note une séance, le tour suivant sonnera à son heure.
 */
export const threadCcid = (t: Pick<Task, 'id' | 'threadRun'>, run = t.threadRun ?? 0): string => `${t.id}.s${run}`
/** Les fils sonnent à des heures différentes de la journée, pas tous d'un coup. */
export const THREAD_HOURS = [10, 13, 16, 19] as const
/** À partir de cette heure, le rappel d'un fil en attente se cale sur le lendemain, pour resonner même sans ouvrir le Cockpit. */
const THREAD_NIGHT = 21

/** Quand le rappel d'un fil sonne : le jour où il passe en attente, puis chaque jour ; un report choisi l'emporte. */
export function threadReminderAt(t: Task, hour: number, now: Date): Date {
  if (t.dueAt && new Date(t.dueAt) > now) return new Date(t.dueAt)
  const from = t.dueAt && new Date(t.dueAt) > threadDueDay(t) ? startOfDay(new Date(t.dueAt)) : threadDueDay(t)
  const today = startOfDay(now)
  const day = from > today ? from : now.getHours() >= THREAD_NIGHT ? addDays(today, 1) : today
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour)
}

function threadReminders(threads: Task[], now: Date): OutgoingReminder[] {
  const make = (t: Task, run: number, done: boolean, dueAt?: string): OutgoingReminder => {
    const base = { ccid: threadCcid(t, run), list: TASKS_LIST, priority: 'Moyenne' as const, dueAt, done, title: clean(t.title) }
    return { ...base, hash: shortHash(JSON.stringify(base)) }
  }
  const out: OutgoingReminder[] = []
  const live = (t: Task) => t.status === 'active' && !t.deletedAt
  // L'heure suit l'ordre de création : elle ne change pas quand un autre fil est relancé
  threads.filter(live).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .forEach((t, i) => out.push(make(t, t.threadRun ?? 0, false, threadReminderAt(t, THREAD_HOURS[i % THREAD_HOURS.length], now).toISOString())))
  // Tours finis (séance notée dans le Cockpit) et fils fermés : leurs rappels se cochent
  for (const t of threads) {
    const run = t.threadRun ?? 0
    for (let k = live(t) ? run - 1 : run; k >= Math.max(0, run - 2); k--) out.push(make(t, k, true))
  }
  return out
}

export interface ExportInput {
  tasks: Task[]
  lists: List[]
  listItems: ListItem[]
  /** V0.66 : tâches et fils dont Bark se charge. Leur rappel reste dans la liste, sans sonner (Cockpit Sync V0.24). */
  silent?: (t: Task) => boolean
  /** V0.83 : Bark est coupé, c'est Rappels qui fait sonner. */
  rings?: boolean
}

/** Le même rappel, muet : ni heure qui sonne, ni relance. */
function muted(r: OutgoingReminder): OutgoingReminder {
  const { hash: _, ...rest } = r
  const base = { ...rest, options: 'muet' }
  return { ...base, hash: shortHash(JSON.stringify(base)) }
}

/**
 * Sélectionne ce qui part vers Rappels :
 * - tâches actives Important et/ou Urgent, ou datées ;
 * - fils continus, chacun à son heure (`threadReminders`) ;
 * - tâches terminées/supprimées déjà exportées (pour les cocher côté Rappels) ;
 * - items non cochés des listes miroirs (+ items cochés déjà exportés).
 */
export function selectForExport(input: ExportInput, now: Date): OutgoingReminder[] {
  const out: OutgoingReminder[] = []
  for (const t of input.tasks) {
    const exported = Boolean(t.remindersHash)
    const live = t.status === 'active' && !t.deletedAt && t.kind !== 'thread' && (t.importance >= 2 || t.urgency >= 2 || Boolean(t.dueAt))
    if (live) out.push(taskReminder(t, now, input.rings))
    else if (exported) out.push({ ...taskReminder({ ...t, status: 'done' }, now) })
    // Le rappel d'avant se coche, s'il ne l'était pas encore
    if (exported && t.reopened && t.kind !== 'thread') out.push(taskReminder({ ...t, status: 'done', reopened: t.reopened - 1 }, now))
  }
  out.push(...threadReminders(input.tasks.filter((t) => t.kind === 'thread'), now))
  if (input.silent) {
    const byId = new Map(input.tasks.map((t) => [t.id, t]))
    out.forEach((r, i) => {
      const t = byId.get(idOfCcid(r.ccid))
      if (!r.done && r.dueAt && t && input.silent!(t)) out[i] = muted(r)
    })
  }
  const lists = new Map(input.lists.filter((l) => l.mirrorToReminders && !l.deletedAt).map((l) => [l.id, l]))
  for (const it of input.listItems) {
    const l = lists.get(it.listId)
    if (!l) continue
    if (it.deletedAt && !it.externalId) continue
    const done = it.done || Boolean(it.deletedAt)
    if (done && !it.externalId && !it.doneAt) continue
    const make = (ccid: string, done: boolean): OutgoingReminder => {
      const base = { ccid, list: clean(l.name), priority: 'Aucune' as const, dueAt: undefined, done, title: clean(it.text) }
      return { ...base, hash: shortHash(JSON.stringify(base)) }
    }
    out.push(make(itemCcid(it), done))
    if (it.reopened) out.push(make(itemCcid(it, it.reopened - 1), true))
  }
  return out
}

/**
 * `listNames` : listes Rappels qui appartiennent au Cockpit (ligne « #lists: »).
 * Le script Scriptable s'en sert pour savoir quelles listes surveiller, même vides.
 */
export function buildExportPacket(items: OutgoingReminder[], now: Date, listNames?: string[]): string {
  // Échéance en heure locale « yyyy-MM-dd HH:mm » : format que l'action Raccourcis « Obtenir les dates » comprend.
  const lines = items.map((r) => [`ccid:${r.ccid}`, r.list, r.options ? `${r.priority};${r.options}` : r.priority, r.dueAt ? format(new Date(r.dueAt), 'yyyy-MM-dd HH:mm') : '', r.done ? '1' : '0', r.title].join('|'))
  const head = [`${BRIDGE_HEADER} TO_REMINDERS ${now.toISOString()}`]
  if (listNames) head.push(`#lists:${[...new Set([INBOX_LIST, TASKS_LIST, ...listNames.map(clean)])].join('|')}`)
  return [...head, ...lines].join('\n')
}

const TRUE = new Set(['1', 'oui', 'yes', 'true', 'vrai'])

function parseId(raw: string): { ccid?: string; ccin?: string } {
  const m = raw.match(/cc(id|in):([A-Za-z0-9._-]+)/)
  if (!m) return {}
  return m[1] === 'id' ? { ccid: m[2] } : { ccin: m[2] }
}

/**
 * Lit un paquet venu du presse-papier. Tolérant :
 * - format ligne à ligne COCKPIT/1 TO_COCKPIT ;
 * - JSON { format: 'cockpit-reminders', items: [...] } ;
 * - texte libre (chaque ligne non vide = une capture Inbox).
 */
export function parseImportPacket(text: string): { kind: 'packet' | 'plain'; items: IncomingReminder[] } {
  const trimmed = text.trim()
  if (!trimmed) return { kind: 'plain', items: [] }
  if (trimmed.startsWith('{')) {
    try {
      const j = JSON.parse(trimmed) as { format?: string; items?: Array<Record<string, unknown>> }
      if (j.format === 'cockpit-reminders' && Array.isArray(j.items)) {
        return {
          kind: 'packet',
          items: j.items.map((i) => ({
            list: reminderListName(String(i.list ?? INBOX_LIST)),
            done: TRUE.has(String(i.done).toLowerCase()),
            title: String(i.title ?? '').trim(),
            ...parseId(`${i.ccid ? `ccid:${i.ccid}` : ''} ${i.ccin ? `ccin:${i.ccin}` : ''} ${i.notes ?? ''}`),
          })).filter((i) => i.title),
        }
      }
    } catch {
      /* on retombe sur le texte libre */
    }
  }
  const lines = trimmed.split(/\r?\n/)
  if (lines[0].startsWith(BRIDGE_HEADER)) {
    const items: IncomingReminder[] = []
    let at: string | undefined
    for (const line of lines.slice(1)) {
      if (line.startsWith('#at ')) at = line.slice(4).trim()
      if (!line.trim() || line.startsWith('#')) continue
      const parts = line.split('|')
      if (parts.length < 4) continue
      const [list, done, id, ...rest] = parts
      // U+2029 : retour à la ligne d'un long rappel (PDF partagé), encodé par Cockpit Sync V0.12
      const title = rest.join('|').replace(/\u2029/g, '\n').trim()
      if (!title) continue
      items.push({ list: reminderListName(list), done: TRUE.has(done.trim().toLowerCase()), title, ...parseId(id), ...(at ? { at } : {}) })
    }
    return { kind: 'packet', items }
  }
  return {
    kind: 'plain',
    items: lines.map((l) => l.trim()).filter(Boolean).map((title) => ({ list: INBOX_LIST, done: false, title })),
  }
}

export interface ImportContext {
  /** externalId déjà connus (Inbox + items de liste). */
  knownExternalIds: Set<string>
  tasks: Map<string, Pick<Task, 'id' | 'status'> & Partial<Pick<Task, 'kind' | 'threadRun' | 'reopened' | 'deletedAt'>>>
  listItems: Map<string, Pick<ListItem, 'id' | 'done'> & Partial<Pick<ListItem, 'reopened' | 'deletedAt'>>>
  /** nom de liste Rappels (« Courses ») → id de liste Cockpit */
  listsByReminderName: Map<string, string>
}

export interface ImportPlan {
  captures: Array<{ text: string; externalId?: string; at?: string }>
  completeTasks: string[]
  /** Fils dont le rappel du tour en cours a été coché : une séance chacun. */
  sessions: string[]
  checkItems: string[]
  newListItems: Array<{ listId: string; text: string; externalId?: string }>
  /** V1.04 : quand chaque case a été cochée, au plus tard : le premier dépôt qui la porte (identifiant de la tâche ou de l'élément → heure). */
  at: Record<string, string>
  skipped: number
}

/** Fonction pure : décide quoi faire de chaque rappel, sans doublon. */
export function planImport(items: IncomingReminder[], ctx: ImportContext): ImportPlan {
  const plan: ImportPlan = { captures: [], completeTasks: [], sessions: [], checkItems: [], newListItems: [], at: {}, skipped: 0 }
  const seen = new Set<string>()
  // V1.04 : Rappels renvoie une case cochée à chaque passage, pendant 7 jours, et l'app relève plusieurs dépôts d'un coup :
  // la même case comptait alors deux fois (deux séances pour une, deux prochaines occurrences)
  const once = (ids: string[], id: string, at?: string) => {
    if (ids.includes(id)) { plan.skipped++; return }
    ids.push(id)
    if (at) plan.at[id] = at
  }
  for (const it of items) {
    if (it.ccid) {
      const run = it.ccid.match(/^(.+)\.s(\d+)$/)
      if (run) {
        // Rappels renvoie un rappel coché pendant 7 jours : seul le tour en cours compte, une seule fois
        const th = ctx.tasks.get(run[1])
        if (it.done && th?.kind === 'thread' && th.status === 'active' && (th.threadRun ?? 0) === Number(run[2])) once(plan.sessions, th.id, it.at)
        else plan.skipped++
        continue
      }
      const t = ctx.tasks.get(idOfCcid(it.ccid))
      const li = ctx.listItems.get(idOfCcid(it.ccid))
      // Seul le dernier rappel d'une tâche ou d'un élément compte, et ce qui est supprimé ne revient pas
      if (it.done && t && t.status !== 'done' && !t.deletedAt && taskCcid(t) === it.ccid) once(plan.completeTasks, t.id, it.at)
      else if (it.done && li && !li.done && !li.deletedAt && itemCcid(li) === it.ccid) once(plan.checkItems, li.id, it.at)
      else plan.skipped++
      continue
    }
    const key = it.ccin ? `ccin:${it.ccin}` : `${it.list}|${it.title}`
    if (seen.has(key) || ctx.knownExternalIds.has(key)) { plan.skipped++; continue }
    seen.add(key)
    const listId = ctx.listsByReminderName.get(it.list)
    if (listId) {
      if (it.done) { plan.skipped++; continue }
      plan.newListItems.push({ listId, text: it.title, externalId: key })
    } else {
      plan.captures.push({ text: it.title, externalId: key, ...(it.at ? { at: it.at } : {}) })
    }
  }
  return plan
}
