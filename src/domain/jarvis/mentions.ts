/**
 * Mentions dans un message à Jarvis (V0.17) : « @ » puis quelques lettres propose une tâche, un projet ou une
 * note ; le choix recentre la demande sur cet objet (contexte de l'IA, site d'une tâche, projet d'une tâche créée).
 */
import { currentDb } from '../actions'
import { normalizePhrase } from '../../lib/text'
import type { Mention } from './answer'

export type { Mention }

/** La mention en cours de frappe : le texte après le dernier « @ » en fin de saisie, ou null. */
export function mentionQuery(text: string): string | null {
  const m = text.match(/(?:^|\s)@([^@\n]{0,40})$/)
  return m ? m[1] : null
}

const LABEL: Record<Mention['type'], string> = { task: 'Tâche', note: 'Note', project: 'Projet', resolution: 'Suivi', list: 'Liste' }
export const mentionKind = (t: Mention['type']) => LABEL[t]

/** Tâches actives, projets et notes dont le titre contient la recherche (début de titre d'abord). */
export async function searchMentions(q: string, k = 6): Promise<Mention[]> {
  const db = currentDb()
  const nq = normalizePhrase(q)
  const [tasks, projects, notes] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray(),
    db.projects.filter((p) => !p.deletedAt).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(),
  ])
  const all: Array<Mention & { at: string }> = [
    ...projects.map((p) => ({ type: 'project' as const, id: p.id, label: p.name, at: p.updatedAt })),
    ...tasks.map((t) => ({ type: 'task' as const, id: t.id, label: t.title, at: t.updatedAt })),
    ...notes.map((n) => ({ type: 'note' as const, id: n.id, label: n.title || n.body.split('\n')[0].slice(0, 60) || 'Note', at: n.lastOpenedAt && n.lastOpenedAt > n.updatedAt ? n.lastOpenedAt : n.updatedAt })),
  ]
  const score = (m: { label: string }) => {
    const l = normalizePhrase(m.label)
    if (!nq) return 1
    if (l.startsWith(nq)) return 3
    if (l.split(' ').some((w) => w.startsWith(nq))) return 2
    return l.includes(nq) ? 1 : 0
  }
  return all.map((m) => ({ m, s: score(m) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.m.at.localeCompare(a.m.at))
    .slice(0, k).map(({ m }) => ({ type: m.type, id: m.id, label: m.label }))
}

/** Remplace « @mot » en cours par « @Titre » (suivi d'une espace). */
export function insertMention(text: string, m: Mention): string {
  return text.replace(/(^|\s)@([^@\n]{0,40})$/, (_x, pre) => `${pre}@${m.label} `)
}

/** Le texte sans les « @ », et les mentions encore présentes dans le texte. */
export function resolveMentions(text: string, picked: Mention[]): { plain: string; focus: Mention[] } {
  const focus = picked.filter((m) => text.includes(`@${m.label}`))
  let plain = text
  for (const m of focus) plain = plain.split(`@${m.label}`).join(m.label)
  return { plain: plain.replace(/\s+/g, ' ').trim(), focus }
}

/** Retire « @mot » en cours de frappe (le choix devient une pastille, hors du texte). */
export function dropMentionQuery(text: string): string {
  return text.replace(/(^|\s)@([^@\n]{0,40})$/, '$1')
}

/** Libellé court d'une pastille : les premiers mots, sans dépasser n caractères. */
export function shortLabel(label: string, n = 22): string {
  const l = label.replace(/\s+/g, ' ').trim()
  if (l.length <= n) return l
  const cut = l.slice(0, n)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > n * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, '')}…`
}
