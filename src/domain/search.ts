/**
 * Recherche universelle (V0.30) : une seule fonction pure qui cherche partout dans les données locales
 * (projets, tâches, listes et leurs items enrichis, notes, documents PDF lus, Inbox).
 * Tous les mots tapés doivent apparaître (dans n'importe quel ordre), sans tenir compte des accents ;
 * « #tag » cherche un tag exact (alias compris). Chaque résultat porte un extrait autour du mot trouvé.
 */
import type { Screen } from '../app/nav'
import type { Attachment, InboxItem, List, ListItem, Note, Project, Task } from '../db/types'
import { normalizePhrase } from '../lib/text'
import { firstLine } from '../lib/markdown'
import { tagKey } from './rules/tags'

export interface SearchHit { key: string; label: string; sub?: string; snippet?: string; screen: Screen }

export interface SearchData {
  tasks: Task[]
  items: ListItem[]
  lists: List[]
  notes: Note[]
  projects: Project[]
  inbox: InboxItem[]
  /** Seulement les champs utiles des pièces jointes (jamais le blob). */
  docs: Array<Pick<Attachment, 'id' | 'name' | 'text' | 'mime'>>
  /** V0.65 : les images qui sont des documents (billets) ; les autres photos s'ouvrent dans leur note. */
  imageDocs?: Set<string>
  aliases: Record<string, string>
}

export interface SearchGroups {
  projects: SearchHit[]
  tasks: SearchHit[]
  lists: SearchHit[]
  notes: SearchHit[]
  docs: SearchHit[]
  inbox: SearchHit[]
}

const STATUS: Record<string, string> = { active: 'active', drift: 'à la dérive', ghost: 'fantôme', done: 'faite' }
const MAX = 30

/** Extrait d'environ 90 caractères autour du premier mot trouvé (texte d'origine, accents gardés). */
export function snippetOf(text: string | undefined, words: string[]): string | undefined {
  if (!text || !words.length) return undefined
  const flat = text.replace(/\s+/g, ' ').trim()
  // Même longueur que l'original : on retire seulement les accents et la casse, caractère par caractère.
  const plain = Array.from(flat, (c) => c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().charAt(0) || ' ').join('')
  let at = -1
  for (const w of words) { const i = plain.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i }
  if (at < 0) return undefined
  const start = Math.max(0, at - 30)
  const end = Math.min(flat.length, at + 60)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`
}

export function searchAll(data: SearchData, query: string): SearchGroups | null {
  const raw = query.trim()
  const rawTag = raw.startsWith('#') ? tagKey(raw) : undefined
  const tagQuery = rawTag && data.aliases[rawTag] ? tagKey(data.aliases[rawTag]) : rawTag
  const words = tagQuery ? [] : normalizePhrase(raw).split(' ').filter(Boolean)
  if (!tagQuery && words.join('').length < 2) return null
  const hasTag = (tags?: string[]) => Boolean(tagQuery && tags?.some((t) => tagKey(t) === tagQuery))
  const textMatch = (...s: Array<string | undefined>) => {
    const hay = normalizePhrase(s.filter(Boolean).join(' '))
    return words.every((w) => hay.includes(w))
  }
  const match = (...s: Array<string | undefined>) => (tagQuery ? false : textMatch(...s))
  const snip = (main: string, ...rest: Array<string | undefined>) => {
    // Pas d'extrait si le titre suffit à voir pourquoi ça sort.
    if (textMatch(main)) return undefined
    for (const r of rest) { const s = snippetOf(r, words); if (s) return s }
    return undefined
  }
  const live = <T extends { deletedAt?: string }>(xs: T[]) => xs.filter((x) => !x.deletedAt)
  const lists = new Map(data.lists.map((l) => [l.id, l]))
  const notes = live(data.notes)
  const tasks = live(data.tasks)
  const items = live(data.items)

  const projects: SearchHit[] = tagQuery ? [] : live(data.projects).filter((p) => match(p.name, p.description)).slice(0, MAX)
    .map((p) => ({ key: p.id, label: `${p.emoji ? p.emoji + ' ' : ''}${p.name}`, sub: 'projet', snippet: snip(p.name, p.description), screen: { kind: 'project', id: p.id } }))

  const taskHits: SearchHit[] = tasks.filter((t) => hasTag(t.tags) || match(t.title, t.details))
    .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX).map((t) => ({ key: t.id, label: t.title, sub: STATUS[t.status], snippet: snip(t.title, t.details), screen: { kind: 'task', id: t.id } }))

  const infoText = (i: ListItem) => (i.info ? Object.values(i.info).filter(Boolean).join(' · ') : undefined)
  const listHits: SearchHit[] = tagQuery ? [] : [
    ...live(data.lists).filter((l) => match(l.name)).map((l) => ({ key: l.id, label: l.name, sub: 'liste', screen: { kind: 'list', id: l.id } as Screen })),
    ...items.filter((i) => match(i.text, i.url, i.summary, i.notes, infoText(i))).map((i) => ({
      key: i.id,
      label: i.text,
      sub: `${lists.get(i.listId)?.name ?? 'Liste'}${i.done ? ' · coché' : ''}`,
      snippet: snip(i.text, i.summary, i.notes, infoText(i), i.url),
      screen: { kind: 'list', id: i.listId } as Screen,
    })),
  ].slice(0, MAX)

  const noteHits: SearchHit[] = notes.filter((n) => hasTag(n.tags) || match(n.title, n.body)).slice(0, MAX)
    .map((n) => ({ key: n.id, label: n.title || firstLine(n.body).slice(0, 60), snippet: snip(n.title, n.body), screen: { kind: 'note', id: n.id } }))

  // Documents : un PDF (ou fichier) dont le nom ou le texte lu correspond, ouvert là où il est rangé.
  const docs: SearchHit[] = []
  if (!tagQuery) {
    const owner = new Map<string, { screen: Screen; where: string }>()
    for (const n of notes) for (const a of n.attachmentIds) owner.set(a, { screen: { kind: 'note', id: n.id }, where: `note « ${n.title || firstLine(n.body).slice(0, 40)} »` })
    for (const t of tasks) for (const a of t.attachmentIds ?? []) owner.set(a, { screen: { kind: 'task', id: t.id }, where: `tâche « ${t.title} »` })
    for (const i of items) if (i.attachmentId) owner.set(i.attachmentId, { screen: { kind: 'list', id: i.listId }, where: `liste ${lists.get(i.listId)?.name ?? ''}`.trim() })
    for (const d of data.docs) {
      const o = owner.get(d.id)
      if (!o || !(d.name || d.text) || !match(d.name, d.text)) continue
      docs.push({ key: `doc:${d.id}`, label: d.name || 'Document', sub: o.where, snippet: snip(d.name ?? '', d.text), screen: /pdf/i.test(d.mime) || data.imageDocs?.has(d.id) ? { kind: 'doc', id: d.id } : o.screen })
      if (docs.length >= MAX) break
    }
  }

  const inbox: SearchHit[] = tagQuery ? [] : data.inbox.filter((i) => !i.deletedAt && i.status === 'new' && match(i.text, i.url, i.aiPlan?.say, i.aiPlan?.summary)).slice(0, MAX)
    .map((i) => ({ key: i.id, label: firstLine(i.text ?? i.url ?? 'Capture').slice(0, 80), sub: 'à ranger', snippet: snip(firstLine(i.text ?? ''), i.text, i.aiPlan?.say), screen: { kind: 'inbox' } }))

  return { projects, tasks: taskHits, lists: listHits, notes: noteHits, docs, inbox }
}

export const isEmptyGroups = (g: SearchGroups) => Object.values(g).every((h) => h.length === 0)
