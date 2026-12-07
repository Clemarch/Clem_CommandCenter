/**
 * Réseau pondéré (V0.6) : relie tâches, notes, suivis, projets et listes.
 *
 * Règles pures, sans base de données. Chaque lien a un poids entre 0 et 1, obtenu en combinant
 * plusieurs raisons (w = 1 − Π(1 − wᵢ)) :
 * - structure : tâche → projet, note → projet, tâche née d'une note, tâche ↔ suivi ;
 * - liens des notes déjà calculés (mention exacte, mots communs) ;
 * - tags communs (un tag rare compte plus qu'un tag partout) ;
 * - texte proche (TF-IDF cosinus) ;
 * - activité le même jour (tâche faite et +1 sur un suivi, séance d'un fil).
 *
 * Chaque objet a aussi un poids propre (pression, fraîcheur, activité) : la diffusion
 * (« activation ») part d'un objet ou d'une question et remonte les voisins qui comptent.
 */
import type { List, Note, NoteLink, Project, Resolution, ResolutionEntry, Task, ThreadSession } from '../../db/types'
import { tokenize, normalizePhrase } from '../../lib/text'
import { buildIdf } from './linking'
import { pressure } from './matrix'

export type NodeType = 'task' | 'note' | 'resolution' | 'project' | 'list'
export type NodeKey = `${NodeType}:${string}`

export interface GraphNode {
  key: NodeKey
  type: NodeType
  id: string
  label: string
  /** Texte utilisé pour la proximité (titre, corps, description, tags). */
  text: string
  /** Poids propre 0–1 : ce qui est vivant, pressant ou récent pèse plus. */
  weight: number
  /** Terminé / en pause : visible, mais ne sert pas de relais. */
  dormant?: boolean
}

export interface Edge { w: number; reasons: string[] }

export interface Graph {
  nodes: Map<NodeKey, GraphNode>
  adj: Map<NodeKey, Map<NodeKey, Edge>>
}

export interface GraphData {
  tasks: Task[]
  notes: Note[]
  resolutions: Resolution[]
  projects: Project[]
  lists?: List[]
  entries?: ResolutionEntry[]
  sessions?: ThreadSession[]
  noteLinks?: NoteLink[]
  /** Liens trouvés par l'IA (sens), entre clés « type:id ». */
  aiLinks?: AiLink[]
}

export interface AiLink { a: NodeKey; b: NodeKey; w: number; why: string }

export const keyOf = (type: NodeType, id: string): NodeKey => `${type}:${id}`
export const TYPE_LABEL: Record<NodeType, string> = { task: 'Tâche', note: 'Note', resolution: 'Suivi', project: 'Projet', list: 'Liste' }

/** Au-delà, on garde les objets les plus récents : la proximité de texte est en N². */
export const MAX_NODES = 700
const MIN_TEXT = 0.2
const MAX_TEXT_EDGES = 6

const days = (a: Date, iso?: string) => (iso ? Math.max(0, (a.getTime() - new Date(iso).getTime()) / 86_400_000) : 365)
const fresh = (now: Date, iso?: string, halfLife = 30) => Math.exp(-days(now, iso) / halfLife)

function addEdge(g: Graph, a: NodeKey, b: NodeKey, w: number, reason: string) {
  if (a === b || !g.nodes.has(a) || !g.nodes.has(b) || w <= 0) return
  for (const [x, y] of [[a, b], [b, a]] as const) {
    let m = g.adj.get(x)
    if (!m) g.adj.set(x, (m = new Map()))
    const e = m.get(y)
    if (!e) m.set(y, { w: Math.min(1, w), reasons: [reason] })
    else {
      e.w = 1 - (1 - e.w) * (1 - Math.min(1, w))
      if (!e.reasons.includes(reason)) e.reasons.push(reason)
    }
  }
}

function tf(tokens: string[], idf: Map<string, number>): Map<string, number> {
  const v = new Map<string, number>()
  for (const t of tokens) v.set(t, (v.get(t) ?? 0) + (idf.get(t) ?? 1))
  return v
}

function norm(v: Map<string, number>): number {
  let s = 0
  for (const x of v.values()) s += x * x
  return Math.sqrt(s)
}

/** Construit le réseau. `now` sert aux poids propres (fraîcheur, retard). */
export function buildGraph(data: GraphData, now: Date = new Date()): Graph {
  const g: Graph = { nodes: new Map(), adj: new Map() }
  const projects = new Map(data.projects.filter((p) => !p.deletedAt).map((p) => [p.id, p]))
  const tagText = (tags?: string[]) => (tags ?? []).map((t) => `${t} ${t}`).join(' ')

  const all: GraphNode[] = []
  for (const t of data.tasks) {
    if (t.deletedAt) continue
    const doneAgo = t.status === 'done' ? days(now, t.completedAt ?? t.updatedAt) : 0
    if (t.status === 'done' && doneAgo > 60) continue
    const live = t.status === 'active' || t.status === 'drift'
    const late = t.dueAt && new Date(t.dueAt) < now ? 0.1 : 0
    all.push({
      key: keyOf('task', t.id), type: 'task', id: t.id, label: t.title,
      text: `${t.title} ${t.title} ${t.details ?? ''} ${tagText(t.tags)}`,
      weight: live ? Math.min(1, 0.3 + pressure(t) / 13 * 0.5 + late + 0.1 * fresh(now, t.updatedAt)) : 0.15 * fresh(now, t.completedAt, 20),
      dormant: !live,
    })
  }
  for (const n of data.notes) {
    if (n.deletedAt) continue
    const use = Math.min(1, Math.log1p(n.openCount ?? 0) / Math.log(20))
    all.push({
      key: keyOf('note', n.id), type: 'note', id: n.id, label: n.title || n.body.split('\n')[0].slice(0, 60) || 'Note',
      text: `${n.title} ${n.title} ${n.body.slice(0, 4000)} ${tagText(n.tags)}`,
      weight: Math.min(1, 0.2 + 0.5 * fresh(now, n.lastOpenedAt && n.lastOpenedAt > n.updatedAt ? n.lastOpenedAt : n.updatedAt) + 0.3 * use),
    })
  }
  const lastEntry = new Map<string, string>()
  for (const e of data.entries ?? []) if (e.delta > 0 && (lastEntry.get(e.resolutionId) ?? '') < e.at) lastEntry.set(e.resolutionId, e.at)
  for (const r of data.resolutions) {
    if (r.deletedAt) continue
    all.push({
      key: keyOf('resolution', r.id), type: 'resolution', id: r.id, label: r.name,
      text: `${r.name} ${r.name} ${r.description}`,
      weight: Math.min(1, 0.35 + 0.5 * fresh(now, lastEntry.get(r.id), 14) + (r.streak ? 0.15 : 0)),
    })
  }
  for (const p of projects.values()) {
    all.push({
      key: keyOf('project', p.id), type: 'project', id: p.id, label: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`,
      text: `${p.name} ${p.name} ${p.description} ${(p.stages ?? []).map((s) => s.name).join(' ')}`,
      weight: p.status === 'active' ? 0.8 : p.status === 'idea' ? 0.45 : 0.2,
      dormant: p.status === 'done' || p.status === 'paused',
    })
  }
  for (const l of data.lists ?? []) {
    if (l.deletedAt) continue
    all.push({ key: keyOf('list', l.id), type: 'list', id: l.id, label: l.name, text: `${l.name} ${l.name}`, weight: 0.3 })
  }
  // Trop d'objets : on garde les plus lourds (les projets, suivis et listes restent toujours)
  const fixed = all.filter((n) => n.type === 'project' || n.type === 'resolution' || n.type === 'list')
  const rest = all.filter((n) => !fixed.includes(n)).sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, MAX_NODES - fixed.length))
  for (const n of [...fixed, ...rest]) g.nodes.set(n.key, n)

  // 1) Structure
  for (const t of data.tasks) {
    const k = keyOf('task', t.id)
    if (!g.nodes.has(k)) continue
    if (t.projectId) addEdge(g, k, keyOf('project', t.projectId), 0.85, 'même projet')
    if (t.resolutionId) addEdge(g, k, keyOf('resolution', t.resolutionId), 0.85, 'compte pour ce suivi')
    if (t.sourceNoteId) addEdge(g, k, keyOf('note', t.sourceNoteId), 0.95, 'née de cette note')
  }
  for (const n of data.notes) if (n.projectId) addEdge(g, keyOf('note', n.id), keyOf('project', n.projectId), 0.8, 'même projet')
  for (const l of data.lists ?? []) if (l.projectId) addEdge(g, keyOf('list', l.id), keyOf('project', l.projectId), 0.8, 'liste du projet')
  // Deux objets d'un même projet se touchent un peu, même sans mot commun
  const byProject = new Map<string, NodeKey[]>()
  for (const t of data.tasks) if (t.projectId && g.nodes.has(keyOf('task', t.id))) byProject.set(t.projectId, [...(byProject.get(t.projectId) ?? []), keyOf('task', t.id)])
  for (const n of data.notes) if (n.projectId && g.nodes.has(keyOf('note', n.id))) byProject.set(n.projectId, [...(byProject.get(n.projectId) ?? []), keyOf('note', n.id)])
  for (const ks of byProject.values()) {
    if (ks.length > 40) continue
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) addEdge(g, ks[i], ks[j], 0.25, 'même projet')
  }

  // 2) Liens déjà calculés pour les notes
  for (const l of data.noteLinks ?? []) {
    if (!['task', 'note', 'resolution', 'project', 'list'].includes(l.toType)) continue
    addEdge(g, keyOf('note', l.fromId), keyOf(l.toType as NodeType, l.toId), Math.min(1, l.score), l.reason)
  }

  // 3) Tags communs, pondérés par leur rareté
  const byTag = new Map<string, NodeKey[]>()
  const tagsOf: Array<[NodeKey, string[] | undefined]> = [
    ...data.tasks.map((t) => [keyOf('task', t.id), t.tags] as [NodeKey, string[]]),
    ...data.notes.map((n) => [keyOf('note', n.id), n.tags] as [NodeKey, string[]]),
  ]
  for (const [k, tags] of tagsOf) if (g.nodes.has(k)) for (const t of new Set(tags ?? [])) byTag.set(t, [...(byTag.get(t) ?? []), k])
  for (const [tag, ks] of byTag) {
    if (ks.length < 2 || ks.length > 60) continue
    const w = Math.min(0.6, 0.25 + 1.2 / ks.length)
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) addEdge(g, ks[i], ks[j], w, `#${tag}`)
  }

  // 4) Texte proche (TF-IDF cosinus), les meilleurs voisins de chaque objet
  // Les listes (« Courses ») ne se relient que par projet ou mention : leur nom seul prête à confusion (course à pied)
  const nodes = [...g.nodes.values()]
  const toks = nodes.map((n) => (n.type === 'list' ? [] : tokenize(n.text)))
  const idf = buildIdf(toks)
  const vecs = toks.map((t) => tf(t, idf))
  const norms = vecs.map(norm)
  const index = new Map<string, number[]>()
  vecs.forEach((v, i) => { for (const t of v.keys()) { const a = index.get(t); if (a) a.push(i); else index.set(t, [i]) } })
  for (let i = 0; i < nodes.length; i++) {
    if (!norms[i]) continue
    const dots = new Map<number, number>()
    for (const [t, x] of vecs[i]) {
      const posting = index.get(t)!
      if (posting.length > nodes.length * 0.4) continue // mot trop commun
      for (const j of posting) if (j > i) dots.set(j, (dots.get(j) ?? 0) + x * vecs[j].get(t)!)
    }
    const best = [...dots].map(([j, dot]) => [j, dot / (norms[i] * norms[j])] as const).filter(([, c]) => c >= MIN_TEXT).sort((a, b) => b[1] - a[1]).slice(0, MAX_TEXT_EDGES)
    for (const [j, c] of best) {
      const shared = [...vecs[i].keys()].filter((t) => vecs[j].has(t)).sort((a, b) => (idf.get(b) ?? 0) - (idf.get(a) ?? 0)).slice(0, 2)
      addEdge(g, nodes[i].key, nodes[j].key, Math.min(0.9, c), shared.length ? `mots : ${shared.join(', ')}` : 'texte proche')
    }
  }

  // 5) Mention exacte d'un nom de suivi, projet ou liste dans une tâche
  const named = nodes.filter((n) => (n.type === 'resolution' || n.type === 'project' || n.type === 'list') && normalizePhrase(n.label).length >= 4)
  for (const n of nodes) {
    if (n.type !== 'task') continue
    const phrase = ` ${normalizePhrase(n.text)} `
    for (const m of named) if (phrase.includes(` ${normalizePhrase(m.label.replace(/^\p{Extended_Pictographic}\s*/u, ''))} `)) addEdge(g, n.key, m.key, 0.7, `mentionne « ${m.label} »`)
  }

  // 6) Liens de sens trouvés par l'IA (« visa Vietnam » ↔ « Roadtrip Asie »)
  for (const l of data.aiLinks ?? []) addEdge(g, l.a, l.b, Math.max(0.1, Math.min(0.8, l.w)), `IA : ${l.why}`)

  // 7) Activité le même jour : tâche faite ↔ +1 sur un suivi (habitudes qui vont ensemble)
  const dayOf = (iso: string) => iso.slice(0, 10)
  const doneByDay = new Map<string, NodeKey[]>()
  for (const t of data.tasks) if (t.status === 'done' && t.completedAt && g.nodes.has(keyOf('task', t.id))) doneByDay.set(dayOf(t.completedAt), [...(doneByDay.get(dayOf(t.completedAt)) ?? []), keyOf('task', t.id)])
  for (const s of data.sessions ?? []) if (g.nodes.has(keyOf('task', s.taskId))) doneByDay.set(dayOf(s.at), [...(doneByDay.get(dayOf(s.at)) ?? []), keyOf('task', s.taskId)])
  for (const e of data.entries ?? []) {
    if (e.delta < 0) continue
    for (const k of (doneByDay.get(dayOf(e.at)) ?? []).slice(0, 8)) addEdge(g, k, keyOf('resolution', e.resolutionId), 0.12, 'fait le même jour')
  }
  return g
}

export interface Neighbor { node: GraphNode; w: number; reasons: string[] }

/** Voisins directs, triés par poids du lien × poids propre. */
export function neighbors(g: Graph, key: NodeKey, k = 8): Neighbor[] {
  const m = g.adj.get(key)
  if (!m) return []
  return [...m].map(([nk, e]) => ({ node: g.nodes.get(nk)!, w: e.w, reasons: e.reasons }))
    .sort((a, b) => b.w * (0.6 + 0.4 * b.node.weight) - a.w * (0.6 + 0.4 * a.node.weight))
    .slice(0, k)
}

/**
 * Diffusion depuis des points de départ (PageRank personnalisé, quelques pas) :
 * fait remonter les objets proches, même sans lien direct, en tenant compte des poids.
 */
export function spread(g: Graph, seeds: Map<NodeKey, number>, opts: { steps?: number; keep?: number } = {}): Map<NodeKey, number> {
  const { steps = 3, keep = 0.55 } = opts
  const total = [...seeds.values()].reduce((a, b) => a + b, 0) || 1
  const base = new Map([...seeds].map(([k, v]) => [k, v / total]))
  let score = new Map(base)
  for (let s = 0; s < steps; s++) {
    const next = new Map<NodeKey, number>()
    for (const [k, v] of base) next.set(k, keep * v)
    for (const [k, v] of score) {
      const node = g.nodes.get(k)
      const m = g.adj.get(k)
      if (!m || !node || (node.dormant && !seeds.has(k))) continue
      let sum = 0
      for (const e of m.values()) sum += e.w
      if (!sum) continue
      for (const [nk, e] of m) {
        const nn = g.nodes.get(nk)!
        next.set(nk, (next.get(nk) ?? 0) + (1 - keep) * v * (e.w / sum) * (0.5 + 0.5 * nn.weight))
      }
    }
    score = next
  }
  return score
}

/** Objets les plus liés à un objet (directs et indirects). */
export function related(g: Graph, key: NodeKey, k = 8): Array<{ node: GraphNode; score: number; via?: string }> {
  const direct = g.adj.get(key) ?? new Map<NodeKey, Edge>()
  const s = spread(g, new Map([[key, 1]]))
  s.delete(key)
  return [...s].filter(([nk]) => g.nodes.has(nk)).sort((a, b) => b[1] - a[1]).slice(0, k)
    .map(([nk, score]) => ({ node: g.nodes.get(nk)!, score, via: direct.get(nk)?.reasons[0] }))
}

export interface NoteSuggestion { node: GraphNode; score: number; why: string }

/** Seuil sous lequel une note n'est pas proposée sur une tâche : mieux vaut rien qu'une note sans rapport. */
export const NOTE_SUGGEST_MIN = 0.35

/**
 * Notes utiles pour une tâche (V0.15) : liens directs (née de la note, mention, tags, texte, IA) et liens
 * à deux pas (la note d'un projet qui parle des mêmes mots, la note liée à une note liée).
 * Score = force du chemin (produit des poids, × 0,8 par pas en plus) × (0,75 + 0,25 × poids propre de la note).
 * Le simple « même projet » ne suffit pas : un projet de voyage peut avoir 15 notes, on ne garde que celles qui
 * ont aussi un lien de sens ou de mots avec la tâche.
 */
export function notesFor(g: Graph, key: NodeKey, k = 3, min = NOTE_SUGGEST_MIN): NoteSuggestion[] {
  const best = new Map<NodeKey, { s: number; why: string }>()
  const offer = (nk: NodeKey, s: number, why: string) => {
    const n = g.nodes.get(nk)
    if (!n || n.type !== 'note' || nk === key) return
    const cur = best.get(nk)
    if (!cur || s > cur.s) best.set(nk, { s, why })
  }
  const onlyProject = (e: Edge) => e.reasons.every((r) => r === 'même projet')
  for (const [a, e1] of g.adj.get(key) ?? []) {
    const na = g.nodes.get(a)
    if (!na) continue
    // Lien direct, sauf « même projet » seul (trop large)
    if (!onlyProject(e1)) offer(a, e1.w, e1.reasons[0])
    else offer(a, e1.w * 0.5, 'même projet')
    if (na.dormant && na.type !== 'note') continue
    for (const [b, e2] of g.adj.get(a) ?? []) {
      if (b === key) continue
      // Deux pas : il faut au moins un lien qui ne soit pas « même projet »
      if (onlyProject(e1) && onlyProject(e2)) continue
      offer(b, e1.w * e2.w * 0.8, `via ${na.label}`)
    }
  }
  return [...best].map(([nk, { s, why }]) => {
    const node = g.nodes.get(nk)!
    return { node, score: s * (0.75 + 0.25 * node.weight), why }
  }).filter((x) => x.score >= min).sort((a, b) => b.score - a.score).slice(0, k)
}

/**
 * Tri intelligent des notes (V0.15) : ce qui sert maintenant d'abord.
 * Diffusion depuis les tâches vivantes (pondérées par leur pression) et les projets actifs, mêlée au poids
 * propre de la note (fraîcheur, ouvertures, liens, date à venir). Renvoie aussi la tâche qui la rend utile.
 */
export function rankNotes(g: Graph): Map<string, { score: number; forTask?: string }> {
  const seeds = new Map<NodeKey, number>()
  for (const n of g.nodes.values()) {
    if (n.dormant) continue
    if (n.type === 'task') seeds.set(n.key, n.weight * n.weight)
    else if (n.type === 'project') seeds.set(n.key, 0.3 * n.weight)
  }
  const s = seeds.size ? spread(g, seeds, { steps: 2, keep: 0.5 }) : new Map<NodeKey, number>()
  const notes = [...g.nodes.values()].filter((n) => n.type === 'note')
  const max = Math.max(1e-9, ...notes.map((n) => s.get(n.key) ?? 0))
  const out = new Map<string, { score: number; forTask?: string }>()
  for (const n of notes) {
    const act = (s.get(n.key) ?? 0) / max
    let forTask: string | undefined
    let bw = 0
    for (const [nk, e] of g.adj.get(n.key) ?? []) {
      const t = g.nodes.get(nk)
      if (t?.type === 'task' && !t.dormant && e.w * t.weight > bw && !e.reasons.every((r) => r === 'même projet')) { bw = e.w * t.weight; forTask = t.label }
    }
    out.set(n.id, { score: 0.55 * act + 0.45 * n.weight, forTask: bw >= 0.15 ? forTask : undefined })
  }
  return out
}

/** Retrouve les objets qui répondent le mieux à une question (texte + réseau). */
export function retrieve(g: Graph, query: string, k = 12): Array<{ node: GraphNode; score: number }> {
  const q = new Set(tokenize(query))
  const qPhrase = ` ${normalizePhrase(query)} `
  if (!q.size) return []
  const nodes = [...g.nodes.values()]
  const df = new Map<string, number>()
  const toks = new Map(nodes.map((n) => { const t = new Set(tokenize(n.text)); for (const x of t) if (q.has(x)) df.set(x, (df.get(x) ?? 0) + 1); return [n.key, t] }))
  const seeds = new Map<NodeKey, number>()
  for (const n of nodes) {
    const t = toks.get(n.key)!
    let s = 0
    for (const x of q) if (t.has(x)) s += Math.log(1 + nodes.length / (df.get(x) ?? 1))
    const label = normalizePhrase(n.label)
    if (label.length >= 4 && qPhrase.includes(` ${label} `)) s += 4
    if (s > 0) seeds.set(n.key, s * (0.5 + 0.5 * n.weight))
  }
  if (!seeds.size) return []
  const s = spread(g, seeds, { steps: 2, keep: 0.7 })
  return [...s].sort((a, b) => b[1] - a[1]).slice(0, k).map(([key, score]) => ({ node: g.nodes.get(key)!, score }))
}

export interface Theme { label: string; keys: NodeKey[]; weight: number }

/**
 * Thèmes : groupes d'objets fortement liés (propagation d'étiquettes sur les liens ≥ 0,3).
 * Nommé par l'objet le plus lourd du groupe (un projet ou un suivi en priorité).
 */
export function themes(g: Graph, minSize = 2, max = 8): Theme[] {
  const label = new Map<NodeKey, NodeKey>([...g.nodes.keys()].map((k) => [k, k]))
  const keys = [...g.nodes.keys()].sort()
  for (let it = 0; it < 8; it++) {
    let changed = false
    for (const k of keys) {
      const m = g.adj.get(k)
      if (!m) continue
      const votes = new Map<NodeKey, number>()
      for (const [nk, e] of m) if (e.w >= 0.3) votes.set(label.get(nk)!, (votes.get(label.get(nk)!) ?? 0) + e.w)
      if (!votes.size) continue
      const best = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
      if (best !== label.get(k)) { label.set(k, best); changed = true }
    }
    if (!changed) break
  }
  const groups = new Map<NodeKey, NodeKey[]>()
  for (const [k, l] of label) groups.set(l, [...(groups.get(l) ?? []), k])
  const rank = (n: GraphNode) => (n.type === 'project' ? 2 : n.type === 'resolution' ? 1.5 : 1) * n.weight
  return [...groups.values()].filter((ks) => ks.length >= minSize).map((ks) => {
    const ns = ks.map((k) => g.nodes.get(k)!).filter((n) => !n.dormant || n.type !== 'task')
    const head = [...ns].sort((a, b) => rank(b) - rank(a))[0] ?? g.nodes.get(ks[0])!
    // Sans projet ni suivi dans le groupe, un tag partagé nomme mieux le thème qu'une tâche
    let label = head.label
    if (head.type !== 'project' && head.type !== 'resolution') {
      const tags = new Map<string, number>()
      for (const k of ks) for (const [nk, e] of g.adj.get(k) ?? []) if (ks.includes(nk)) for (const r of e.reasons) if (r.startsWith('#')) tags.set(r, (tags.get(r) ?? 0) + 1)
      const top = [...tags].sort((a, b) => b[1] - a[1])[0]
      if (top) label = top[0]
    }
    return { label, keys: [...ks].sort((a, b) => g.nodes.get(b)!.weight - g.nodes.get(a)!.weight), weight: ns.reduce((a, n) => a + n.weight, 0) }
  }).sort((a, b) => b.weight - a.weight).slice(0, max)
}

/** Objets importants restés isolés (aucun lien) : à rattacher à un projet ou un tag. */
export function orphans(g: Graph, k = 5): GraphNode[] {
  return [...g.nodes.values()].filter((n) => !n.dormant && (n.type === 'task' || n.type === 'note') && !(g.adj.get(n.key)?.size)).sort((a, b) => b.weight - a.weight).slice(0, k)
}
