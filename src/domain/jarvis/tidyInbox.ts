/**
 * V0.78 : vider l'Inbox en quelques décisions. Ce que Jarvis a déjà compris est regroupé (à jeter, dans tes listes, à faire,
 * en notes) : tu acceptes un groupe entier, sauf ce que tu décoches. Ce qui a un doute ou un choix reste à part, un par un.
 * Le regroupement ne coûte rien ; seuls les éléments jamais compris passent par l'IA, sans jamais rien ranger d'eux-mêmes.
 */
import type { InboxItem } from '../../db/types'
import { currentDb, dismissInbox, getMeta, setMeta } from '../actions'
import { MAIL_CONSIGNE, onlyPhotoName, splitCapture } from './capture'
import { destOf } from './choices'
import { lineCtx } from './editable'
import { applyInboxPlan, proposeInbox } from './inbox'
import { alreadyKept, keptThings, type KeptThing } from './kin'
import type { Command, Ctx } from './parse'
import type { JarvisResult } from './run'

export type GroupKey = 'drop' | 'lists' | 'todo' | 'notes'
export interface TidyRow { id: string; label: string; detail: string }
export interface TidyGroup { key: GroupKey; title: string; verb: string; rows: TidyRow[] }
export interface Tidy { groups: TidyGroup[]; /** À regarder un par un : un doute, un choix, ou rien de proposé. */ rest: number }

const GROUPS: Array<{ key: GroupKey; title: string; verb: string }> = [
  { key: 'drop', title: 'Périmé ou déjà gardé', verb: 'Jeter' },
  { key: 'lists', title: 'Dans tes listes', verb: 'Ranger' },
  { key: 'todo', title: 'À faire et à l’agenda', verb: 'Ajouter' },
  { key: 'notes', title: 'En notes', verb: 'Garder' },
]
/** En dessous, trier un par un va aussi vite. */
export const TIDY_MIN = 4

const labelOf = (i: InboxItem) => (i.aiPlan?.fiche?.title ?? i.aiPlan?.summary ?? i.text ?? '').split('\n')[0].slice(0, 90)

function groupOf(plan: NonNullable<InboxItem['aiPlan']>, things: KeptThing[], names: Pick<Ctx, 'lists' | 'projects'>, now: Date): { key: GroupKey; detail: string } | null {
  const cmds = plan.commands as Command[]
  if (!cmds.length) return null
  const events = cmds.filter((c) => c.kind === 'event')
  if (events.length === cmds.length && events.every((e) => Date.parse(e.end ?? e.start) < now.getTime() - (e.allDay ? 864e5 : 0))) return { key: 'drop', detail: 'La date est passée' }
  const adds = cmds.filter((c) => c.kind === 'listAdd')
  if (adds.length === cmds.length) {
    const twice = alreadyKept(cmds, things)
    if (new Set(twice.map((t) => t.label.toLowerCase())).size >= adds.reduce((n, c) => n + c.items.length, 0)) return { key: 'drop', detail: `Déjà dans « ${twice[0].where} »` }
  }
  if (plan.choices || plan.warning || plan.doubts?.length) return null
  const detail = destOf(cmds, names)
  if (adds.length) return { key: 'lists', detail }
  if (cmds.some((c) => c.kind === 'event' || c.kind === 'task')) return { key: 'todo', detail }
  return cmds.some((c) => c.kind === 'note') ? { key: 'notes', detail } : null
}

export async function tidyInbox(now: Date = new Date()): Promise<Tidy> {
  const [items, things, names] = await Promise.all([currentDb().inbox.where('status').equals('new').toArray(), keptThings(), lineCtx()])
  const rows = new Map<GroupKey, TidyRow[]>()
  let rest = 0
  for (const i of items) {
    const g = i.aiPlan ? groupOf(i.aiPlan, things, names, now) : null
    if (!g) { rest++; continue }
    rows.set(g.key, [...(rows.get(g.key) ?? []), { id: i.id, label: labelOf(i), detail: g.detail.replace(/^la liste /, '') }])
  }
  return { groups: GROUPS.flatMap((g) => (rows.has(g.key) ? [{ ...g, rows: rows.get(g.key)! }] : [])), rest }
}

/** Une décision : tout le groupe, sauf ce que tu as décoché. Un seul Annuler. */
export async function applyGroup(key: GroupKey, ids: string[]): Promise<JarvisResult> {
  const undos: Array<() => Promise<void>> = []
  let failed = 0
  for (const id of ids) {
    if ((await currentDb().inbox.get(id))?.status !== 'new') continue
    if (key === 'drop') { undos.push(await dismissInbox(id)); continue }
    const r = await applyInboxPlan(id)
    if (r.ok) { if (r.undo) undos.push(r.undo) } else failed++
  }
  const n = undos.length
  const did = `${n} élément${n > 1 ? 's' : ''} ${key === 'drop' ? 'jeté' : 'rangé'}${n > 1 ? 's' : ''}`
  return { ok: n > 0, message: failed ? `${did}, ${failed} à reprendre dans l’Inbox` : did, ...(n ? { undo: async () => { for (const u of undos.reverse()) await u() } } : {}) }
}

/** Les éléments jamais compris, que l'IA peut regarder. Un e-mail attend que tu demandes son analyse. */
export async function untouched(): Promise<InboxItem[]> {
  return (await currentDb().inbox.where('status').equals('new').toArray())
    .filter((i) => i.autoTried && !i.aiPlan && i.text?.trim() && !onlyPhotoName(i) && splitCapture(i.text)?.consigne !== MAIL_CONSIGNE)
}
const MAX_ASK = 20
/** Demande une proposition pour chacun, l'un après l'autre. Rend le nombre d'éléments compris. */
export async function prepareTidy(): Promise<number> {
  let n = 0
  for (const i of (await untouched()).slice(0, MAX_ASK)) {
    const r = await proposeInbox(i.id).catch(() => null)
    // Réseau coupé ou IA en panne : le reste attendra
    if (!r) break
    if ((await currentDb().inbox.get(i.id))?.aiPlan) n++
  }
  return n
}

const LAST = 'tidyAskedAt'
/** Une fois par semaine, quand l'Inbox s'est remplie : Jarvis prépare les groupes et le dit. */
export async function weeklyTidy(now: Date = new Date()): Promise<JarvisResult | null> {
  if (now.getTime() - Date.parse((await getMeta<string>(LAST)) ?? '1970-01-01') < 7 * 864e5) return null
  if ((await currentDb().inbox.where('status').equals('new').count()) < TIDY_MIN) return null
  await setMeta(LAST, now.toISOString())
  if ((await getMeta<boolean>('autoFile')) !== false) await prepareTidy()
  const t = await tidyInbox(now)
  const n = t.groups.reduce((s, g) => s + g.rows.length, 0)
  if (n < TIDY_MIN) return null
  return { ok: true, message: `Ton Inbox peut se vider en ${t.groups.length} décision${t.groups.length > 1 ? 's' : ''} : ${n} éléments sont prêts`, screen: { kind: 'inbox' } }
}
