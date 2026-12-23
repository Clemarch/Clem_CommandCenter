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
 *   ccid:<uuid>|<liste Rappels>|<priorité Haute/Moyenne/Basse/Aucune, suivie d'options « ;r5 » (relance 5 min après) et « ;alarme » (sonnerie)>|<échéance « 2026-12-07 09:00 » heure locale, ou vide>|<fait 1/0>|<titre>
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
import { quadrant, quietUntil } from '../domain/rules/matrix'
import { atHour } from '../domain/rules/time'
import { addDays, format } from 'date-fns'

export const BRIDGE_HEADER = 'COCKPIT/1'
/**
 * Noms des listes dans l'app Rappels : les mêmes que dans le Cockpit, sans préfixe
 * (« Courses », « Cadeaux Inoushka »), plus « Inbox » (captures) et « Tâches ».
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

function taskReminder(t: Task, now: Date): OutgoingReminder {
  const q = quadrant(t)
  const priority: ReminderPriority = q === 'IU' ? 'Haute' : q === 'I' ? 'Moyenne' : q === 'U' ? 'Basse' : 'Aucune'
  let due: string | undefined
  // V0.44.1 : sans date, l'échéance est la création de la tâche (stable). Avec « maintenant », le paquet changeait
  // à chaque minute : Rappels recevait un nouveau dépôt à chaque synchro, et un test échouait à cheval sur une minute.
  if (q === 'IU') due = t.dueAt ?? t.hardDeadline ?? t.windowStart ?? t.createdAt ?? now.toISOString()
  else if (q === 'I') {
    const next9 = atHour(now) > now ? atHour(now) : atHour(addDays(now, 1))
    // Échéance lointaine : premier rappel quand la tâche remonte dans le Cockpit, pas chaque matin d'ici là
    const quiet = quietUntil(t, now)
    due = t.dueAt && new Date(t.dueAt) > now ? t.dueAt : (quiet ? atHour(quiet) : next9).toISOString()
  } else if (q === 'U') due = t.windowStart ?? t.dueAt
  else due = t.dueAt
  // Champs ajoutés par la V0.3 (relance et sonnerie) : lus sans dépendre de leur déclaration.
  const extra = t as Task & { followUpMin?: number; alarm?: boolean }
  const opts: string[] = []
  if (due && extra.followUpMin && extra.followUpMin > 0) opts.push(`r${Math.round(extra.followUpMin)}`)
  if (due && extra.alarm) opts.push('alarme')
  const base = { ccid: t.id, list: TASKS_LIST, priority, ...(opts.length ? { options: opts.join(';') } : {}), dueAt: due, done: t.status === 'done', title: clean(t.title) }
  return { ...base, hash: shortHash(JSON.stringify(base)) }
}

export interface ExportInput {
  tasks: Task[]
  lists: List[]
  listItems: ListItem[]
}

/**
 * Sélectionne ce qui part vers Rappels :
 * - tâches actives Important et/ou Urgent, ou datées ;
 * - tâches terminées/supprimées déjà exportées (pour les cocher côté Rappels) ;
 * - items non cochés des listes miroirs (+ items cochés déjà exportés).
 */
export function selectForExport(input: ExportInput, now: Date): OutgoingReminder[] {
  const out: OutgoingReminder[] = []
  for (const t of input.tasks) {
    const exported = Boolean(t.remindersHash)
    const live = t.status === 'active' && !t.deletedAt && t.kind !== 'thread' && (t.importance >= 2 || t.urgency >= 2 || Boolean(t.dueAt))
    if (live) out.push(taskReminder(t, now))
    else if (exported) out.push({ ...taskReminder({ ...t, status: 'done' }, now) })
  }
  const lists = new Map(input.lists.filter((l) => l.mirrorToReminders && !l.deletedAt).map((l) => [l.id, l]))
  for (const it of input.listItems) {
    const l = lists.get(it.listId)
    if (!l) continue
    if (it.deletedAt && !it.externalId) continue
    const done = it.done || Boolean(it.deletedAt)
    if (done && !it.externalId && !it.doneAt) continue
    const base = { ccid: it.id, list: clean(l.name), priority: 'Aucune' as const, dueAt: undefined, done, title: clean(it.text) }
    out.push({ ...base, hash: shortHash(JSON.stringify(base)) })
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
    for (const line of lines.slice(1)) {
      if (!line.trim() || line.startsWith('#')) continue
      const parts = line.split('|')
      if (parts.length < 4) continue
      const [list, done, id, ...rest] = parts
      // U+2029 : retour à la ligne d'un long rappel (PDF partagé), encodé par Cockpit Sync V0.12
      const title = rest.join('|').replace(/\u2029/g, '\n').trim()
      if (!title) continue
      items.push({ list: reminderListName(list), done: TRUE.has(done.trim().toLowerCase()), title, ...parseId(id) })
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
  tasks: Map<string, Pick<Task, 'id' | 'status'>>
  listItems: Map<string, Pick<ListItem, 'id' | 'done'>>
  /** nom de liste Rappels (« Courses ») → id de liste Cockpit */
  listsByReminderName: Map<string, string>
}

export interface ImportPlan {
  captures: Array<{ text: string; externalId?: string }>
  completeTasks: string[]
  checkItems: string[]
  newListItems: Array<{ listId: string; text: string; externalId?: string }>
  skipped: number
}

/** Fonction pure : décide quoi faire de chaque rappel, sans doublon. */
export function planImport(items: IncomingReminder[], ctx: ImportContext): ImportPlan {
  const plan: ImportPlan = { captures: [], completeTasks: [], checkItems: [], newListItems: [], skipped: 0 }
  const seen = new Set<string>()
  for (const it of items) {
    if (it.ccid) {
      const t = ctx.tasks.get(it.ccid)
      const li = ctx.listItems.get(it.ccid)
      if (it.done && t && t.status !== 'done') plan.completeTasks.push(t.id)
      else if (it.done && li && !li.done) plan.checkItems.push(li.id)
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
      plan.captures.push({ text: it.title, externalId: key })
    }
  }
  return plan
}
