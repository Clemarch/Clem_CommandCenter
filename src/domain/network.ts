/**
 * Réseau pondéré, côté base : charge les objets, construit le graphe et le garde en mémoire
 * tant que rien n'a changé (empreinte : nombre d'objets + dernière modification).
 */
import { currentDb } from './actions'
import { buildGraph, keyOf, notesFor, rankNotes, related, type AiLink, type Graph, type GraphNode, type NodeKey, type NodeType } from './rules/graph'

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
    db.meta.get('aiLinks').then((m) => (m?.value as { at?: string } | undefined)?.at ?? ''),
  ])
  return `${parts.join('|')}|${changed.join('|')}`
}

/** Le réseau à jour (recalculé seulement si quelque chose a changé, ou une fois par jour). */
export async function loadGraph(now: Date = new Date()): Promise<Graph> {
  const db = currentDb()
  const sig = await signature()
  const day = now.toISOString().slice(0, 10)
  if (cache && cache.sig === sig && cache.day === day && db === lastDb) return cache.graph
  const [tasks, notes, resolutions, projects, lists, entries, sessions, noteLinks, ai] = await Promise.all([
    db.tasks.toArray(), db.notes.toArray(), db.resolutions.toArray(), db.projects.toArray(), db.lists.toArray(),
    db.resolutionEntries.toArray(), db.threadSessions.toArray(), db.noteLinks.toArray(), db.meta.get('aiLinks'),
  ])
  const aiLinks = (ai?.value as { links?: AiLink[] } | undefined)?.links ?? []
  const graph = buildGraph({ tasks, notes, resolutions, projects, lists, entries, sessions, noteLinks, aiLinks }, now)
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

export interface NoteHint { id: string; label: string; score: number; why: string }

/** Notes utiles pour une tâche, au-dessus du seuil de pertinence (rien sinon). */
export async function usefulNotes(taskId: string, k = 3): Promise<NoteHint[]> {
  const g = await loadGraph()
  return notesFor(g, keyOf('task', taskId), k).map(({ node, score, why }) => ({ id: node.id, label: node.label, score, why }))
}

/** Score « utile maintenant » de chaque note, et la tâche qui la rend utile. */
export async function noteRanking(): Promise<Map<string, { score: number; forTask?: string }>> {
  return rankNotes(await loadGraph())
}

export type { Graph, GraphNode, NodeKey, NodeType }

// ───────────────────────── Liens de sens trouvés par l'IA ─────────────────────────


export interface AiLinkState {
  at: string
  links: AiLink[]
  /** Rattachements proposés : tâche ou note → projet (à valider). */
  attach: Array<{ item: NodeKey; project: string; why: string }>
}

const LINK_SYSTEM = `Tu relies les objets d'une app d'organisation personnelle (tâches T, notes N, suivis R, projets P, listes L).
Trouve les liens DE SENS que des mots communs ne montrent pas (« demander le visa Vietnam » ↔ projet « Roadtrip Asie » ; « courir 5 km » ↔ suivi « Sport »).
Réponds UNIQUEMENT en JSON : {"links":[{"a":"T1","b":"P2","w":0.3-0.8,"why":"3 à 6 mots"}],"attach":[{"item":"T1","project":"P2","why":"3 à 6 mots"}]}
- 25 liens au plus, seulement s'ils sont évidents pour un humain. w : 0.8 évident, 0.5 probable, 0.3 vague.
- attach : une tâche ou note sans projet qui appartient clairement à un projet existant (10 au plus).
- N'invente jamais d'identifiant.`

/** Demande à l'IA les liens de sens du réseau (une fois par jour au plus, sauf demande). Renvoie null sans IA. */
export async function refreshAiLinks(opts: { force?: boolean; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<AiLinkState | null> {
  const db = currentDb()
  const now = opts.now ?? new Date()
  const cur = (await db.meta.get('aiLinks'))?.value as AiLinkState | undefined
  if (!opts.force && cur && now.getTime() - new Date(cur.at).getTime() < 20 * 3600_000) return cur
  const { aiEndpoint, bumpAiCount, noteAiError } = await import('./jarvis/run')
  const { aiReadsNotes } = await import('./jarvis/answer')
  const ep = await aiEndpoint()
  if (!ep) return null
  const g = await loadGraph(now)
  const readNotes = await aiReadsNotes()
  const prefix: Record<NodeType, string> = { task: 'T', note: 'N', resolution: 'R', project: 'P', list: 'L' }
  const refs = new Map<string, NodeKey>()
  const counters: Record<string, number> = {}
  const lines: string[] = []
  const nodes = [...g.nodes.values()].filter((n) => !n.dormant && (readNotes || n.type !== 'note')).sort((a, b) => b.weight - a.weight).slice(0, 160)
  const [tasks, notes] = await Promise.all([db.tasks.toArray(), db.notes.toArray()])
  const proj = new Map([...tasks.map((t) => [t.id, t.projectId] as const), ...notes.map((n) => [n.id, n.projectId] as const)])
  for (const n of nodes) {
    const p = prefix[n.type]
    counters[p] = (counters[p] ?? 0) + 1
    const ref = `${p}${counters[p]}`
    refs.set(ref, n.key)
    const extra = n.type === 'note' ? ` : ${n.text.replace(/\s+/g, ' ').slice(n.label.length * 2 + 2, n.label.length * 2 + 140)}` : ''
    const hasProject = (n.type === 'task' || n.type === 'note') && proj.get(n.id) ? ' [a un projet]' : ''
    lines.push(`${ref} ${n.label}${hasProject}${extra}`)
  }
  if (nodes.length < 3) return null
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${ep.url}/ai/chat`, {
      method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ json: true, engine: (ep as { engine?: string }).engine ?? 'auto', tier: 'fast', feature: 'liens', messages: [{ role: 'system', content: LINK_SYSTEM }, { role: 'user', content: lines.join('\n').slice(0, 12000) }] }),
    })
    if (!res.ok) { const { AiError } = await import('./jarvis/ai'); throw new AiError(`IA : erreur ${res.status}`, res.status) }
    await bumpAiCount()
    const content = ((await res.json()) as { content?: string }).content ?? ''
    const data = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)) as { links?: unknown[]; attach?: unknown[] }
    const key = (v: unknown) => (typeof v === 'string' ? refs.get(v.trim().toUpperCase()) : undefined)
    const why = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 60) : 'lien de sens')
    const links: AiLink[] = []
    for (const l of (data.links ?? []).slice(0, 30) as Array<Record<string, unknown>>) {
      const a = key(l?.a), b = key(l?.b)
      if (a && b && a !== b) links.push({ a, b, w: typeof l.w === 'number' ? Math.max(0.1, Math.min(0.8, l.w)) : 0.4, why: why(l.why) })
    }
    const attach: AiLinkState['attach'] = []
    for (const x of (data.attach ?? []).slice(0, 10) as Array<Record<string, unknown>>) {
      const item = key(x?.item), p = key(x?.project)
      if (item && p?.startsWith('project:') && (item.startsWith('task:') || item.startsWith('note:')) && !proj.get(item.split(':')[1])) attach.push({ item, project: p.split(':')[1], why: why(x.why) })
    }
    const state: AiLinkState = { at: now.toISOString(), links, attach }
    await db.meta.put({ key: 'aiLinks', value: state })
    resetGraphCache()
    return state
  } catch (e) {
    await noteAiError(e)
    return cur ?? null
  }
}

/** Rattache une tâche ou une note au projet proposé par l'IA, puis retire la proposition. */
export async function acceptAttach(item: NodeKey, projectId: string): Promise<() => Promise<void>> {
  const db = currentDb()
  const [type, id] = item.split(':') as [NodeType, string]
  const { setTaskProject, setNoteMeta } = await import('./actions')
  const before = type === 'task' ? (await db.tasks.get(id))?.projectId : (await db.notes.get(id))?.projectId
  if (type === 'task') await setTaskProject(id, projectId)
  else await setNoteMeta(id, { projectId })
  await dropAttach(item)
  return async () => { if (type === 'task') await setTaskProject(id, before); else await setNoteMeta(id, { projectId: before ?? null }) }
}

export async function dropAttach(item: NodeKey): Promise<void> {
  const db = currentDb()
  const cur = (await db.meta.get('aiLinks'))?.value as AiLinkState | undefined
  if (cur) await db.meta.put({ key: 'aiLinks', value: { ...cur, attach: cur.attach.filter((a) => a.item !== item) } })
}
