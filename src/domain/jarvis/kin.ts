/**
 * V0.77 : ce que tu as déjà gardé de semblable à un contenu reçu (éléments de liste, notes, tâches), pour que Jarvis relie
 * au lieu d'ajouter dans son coin, et ne garde pas deux fois la même chose.
 * Deux recherches se complètent : les mots, sur l'iPhone, et le sens, avec les vecteurs déjà utilisés pour les documents.
 * Une note verrouillée, ou les notes quand tu ne les partages pas avec l'IA, n'y sont pas.
 */
import type { ID, ListItem, ListItemInfo } from '../../db/types'
import { currentDb, getMeta } from '../actions'
import { stripAccents } from '../../lib/text'
import { aiBlocked } from '../docLock'
import { bySense, embed } from '../docIndex'
import { getTrips } from '../tripImport'
import type { Command } from './parse'
import { nearest } from './recall'

export interface KeptThing {
  id: ID
  type: 'listItem' | 'note' | 'task'
  label: string
  /** Où le trouver : la liste, le projet. */
  where?: string
  /** La liste de l'élément, pour l'ouvrir. */
  listId?: ID
  url?: string
  stamp: string
  /** Ce qu'on compare. */
  text: string
  /** Ce qu'on en dit à l'IA. */
  line: string
}
/** Un lien affiché sur la fiche. */
export interface KinLink { type: KeptThing['type']; id: ID; label: string; where?: string; listId?: ID }

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const info = (i?: ListItemInfo) => (i ? [i.address, i.hours, i.price, i.author, i.when, i.where].filter(Boolean).join(', ') : '')

/** Tout ce que tu as gardé et que l'IA peut voir. */
export async function keptThings(): Promise<KeptThing[]> {
  const db = currentDb()
  const [items, lists, notes, tasks, projects, blocked, trips, shareNotes] = await Promise.all([
    db.listItems.filter((i) => !i.deletedAt).toArray(), db.lists.filter((l) => !l.deletedAt).toArray(), db.notes.filter((n) => !n.deletedAt).toArray(),
    db.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), aiBlocked(), getTrips(), getMeta<boolean>('aiReadNotes'),
  ])
  const listOf = new Map(lists.map((l) => [l.id, l.name]))
  const projectOf = new Map(projects.map((p) => [p.id, p.name]))
  // Les pages d'un carnet de voyage sont un programme, pas quelque chose que tu as gardé
  const program = new Set(Object.values(trips).flatMap((t) => Object.values(t.notes ?? {})))
  const itemLine = (i: ListItem) => [`${i.text} (liste ${listOf.get(i.listId)}${i.done ? ', déjà coché' : ''})`, info(i.info), i.summary?.slice(0, 140)].filter(Boolean).join(' · ')
  return [
    ...items.filter((i) => listOf.has(i.listId)).map((i): KeptThing => ({
      id: i.id, type: 'listItem', label: i.text, where: listOf.get(i.listId), listId: i.listId, stamp: i.updatedAt, ...(i.url ? { url: i.url } : {}),
      text: [i.text, listOf.get(i.listId), i.summary, info(i.info)].filter(Boolean).join(' ').slice(0, 600), line: itemLine(i),
    })),
    ...(shareNotes === false ? [] : notes.filter((n) => n.title && !blocked.notes.has(n.id) && !program.has(n.id))).map((n): KeptThing => {
      const where = n.projectId ? projectOf.get(n.projectId) : undefined
      return { id: n.id, type: 'note', label: n.title, ...(where ? { where } : {}), stamp: n.updatedAt, text: `${n.title} ${n.body.slice(0, 700)}`, line: `${n.title} (note${where ? `, projet ${where}` : ''}) · ${n.body.replace(/\s+/g, ' ').slice(0, 140)}` }
    }),
    ...tasks.map((t): KeptThing => {
      const where = t.projectId ? projectOf.get(t.projectId) : undefined
      return { id: t.id, type: 'task', label: t.title, ...(where ? { where } : {}), stamp: t.updatedAt, text: `${t.title} ${t.details?.slice(0, 300) ?? ''}`, line: `${t.title} (tâche${where ? `, projet ${where}` : ''})` }
    }),
  ]
}

const BATCH = 8
const MAX_BATCHES = 20

/** Complète le sens de ce que tu as gardé, et oublie ce qui n'existe plus. Appelé avec l'index des documents. */
export async function embedKept(fetchImpl: typeof fetch = fetch): Promise<void> {
  const db = currentDb()
  const things = await keptThings()
  const known = new Map((await db.kept.toArray()).map((k) => [k.id, k.stamp]))
  const alive = new Set(things.map((t) => t.id))
  const gone = [...known.keys()].filter((id) => !alive.has(id))
  if (gone.length) await db.kept.bulkDelete(gone)
  const todo = things.filter((t) => known.get(t.id) !== t.stamp && t.text.trim()).slice(0, BATCH * MAX_BATCHES)
  for (let i = 0; i < todo.length; i += BATCH) {
    const part = todo.slice(i, i + BATCH)
    const vecs = await embed(part.map((t) => t.text), fetchImpl)
    if (!vecs) return
    await db.kept.bulkPut(part.map((t, k) => ({ id: t.id, stamp: t.stamp, vec: vecs[k] })))
  }
}

/** Les plus proches d'un texte, du plus proche au moins proche. L'IA choisit ensuite ceux qui comptent vraiment. */
export async function keptLike(text: string, k = 8, fetchImpl: typeof fetch = fetch): Promise<KeptThing[]> {
  const things = await keptThings()
  if (!things.length || !text.trim()) return []
  const score = new Map<ID, number>()
  const add = (id: ID, s: number) => score.set(id, (score.get(id) ?? 0) + s)
  for (const { item, score: s } of nearest(text.slice(0, 1500), things, 20, 0.15)) add(item.id, s)
  const vecs = (await currentDb().kept.toArray()).flatMap((v) => (v.vec ? [{ id: v.id, vec: v.vec }] : []))
  for (const { id, s } of vecs.length ? await bySense(text.slice(0, 1000), vecs, fetchImpl) : []) add(id, s)
  const by = new Map(things.map((t) => [t.id, t]))
  return [...score.entries()].sort((a, b) => b[1] - a[1]).flatMap(([id]) => by.get(id) ?? []).slice(0, k)
}

export const linkOf = (t: KeptThing): KinLink => ({ type: t.type, id: t.id, label: t.label.slice(0, 80), ...(t.where ? { where: t.where } : {}), ...(t.listId ? { listId: t.listId } : {}) })

/** Ce que la proposition ajouterait une seconde fois : même lien, ou même nom dans une liste. */
export function alreadyKept(commands: Command[], things: KeptThing[], url?: string): KeptThing[] {
  const names = new Set(commands.flatMap((c) => (c.kind === 'listAdd' ? c.items.map(plain) : [])))
  const page = url?.replace(/[?#].*$/, '').replace(/\/$/, '')
  return things.filter((t) => t.type === 'listItem' && ((page && t.url?.replace(/[?#].*$/, '').replace(/\/$/, '') === page) || (names.has(plain(t.label)) && plain(t.label).length >= 3)))
}
export const alreadyText = (t: KeptThing): string => `« ${t.label.slice(0, 60)} » est déjà dans ta liste « ${t.where} ».`

