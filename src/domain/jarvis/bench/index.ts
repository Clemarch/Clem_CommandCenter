/**
 * Banc d'essai de Jarvis (V0.23, refait en V0.75) : des phrases et des entrées connues, rejouées par le vrai chemin de l'app,
 * sur des données inventées, sans rien créer. Trois mesures : la bonne action, les bons détails, le temps de réponse.
 * « Garder comme exemple » y ajoute les tiennes : elles restent sur cet appareil.
 */
import Dexie from 'dexie'
import { getSyncConfig } from '../../../bridge/mailbox'
import type { InboxItem } from '../../../db/types'
import { nowIso } from '../../../lib/ids'
import { currentDb, getMeta, setMeta } from '../../actions'
import { aiBlocked } from '../../docLock'
import type { AiEngine } from '../aiNet'
import { splitCapture } from '../capture'
import type { JournalEntry } from '../journal'
import { findLink, readLink, type PageRead } from '../link'
import type { Command } from '../parse'
import { aiEndpoint, getAiEngine } from '../run'
import type { BenchCase } from './cases'
import { dayTime, factsOf, namesOf, sayFacts, type Fact, type Want } from './facts'
import type { CaseResult, LaneFail } from './lane'

export type { BenchCase } from './cases'

export interface BenchFailure { said: string; expected: string; got: string; why: 'action' | 'details'; wrong?: string[]; mine?: boolean }
export interface Tally { n: number; ok: number }
export interface BenchRun {
  v: 2; at: string; engine: AiEngine
  /** Bonne action, par famille ; les cas où l'IA n'a pas répondu ne comptent pas. */
  phrases: Tally; entries: Tally; mine: Tally
  details: Tally
  /** Réponse des cas confiés à l'IA, en ms : la moitié en moins de `p50`, 9 sur 10 en moins de `p90`. */
  p50: number; p90: number; byAi: number
  technical: Partial<Record<LaneFail, number>>
  failures: BenchFailure[]
  stopped?: 'refused' | 'user'
}

// ─── Tes exemples ────────────────────────────────────────────────────────────

const MINE = 'benchMine'
export const MINE_MAX = 80
export async function getMyCases(): Promise<BenchCase[]> {
  const l = (await getMeta<Array<BenchCase & { expect?: string[] }>>(MINE)) ?? []
  // Avant la V0.75 : la phrase et ses types d'actions seulement
  return l.map((c, i) => (c.want ? c : { id: `old-${i}`, said: c.said, via: 'bar', mine: true, want: (c.expect ?? []).map((k) => ({ do: k })) }))
}
export async function removeMyCase(id?: string): Promise<void> { await setMeta(MINE, id ? (await getMyCases()).filter((c) => c.id !== id) : []) }

/** Ce qui est juste aujourd'hui devient l'attendu ; un titre voisin suffira. */
const wantOf = (f: Fact): Want => {
  const { title, text: _t, items, ...rest } = f
  return { ...rest, ...(title ? { like: title } : {}), ...(items ? { items: items.map((i) => i.split(/\s+/).slice(0, 3).join(' ')) } : {}) }
}

/** Un échange déjà appliqué : les objets tels qu'ils sont maintenant, tes corrections comprises. */
async function factsFromEntry(e: JournalEntry): Promise<Fact[]> {
  const db = currentDb()
  const names = await namesOf(db)
  if (!e.ok) return factsOf((e.pending?.[0]?.commands ?? []) as Command[], names)
  const out: Fact[] = []
  const project = (id?: string) => (id ? names.project(id) ?? null : null)
  const lists = new Map<string, string[]>()
  for (const s of (e.snapshots ?? []).filter((x) => x.before === undefined)) {
    if (s.table === 'tasks') { const t = await db.tasks.get(s.id); if (t && !t.deletedAt) out.push({ do: t.waitingOn ? 'waiting' : 'task', title: t.title, ...(t.dueAt ? (t.timed ? dayTime(t.dueAt) : { date: dayTime(t.dueAt).date }) : {}), project: project(t.projectId) }) }
    if (s.table === 'notes') { const n = await db.notes.get(s.id); if (n && !n.deletedAt) out.push({ do: 'note', title: n.title, project: project(n.projectId) }) }
    if (s.table === 'projects') { const p = await db.projects.get(s.id); if (p && !p.deletedAt) out.push({ do: 'project', title: p.name }) }
    if (s.table === 'listItems') { const i = await db.listItems.get(s.id); if (i && !i.deletedAt) lists.set(i.listId, [...(lists.get(i.listId) ?? []), i.text]) }
  }
  for (const [id, items] of lists) out.push({ do: 'listAdd', list: names.list(id), items })
  // Le reste (terminé, reporté, événement…) : l'action, et l'objet touché quand il existait déjà
  const covered = new Set(['task', 'waiting', 'note', 'project', 'listAdd'])
  for (const k of e.kinds ?? []) {
    if (k === 'batch') continue
    if (covered.has(k) && out.some((f) => f.do === k || (k === 'task' && f.do === 'waiting'))) continue
    const before = e.touched && !e.touched.created ? (e.touched.title ?? names.any(e.touched.id)) : undefined
    out.push({ do: k, ...(before ? { target: before } : k === 'event' && e.touched?.title ? { title: e.touched.title } : {}) })
  }
  return out
}

const readPage = async (url: string): Promise<PageRead | undefined> => { const ep = await aiEndpoint(); return (ep ? await readLink(ep, url) : null) ?? undefined }

async function keep(c: Omit<BenchCase, 'mine'>): Promise<{ ok: boolean; message: string }> {
  if (!c.want.length) return { ok: false, message: 'Rien à comparer dans cet échange' }
  const all = (await getMyCases()).filter((x) => x.id !== c.id && !(x.via === c.via && x.said === c.said && JSON.stringify(x.item) === JSON.stringify(c.item)))
  await setMeta(MINE, [{ ...c, mine: true }, ...all].slice(0, MINE_MAX))
  return { ok: true, message: 'Gardé comme exemple, sur cet appareil seulement' }
}

/** « Garder comme exemple » sous un échange de la conversation. */
export async function keepExchange(e: JournalEntry): Promise<{ ok: boolean; message: string }> {
  const a = e.attached
  let attached: BenchCase['attached']
  let page: PageRead | undefined
  if (a?.kind === 'url' && a.url) { page = await readPage(a.url); if (!e.said.includes(a.url) && page) attached = { kind: 'url', label: a.label, url: a.url, text: page.text } }
  else if (a?.noteId) {
    if ((await aiBlocked()).notes.has(a.noteId)) return { ok: false, message: 'Ce document est verrouillé : il ne va pas au banc d’essai' }
    const { noteContent } = await import('../noteText')
    const n = await currentDb().notes.get(a.noteId)
    const text = n ? await noteContent(n, 40_000) : ''
    if (!text) return { ok: false, message: 'Le contenu joint n’est plus là' }
    attached = { kind: a.kind, label: a.label, text }
  } else if (a) return { ok: false, message: 'Le contenu joint n’a pas été gardé : cet échange ne peut pas être rejoué' }
  return keep({ id: e.id, said: e.said, via: 'bar', at: e.at, want: (await factsFromEntry(e)).map(wantOf), ...(e.focus?.length ? { focus: e.focus } : {}), ...(attached ? { attached } : {}), ...(page && !attached ? { page } : {}) })
}

/** « Garder comme exemple » sur une proposition de l'Inbox : le contenu reçu, et la proposition telle que tu l'as corrigée. */
export async function keepInbox(item: InboxItem): Promise<{ ok: boolean; message: string }> {
  const want = factsOf((item.aiPlan?.commands ?? []) as Command[], await namesOf(currentDb())).map(wantOf)
  const text = item.text ?? ''
  const url = item.url ?? findLink(text)
  const entry = item.kind === 'photo' || Boolean(item.url) || Boolean(splitCapture(text))
  const page = entry && url && !text.startsWith('[') ? await readPage(url) : undefined
  const name = (text.split('\n').find((l) => l.trim() && !l.startsWith('—')) ?? url ?? 'Entrée').slice(0, 90)
  return keep(entry && item.kind !== 'audio'
    ? { id: item.id, said: name, via: 'inbox', at: item.createdAt, want, item: { kind: item.kind as 'text' | 'link' | 'photo', text, ...(item.url ? { url: item.url } : {}) }, ...(page ? { page } : {}) }
    : { id: item.id, said: text, via: 'bar', at: item.createdAt, want })
}

// ─── L'essai ─────────────────────────────────────────────────────────────────

export async function getBenchRuns(): Promise<BenchRun[]> { return ((await getMeta<BenchRun[]>('benchRuns')) ?? []).filter((r) => r.v === 2) }

const LANES = 3
const tally = (l: CaseResult[]): Tally => ({ n: l.length, ok: l.filter((r) => r.action).length })
const pct = (l: number[], p: number) => (l.length ? [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * p))] : 0)

/** Le résultat de tous les cas ; ceux où l'IA n'a pas répondu sont comptés à part. */
export function summarizeRun(cases: BenchCase[], results: CaseResult[], engine: AiEngine, stopped?: BenchRun['stopped']): BenchRun {
  const by = new Map(cases.map((c) => [c.id, c]))
  const technical: BenchRun['technical'] = {}
  for (const r of results) if (r.fail) technical[r.fail] = (technical[r.fail] ?? 0) + 1
  const judged = results.filter((r) => !r.fail)
  const of = (f: (c: BenchCase) => boolean) => tally(judged.filter((r) => f(by.get(r.id)!)))
  const ai = judged.filter((r) => r.ai).map((r) => r.ms)
  return {
    v: 2, at: nowIso(), engine, phrases: of((c) => !c.mine && c.via === 'bar'), entries: of((c) => !c.mine && c.via === 'inbox'), mine: of((c) => Boolean(c.mine)),
    details: { n: judged.reduce((s, r) => s + r.asked, 0), ok: judged.reduce((s, r) => s + r.right, 0) },
    p50: pct(ai, 0.5), p90: pct(ai, 0.9), byAi: ai.length, technical,
    failures: judged.filter((r) => !r.action || r.wrong.length).sort((a, b) => Number(a.action) - Number(b.action)).map((r) => {
      const c = by.get(r.id)!
      return { said: c.said.slice(0, 140), expected: sayFacts(c.want), got: r.wrong.includes('réponse') ? r.said ?? '' : sayFacts(r.got), why: r.action ? 'details' : 'action', ...(r.wrong.length ? { wrong: r.wrong } : {}), ...(c.mine ? { mine: true } : {}) }
    }),
    ...(stopped ? { stopped } : {}),
  }
}

export async function runBench(opts: { engine?: AiEngine; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {}): Promise<BenchRun> {
  const [{ BASE_CASES }, mine, cfg, engine] = await Promise.all([import('./cases'), getMyCases(), getSyncConfig(), opts.engine ?? getAiEngine()])
  const cases = [...BASE_CASES, ...mine]
  const results: CaseResult[] = []
  let next = 0
  let stopped: BenchRun['stopped']
  const lane = (n: number) => new Promise<void>((resolve) => {
    const w = new Worker(new URL('./bench.worker.ts', import.meta.url), { type: 'module' })
    let running: BenchCase | undefined
    const end = () => { w.terminate(); opts.signal?.removeEventListener('abort', halt); void Dexie.delete(`cockpit-bench-${n}`).catch(() => {}); resolve() }
    const halt = () => { stopped = 'user'; end() }
    const feed = () => {
      if (stopped || next >= cases.length) return end()
      running = cases[next++]
      w.postMessage({ run: running })
    }
    opts.signal?.addEventListener('abort', halt)
    w.onmessage = (e: MessageEvent) => {
      const r = (e.data as { result: CaseResult }).result
      results.push(r)
      // Quota ou clé refusée : inutile d'insister
      if (r.fail === 'refused') stopped ??= 'refused'
      opts.onProgress?.(results.length, cases.length)
      feed()
    }
    w.onerror = () => { if (running) results.push({ id: running.id, action: false, right: 0, asked: 0, wrong: [], got: [], ms: 0, ai: 0, sure: false, fail: 'bug' }); end() }
    w.postMessage({ init: { lane: n, cfg, engine } })
    feed()
  })
  await Promise.all(Array.from({ length: LANES }, (_, i) => lane(i)))
  const run = summarizeRun(cases, results, engine, stopped)
  if (results.length) await setMeta('benchRuns', [run, ...(await getBenchRuns())].slice(0, 5))
  return run
}

/** Coût approximatif d'un passage, en dollars : par demande, environ 7 000 jetons lus (la consigne est en mémoire chez Claude) et 700 écrits. */
export function benchCost(engine: AiEngine, aiCases: number): number {
  const haiku = 7000 * 0.1e-6 + 700 * 0.5e-6
  const sonnet = 7000 * 2e-6 + 700 * 10e-6
  return (engine === 'auto' ? haiku + 0.25 * sonnet : sonnet) * aiCases
}
