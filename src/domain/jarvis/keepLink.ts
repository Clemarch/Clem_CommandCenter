/**
 * V0.81 : ce qu'on garde d'un lien partagé. Un élément de liste porte toujours l'adresse d'où il vient, et ce que Jarvis
 * a lu va dans l'élément : pas de note à part, perdue sans projet, pour un Reel qu'on voulait seulement garder.
 */
import type { ListItem, Note } from '../../db/types'
import { currentDb } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import { nowIso } from '../../lib/ids'
import { sharedNote } from './capture'
import { PAGE_HEAD } from './link'
import type { Command, RichItem } from './parse'

/** L'adresse du lien lu en tête d'un contenu, même quand du texte le précède. */
export const pageUrl = (contenu: string): string | undefined => contenu.match(new RegExp(PAGE_HEAD.source, 'm'))?.[1] ?? contenu.match(/^\[Lien : (https?:\/\/\S+)\]/m)?.[1]

/** Ce que la capture apporte aux éléments de liste proposés : la photo elle-même, ou le lien d'origine. */
export function withSource(cmds: Command[], src: { attachmentId?: string; url?: string }): Command[] {
  if (!src.attachmentId && !src.url) return cmds
  return cmds.map((c) => {
    if (c.kind !== 'listAdd') return c
    const rich = c.items.map((_, i): RichItem => {
      const r = c.rich?.[i] ?? {}
      return { ...r, ...(src.attachmentId && !r.attachmentId ? { attachmentId: src.attachmentId } : {}), ...(src.url && !r.url ? { url: src.url } : {}) }
    })
    return { ...c, rich }
  })
}

const SOURCE_LINE = /\n*^Source\s*:.*$/gim
/** Une note de savoir se relit pour elle-même : elle reste une note. */
const KNOWLEDGE = /\b(?:astuces?|conseils?|avis|infos?|guide|recette|tuto\w*|m[ée]thode)\b/i
const ASKED = /\b(?:notes?|astuces?|avis|recettes?|r[ée]sum\w*|synth[èe]se)\b/i
/** Des choses à acheter, lire ou écouter : l'élément suffit, même quand un projet existe. */
const THINGS = new Set<string | undefined>(['item', 'link', 'idea', 'product', 'book', 'music', 'video'])

/** Un champ de texte ne met pas en forme le Markdown : « ## À retenir » devient « À retenir : ». */
const plain = (md: string) => md.replace(/^#+\s*(.+?)\s*:?\s*$/gm, '$1 :').replace(/\*\*(.+?)\*\*/g, '$1').trim().slice(0, 4000)
/** Une page sans récap n'est reprise que si elle est courte (une légende, un lieu) : pas un article entier. */
const SHORT = 1200

/** V0.82 : ce que la note de ce lien aurait contenu, pour la description de l'élément : le récap, ou le texte s'il est court. */
export function pageDescription(contenu: string): string | undefined {
  const at = contenu.search(new RegExp(PAGE_HEAD.source, 'm'))
  if (at < 0) return undefined
  const read = sharedNote(contenu.slice(at))
  const body = plain((read?.body ?? '').replace(SOURCE_LINE, ''))
  return body && (/^Récap :\n/m.test(contenu) || body.length <= SHORT) ? body : undefined
}

/** Tout ce qu'un lien lu apporte : son adresse sur chaque élément, pas de note en double, et sa description complète. */
export function keepLink(cmds: Command[], src: { attachmentId?: string; url?: string; contenu: string; said?: string }): Command[] {
  const linked = withSource(cmds, src)
  if (!src.url) return linked
  const kept = foldNotes(linked, src.said)
  const lists = kept.filter((c) => c.kind === 'listAdd')
  // Plusieurs éléments, ou une note à part : le récap entier sur chacun serait une répétition
  if (lists.length !== 1 || lists[0].items.length !== 1 || lists[0].rich?.[0]?.notes || kept.some((c) => c.kind === 'note' || c.kind === 'noteEdit')) return kept
  const notes = pageDescription(src.contenu)
  return notes ? kept.map((c) => (c.kind === 'listAdd' ? { ...c, rich: [{ ...c.rich?.[0], notes }] } : c)) : kept
}

/** La note qui raconte la même chose que l'élément de liste entre dans l'élément. `said` : ta consigne, qui peut demander une note. */
export function foldNotes(cmds: Command[], said = ''): Command[] {
  const kinds = cmds.flatMap((c) => (c.kind === 'listAdd' ? c.items.map((_, i) => c.rich?.[i]?.kind) : []))
  if (!kinds.length || kinds.includes('recipe') || ASKED.test(said)) return cmds
  const things = kinds.every((k) => THINGS.has(k))
  const folds = (c: Command): c is Extract<Command, { kind: 'note' }> => c.kind === 'note' && !KNOWLEDGE.test(c.title) && (things || (!c.projectId && !c.newProject))
  const text = cmds.filter(folds).map((n) => pageDescription(n.body) ?? plain(n.body.replace(SOURCE_LINE, ''))).filter(Boolean).join('\n\n')
  const left = cmds.filter((c) => !folds(c))
  if (left.length === cmds.length) return cmds
  const uses = left.some((c) => 'newProject' in c && c.newProject)
  return left.filter((c) => c.kind !== 'project' || uses).map((c) => (c.kind !== 'listAdd' || !text ? c
    : { ...c, rich: c.items.map((_, i) => ({ ...c.rich?.[i], notes: [c.rich?.[i]?.notes, text].filter(Boolean).join('\n\n') })) }))
}

const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 3000
const linkOf = (body: string) => body.match(/^Source\s*:.*?(https?:\/\/\S+)/im)?.[1]

/**
 * Une fois : les éléments rangés sans leur lien le retrouvent. L'élément et sa note sont nés au même instant, du même
 * partage : la note entre dans l'élément. Sans note, le lien vient de l'entrée de l'Inbox. Annuler remet tout.
 */
export async function repairLostLinks(): Promise<{ count: number; example?: string; undo: Undo }> {
  const db = currentDb()
  const log = new UndoLog()
  const [items, notes, inbox] = await Promise.all([
    db.listItems.filter((i) => !i.deletedAt && !i.url && !i.attachmentId && !i.noteId).toArray(),
    db.notes.filter((n) => !n.deletedAt && !n.projectId && !n.attachmentIds.length && Boolean(linkOf(n.body))).toArray(),
    db.inbox.filter((i) => i.status === 'triaged' && Boolean(i.aiPlan)).toArray(),
  ])
  let count = 0
  let example: string | undefined
  const give = async (i: ListItem, patch: Partial<ListItem>) => {
    await log.track(db.listItems, i.id)
    await db.listItems.update(i.id, { ...patch, updatedAt: nowIso() })
    count++
    example ??= i.text
  }
  // Un « ] » était resté collé à l'adresse : le lien ne s'ouvrait pas
  for (const i of await db.listItems.filter((x) => !x.deletedAt && Boolean(x.url?.endsWith(']'))).toArray()) await give(i, { url: i.url!.slice(0, -1) })
  const used = new Set<string>()
  for (const n of notes as Note[]) {
    const twins = items.filter((i) => !used.has(i.id) && near(i.createdAt, n.createdAt))
    if (twins.length !== 1 || twins[0].kind === 'recipe' || KNOWLEDGE.test(n.title)) continue
    const [i] = twins
    used.add(i.id)
    await give(i, { url: linkOf(n.body), notes: [i.notes, plain(n.body.replace(SOURCE_LINE, ''))].filter(Boolean).join('\n\n') })
    await log.track(db.notes, n.id)
    await db.notes.update(n.id, { deletedAt: nowIso(), updatedAt: nowIso() })
  }
  for (const e of inbox) {
    const url = pageUrl(e.aiPlan!.source ?? e.text ?? '') ?? e.url?.replace(/\]$/, '')
    if (!url) continue
    const names = new Set((e.aiPlan!.commands as Command[]).flatMap((c) => (c.kind === 'listAdd' ? c.items : [])))
    for (const i of items) if (!used.has(i.id) && names.has(i.text) && near(i.createdAt, e.updatedAt)) { used.add(i.id); await give(i, { url }) }
  }
  return { count, ...(example ? { example } : {}), undo: () => log.undo() }
}
