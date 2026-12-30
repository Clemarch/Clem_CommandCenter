/**
 * V0.95 : les mini tags sous la case « Dis à Jarvis quoi en faire ». Seuls, ils rangent l'élément tel quel, sans IA.
 * Avec une phrase, ils disent à Jarvis où la ranger.
 */
import type { InboxItem, TriageTarget } from '../../db/types'
import { currentDb, triageInboxMany } from '../actions'
import { destOf, forgetLastChoice, noteChoice } from './choices'
import type { Command } from './parse'
import type { JarvisResult } from './run'

export interface Tag { target: TriageTarget | 'event'; refId?: string; name?: string }

export const TAG_LABEL: Record<Tag['target'], string> = { task: 'Tâche', event: 'Agenda', note: 'Note', list: 'Liste', resolution: 'Suivi' }
/** « Tâche + Courses » */
export const tagNames = (tags: Tag[]): string => tags.map((t) => t.name ?? TAG_LABEL[t.target]).join(' + ')

/** Ce que l'IA lit des tags, à côté de la phrase. */
export function tagOrder(tags: Tag[]): string {
  const say = (t: Tag) => ({ task: 'une tâche', event: 'un événement de l’agenda', note: 'une note', list: `la liste « ${t.name} »`, resolution: `le suivi « ${t.name} »` })[t.target]
  return `(Il a choisi où ranger : ${tags.map(say).join(' et ')}. Fais exactement ça, une action pour chacun, et rien d'autre.)`
}

const KINDS: Record<Tag['target'], Command['kind'][]> = { task: ['task'], event: ['event'], note: ['note'], list: ['listAdd'], resolution: ['increment'] }
/** Ce qui ne fait qu'ajouter : Annuler suffit à revenir en arrière. */
const ADDS = new Set<Command['kind']>(['task', 'event', 'note', 'list', 'listAdd', 'increment', 'project'])
export const onlyAdds = (cmds: Command[]): boolean => cmds.every((c) => ADDS.has(c.kind))

const goesTo = (c: Command, t: Tag): boolean => KINDS[t.target].includes(c.kind)
  && (c.kind !== 'listAdd' || !t.refId || c.listId === t.refId) && (c.kind !== 'increment' || !t.refId || c.resolutionId === t.refId)
/** Les actions vont là où tu l'as dit : aucun tag oublié, rien rangé ailleurs. */
export const fitsTags = (cmds: Command[], tags: Tag[]): boolean =>
  !tags.length || (tags.every((t) => cmds.some((c) => goesTo(c, t))) && cmds.every((c) => tags.some((t) => goesTo(c, t))))

const DONE: Record<TriageTarget, string> = { task: 'Tâche créée', list: 'Ajouté à la liste', note: 'Note créée', resolution: 'Suivi +1' }

/** Des tags sans phrase : rangé tel quel. L'agenda a besoin d'une date : elle est lue dans le texte. */
export async function fileByTags(item: InboxItem, tags: Tag[]): Promise<JarvisResult> {
  if (tags.length === 1 && tags[0].target === 'event') {
    const text = (item.text ?? '').replace('\n— lu sur l’image —\n', '\n').replace(/^Jarvis [^\n]*\n---\n/, '').trim()
    if (!text) return { ok: false, message: 'Rien à lire ici : écris le jour et l’heure' }
    const { routeTo } = await import('./dest')
    return routeTo(text, 'event', { inboxId: item.id })
  }
  const picks = tags.flatMap((t) => (t.target === 'event' ? [] : [{ target: t.target, refId: t.refId }]))
  const db = currentDb()
  const r = await triageInboxMany(item.id, picks)
  // V0.77 : rangé à la main : c'est aussi un choix, dont Jarvis peut tirer une règle
  const lists = (await db.lists.toArray()).map((l) => ({ id: l.id, slug: l.slug, name: l.name }))
  const as = picks[0].target === 'list' ? { kind: 'listAdd', listId: picks[0].refId } : { kind: picks[0].target }
  const dest = destOf([as as unknown as Command], { lists, projects: [] })
  await noteChoice(item.aiPlan, dest)
  const undo = item.aiPlan?.fiche && item.aiPlan.first !== undefined && dest ? async () => { await r.undo(); await forgetLastChoice() } : r.undo
  const first = r.created[0]
  const screen: JarvisResult['screen'] = first.type === 'task' ? { kind: 'task', id: first.id } : first.type === 'note' ? { kind: 'note', id: first.id } : first.type === 'list' && first.refId ? { kind: 'list', id: first.refId } : undefined
  return { ok: true, message: r.created.length > 1 ? `Rangé à ${r.created.length} endroits` : DONE[first.type], undo, screen }
}
