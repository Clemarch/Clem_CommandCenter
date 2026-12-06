/**
 * Réseau pondéré, côté base : charge les objets, construit le graphe et le garde en mémoire
 * tant que rien n'a changé (empreinte : nombre d'objets + dernière modification).
 */
import { currentDb } from './actions'
import { buildGraph, keyOf, related, type Graph, type GraphNode, type NodeKey, type NodeType } from './rules/graph'

let cache: { sig: string; day: string; graph: Graph } | null = null

async function signature(): Promise<string> {
  const db = currentDb()
  const parts = await Promise.all([db.tasks, db.notes, db.resolutions, db.projects, db.lists].map(async (t) => {
    const n = await t.count()
    const last = (await (t as typeof db.tasks).orderBy('id').last())?.id ?? ''
    return `${n}:${last}`
  }))
  const changed = await Promise.all([
    db.tasks.orderBy('updatedAt').last().then((t) => t?.updatedAt ?? ''),
    db.notes.orderBy('updatedAt').last().then((n) => n?.updatedAt ?? ''),
    db.resolutionEntries.count(),
    db.noteLinks.count(),
    db.threadSessions.count(),
    db.projects.toArray().then((ps) => ps.map((p) => p.updatedAt).sort().pop() ?? ''),
    db.resolutions.toArray().then((rs) => rs.map((r) => r.updatedAt).sort().pop() ?? ''),
  ])
  return `${parts.join('|')}|${changed.join('|')}`
}

/** Le réseau à jour (recalculé seulement si quelque chose a changé, ou une fois par jour). */
export async function loadGraph(now: Date = new Date()): Promise<Graph> {
  const db = currentDb()
  const sig = await signature()
  const day = now.toISOString().slice(0, 10)
  if (cache && cache.sig === sig && cache.day === day && db === lastDb) return cache.graph
  const [tasks, notes, resolutions, projects, lists, entries, sessions, noteLinks] = await Promise.all([
    db.tasks.toArray(), db.notes.toArray(), db.resolutions.toArray(), db.projects.toArray(), db.lists.toArray(),
    db.resolutionEntries.toArray(), db.threadSessions.toArray(), db.noteLinks.toArray(),
  ])
  const graph = buildGraph({ tasks, notes, resolutions, projects, lists, entries, sessions, noteLinks }, now)
  cache = { sig, day, graph }
  lastDb = db
  return graph
}
let lastDb: unknown = null

export function resetGraphCache() { cache = null }

export interface RelatedItem { type: NodeType; id: string; label: string; score: number; via?: string }

/** « Lié à » : ce qui tourne autour d'un objet, liens directs et indirects. */
export async function relatedTo(type: NodeType, id: string, k = 8): Promise<RelatedItem[]> {
  const g = await loadGraph()
  return related(g, keyOf(type, id), k).map(({ node, score, via }) => ({ type: node.type, id: node.id, label: node.label, score, via }))
}

export type { Graph, GraphNode, NodeKey, NodeType }
