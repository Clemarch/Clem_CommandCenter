/**
 * Contexte total de Jarvis (V0.25) : plus besoin de citer les objets avec « @ ».
 *
 * Pour chaque demande, l'iPhone choisit lui-même (sans IA, 0 €) ce que Jarvis doit voir :
 * 1. le fil de la conversation : les objets évoqués ou touchés dans les derniers échanges
 *    (« et mets-la à lundi » parle encore de la tâche d'avant) ;
 * 2. les objets liés à la phrase dans toute la base (réseau pondéré : tâches, faites comprises, notes,
 *    projets, suivis, listes ; texte des PDF compris) ;
 * 3. le contenu complet des notes utiles quand la demande s'appuie dessus (« d'après mon itinéraire »,
 *    « crée les événements du PDF »), sinon un court extrait ;
 * 4. la fiche des projets en cours (dates, étapes, description) et du voyage : c'est ce qui permet à
 *    Jarvis de relever une incohérence (« un train pour Shanghai, alors que le voyage est en Finlande ? »).
 * Tout est compact : quelques milliers de caractères au plus, pour garder un coût d'environ un dixième de centime.
 */
import type { Note, Project, Task } from '../../db/types'
import { currentDb } from '../actions'
import { loadGraph } from '../network'
import { retrieve, type NodeType } from '../rules/graph'
import { tokenize } from '../../lib/text'
import type { JournalEntry } from './journal'
import { aiBlocked } from '../docLock'
import { noteContent } from './noteText'
import { wantsWhole, WHOLE_DOC } from './passages'
import { nearest, recallPast } from './recall'

export type RelType = 'task' | 'note' | 'project' | 'resolution' | 'list'
export interface RelatedObject {
  type: RelType
  id: string
  label: string
  /** Une ligne d'état (projet, date, faite…). */
  detail: string
  /** Contenu lu (note : texte et PDF ; coupé). */
  content?: string
  /** Évoqué dans la conversation récente. */
  thread?: boolean
}

/** Un document de la conversation récente (PDF joint, note lue) : relu en entier à chaque tour (V0.26). */
const DOC_FULL = 24000

export interface TotalContext {
  related: RelatedObject[]
  /** Fiches courtes des projets vivants (dates, étapes, description). */
  projects: string[]
  /** Le voyage en cours ou à venir (jours, lieux), s'il y en a un. */
  trip?: string
  /** V0.26 : échanges plus anciens que le fil, proches de la demande (mémoire longue). */
  past?: string[]
}

/** La demande s'appuie sur le contenu d'une note ou d'un document : on le lit en entier. */
export const READ_RE = /\b(?:lis|lire|relis|relire|lu|ouvre|d'?apr[eè]s|selon|contenu|pdf|itin[ée]raire|programme|planning|carnet|document|doc|fichier|extrai[st]|extraire|r[ée]sum[eé]?|synth[eè]se|[àa] partir d[eu']|que dit|qu'?est[- ]ce qu'?(?:il y a|elle dit)|dit quoi|[ée]v[ée]nements?|billets?|tickets?|r[ée]servations?|dates?|horaires?|adresses?|v[ée]rifie|compare|coh[ée]ren|dans (?:ma|la|cette|mes|les) notes?)\b/i

const FULL_NOTE = 5000
const FULL_TOTAL = 9000
const EXCERPT = 220
const MAX_RELATED = 14
const MAX_THREAD = 6

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’]/g, "'")
const dd = (iso?: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '')

function taskDetail(t: Task, projects: Map<string, Project>): string {
  const p = t.projectId ? projects.get(t.projectId)?.name : undefined
  return [
    t.status === 'done' ? 'faite' : t.status === 'drift' ? 'à la dérive' : t.kind === 'thread' ? 'fil continu' : 'à faire',
    p ? `projet ${p}` : '',
    t.dueAt ? `prévue ${dd(t.dueAt)}` : '',
    t.hardDeadline ? `deadline ${dd(t.hardDeadline)}` : '',
    t.details ? `détails : ${t.details.replace(/\s+/g, ' ').slice(0, 120)}` : '',
  ].filter(Boolean).join(', ')
}

/** Fiche courte d'un projet : statut, dates, étapes, description. */
export function projectBrief(p: Project): string {
  const stages = (p.stages ?? []).slice(0, 10).map((s) => `${s.name}${s.start ? ` ${dd(s.start)}${s.end ? `–${dd(s.end)}` : ''}` : ''}`).join(', ')
  return [
    `« ${p.name} »${p.emoji ? ` ${p.emoji}` : ''} (${p.status === 'active' ? 'en cours' : p.status === 'idea' ? 'idée' : p.status === 'paused' ? 'en pause' : 'terminé'}`
      + `${p.startDate ? `, du ${dd(p.startDate)}` : ''}${p.targetDate ? ` au ${dd(p.targetDate)}` : ''})`,
    p.description ? p.description.replace(/\s+/g, ' ').slice(0, 140) : '',
    stages ? `étapes : ${stages}` : '',
  ].filter(Boolean).join(' · ')
}

/** Les objets évoqués dans les derniers échanges, du plus récent au plus ancien. */
export function threadObjects(journal: JournalEntry[], n = MAX_THREAD): Array<{ type: RelType; id: string; label: string; doc?: boolean }> {
  const out: Array<{ type: RelType; id: string; label: string; doc?: boolean }> = []
  for (const e of [...journal].reverse().slice(0, 8)) {
    // V0.26 : le PDF joint à un message reste le sujet des tours suivants (« mets plutôt des horaires »)
    const doc = e.attached?.noteId ? [{ type: 'note', id: e.attached.noteId, label: e.attached.label, doc: true }] : []
    const objs = [...doc, ...(e.touched && !e.undoneAt ? [{ type: e.touched.type, id: e.touched.id, label: e.touched.title ?? '' }] : []), ...(e.focus ?? [])]
    for (const o of objs as Array<{ type: string; id: string; label: string; doc?: boolean }>) {
      if (!['task', 'note', 'project', 'resolution', 'list'].includes(o.type) || out.some((x) => x.id === o.id)) continue
      out.push({ type: o.type as RelType, id: o.id, label: o.label, ...(o.doc ? { doc: true } : {}) })
      if (out.length >= n) return out
    }
  }
  return out
}

/**
 * Rassemble ce que Jarvis doit savoir pour cette phrase.
 * `pinned` : objets cités ou ouverts à l'écran (toujours en tête). `read` : forcer la lecture complète des notes.
 */
export async function gatherContext(text: string, opts: { journal?: JournalEntry[]; pinned?: Array<{ type: string; id: string }>; now?: Date; read?: boolean; budget?: number; /** V0.77 : des extraits seulement (contenu reçu : ses mots ne demandent pas de lire une note). */ brief?: boolean } = {}): Promise<TotalContext> {
  const db = currentDb()
  const now = opts.now ?? new Date()
  const journal = opts.journal ?? []
  const [tasks, notes, projects, resolutions, lists] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(),
    db.projects.filter((p) => !p.deletedAt).toArray(),
    db.resolutions.filter((r) => !r.deletedAt).toArray(),
    db.lists.filter((l) => !l.deletedAt).toArray(),
  ])
  const byId = {
    task: new Map(tasks.map((t) => [t.id, t])), note: new Map(notes.map((n) => [n.id, n])), project: new Map(projects.map((p) => [p.id, p])),
    resolution: new Map(resolutions.map((r) => [r.id, r])), list: new Map(lists.map((l) => [l.id, l])),
  }
  const thread = threadObjects(journal)
  // La phrase, plus les deux dernières de l'utilisateur : « et pour la suivante ? » garde le sujet
  const query = [text, ...journal.slice(-2).map((e) => e.said)].join(' ')
  const picked: Array<{ type: RelType; id: string; thread?: boolean; doc?: boolean; score: number }> = []
  const add = (type: string, id: string, score: number, thr?: boolean, doc?: boolean) => {
    if (!(type in byId) || !byId[type as RelType].has(id) || picked.some((p) => p.id === id)) return
    picked.push({ type: type as RelType, id, score, ...(thr ? { thread: true } : {}), ...(doc ? { doc: true } : {}) })
  }
  for (const p of opts.pinned ?? []) add(p.type, p.id, 100)
  thread.forEach((o, i) => add(o.type, o.id, o.doc ? 90 - i : 50 - i, true, o.doc))
  try {
    const g = await loadGraph(now)
    for (const f of retrieve(g, query, 12)) add(f.node.type as NodeType, f.node.id, f.score)
  } catch { /* le réseau est un plus : sans lui, on garde le fil et les objets cités */ }
  // Le texte des PDF déjà lus compte aussi (le réseau ne connaît que le corps des notes)
  const qt = new Set(tokenize(text))
  if (qt.size) {
    const withPdf = notes.filter((n) => n.attachmentIds?.length)
    const atts = await db.attachments.bulkGet(withPdf.flatMap((n) => n.attachmentIds))
    const textOf = new Map(atts.flatMap((a) => (a?.text ? [[a.id, a.text] as const] : [])))
    for (const n of withPdf) {
      const pdf = n.attachmentIds.map((id) => textOf.get(id) ?? '').join(' ')
      if (!pdf) continue
      const toks = new Set(tokenize(`${n.title} ${pdf.slice(0, 300_000)}`))
      const hits = [...qt].filter((w) => toks.has(w)).length
      if (hits && hits / qt.size >= 0.34) add('note', n.id, 2 + hits)
    }
  }
  // Une note nommée dans la phrase (« mon itinéraire Finlande ») passe devant
  const ft = ` ${fold(text).replace(/[^a-z0-9]+/g, ' ')} `
  // « Finland » désigne aussi « Finlande »
  const said = ft.split(' ').filter((q) => q.length >= 6)
  for (const n of notes) {
    const words = fold(n.title).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length >= 4)
    if (words.length && words.filter((w) => ft.includes(` ${w}`) || said.some((q) => w.startsWith(q))).length / words.length >= 0.5) add('note', n.id, 20)
  }
  // V0.26 : recherche hybride. Les vecteurs locaux rattrapent ce que les mots exacts ratent
  // (faute de frappe, autre forme du mot) ; ils ne passent qu'après le réseau et le fil
  const pool = [
    ...notes.map((n) => ({ id: n.id, type: 'note' as const, stamp: n.updatedAt, text: `${n.title} ${n.title} ${n.tags?.join(' ') ?? ''} ${n.body.slice(0, 1500)}` })),
    ...tasks.filter((t) => t.status !== 'done' || (t.completedAt ?? '') > new Date(now.getTime() - 60 * 86400000).toISOString())
      .map((t) => ({ id: t.id, type: 'task' as const, stamp: t.updatedAt, text: `${t.title} ${t.title} ${t.details?.slice(0, 600) ?? ''}` })),
    ...projects.map((p) => ({ id: p.id, type: 'project' as const, stamp: p.updatedAt, text: `${p.name} ${p.name} ${p.description?.slice(0, 600) ?? ''}` })),
  ]
  for (const { item, score } of nearest(text, pool, 6)) add(item.type, item.id, 1 + 6 * score)
  picked.sort((a, b) => b.score - a.score)

  // Réglage « l'IA peut lire mes notes » coupé : les titres seulement, jamais le contenu
  const allowed = ((await db.meta.get('aiReadNotes'))?.value as boolean | undefined) !== false
  const read = !opts.brief && (opts.read || READ_RE.test(text))
  // Un document en cours de discussion passe en entier, même long : c'est lui que l'utilisateur commente
  const hasDoc = picked.some((p) => p.doc)
  // V0.51 : « résume », « tous les événements » : le document en entier, pas ses premières pages
  const whole = read && wantsWhole(text)
  const blocked = await aiBlocked()
  const budget = Math.max(opts.budget ?? FULL_TOTAL, hasDoc ? DOC_FULL + 3000 : 0, whole ? WHOLE_DOC + 3000 : 0)
  let used = 0
  let full = 0
  const related: RelatedObject[] = []
  for (const p of picked.slice(0, MAX_RELATED)) {
    if (p.type === 'task') {
      const t = byId.task.get(p.id)!
      related.push({ type: 'task', id: t.id, label: t.title, detail: taskDetail(t, byId.project), ...(p.thread ? { thread: true } : {}) })
    } else if (p.type === 'note') {
      const n = byId.note.get(p.id) as Note
      const pinnedOrThread = p.score >= 20
      const deep = (read || p.score >= 100 || p.doc) && full < 3 && used < budget && (pinnedOrThread || full < 2)
      let content = ''
      if (!allowed) content = ''
      else if (deep) {
        content = await noteContent(n, Math.min(whole && !full ? WHOLE_DOC : p.doc ? DOC_FULL : FULL_NOTE, budget - used), { query: text, now })
        used += content.length
        full++
      } else {
        const body = blocked.notes.has(n.id) ? '' : n.body.trim() || (await db.attachments.bulkGet((n.attachmentIds ?? []).filter((id) => !blocked.files.has(id)))).map((a) => a?.text ?? '').join(' ')
        content = body.replace(/\s+/g, ' ').slice(0, EXCERPT) + (body.length > EXCERPT ? '…' : '')
      }
      const proj = n.projectId ? byId.project.get(n.projectId)?.name : undefined
      related.push({ type: 'note', id: n.id, label: n.title || 'Note sans titre', detail: [proj ? `projet ${proj}` : '', `modifiée ${dd(n.updatedAt)}`, !allowed ? '' : deep ? 'lue en entier' : 'extrait'].filter(Boolean).join(', '), ...(content ? { content } : {}), ...(p.thread ? { thread: true } : {}) })
    } else if (p.type === 'project') {
      const pr = byId.project.get(p.id)!
      related.push({ type: 'project', id: pr.id, label: pr.name, detail: projectBrief(pr), ...(p.thread ? { thread: true } : {}) })
    } else if (p.type === 'resolution') {
      const r = byId.resolution.get(p.id)!
      related.push({ type: 'resolution', id: r.id, label: r.name, detail: r.description?.slice(0, 80) || 'suivi', ...(p.thread ? { thread: true } : {}) })
    } else {
      const l = byId.list.get(p.id)!
      related.push({ type: 'list', id: l.id, label: l.name, detail: 'liste' })
    }
  }
  const live = projects.filter((p) => p.status === 'active' || p.status === 'idea')
    .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8)
  let trip: string | undefined
  try { trip = (await (await import('./tripAnswer')).tripContext(now, text)).slice(0, 3600) || undefined } catch { trip = undefined }
  const past = await recallPast(text).catch(() => [])
  return { related, projects: live.map(projectBrief), ...(trip ? { trip } : {}), ...(past.length ? { past } : {}) }
}
