/**
 * L'index des documents (V0.72) : chaque document est coupé en passages d'une dizaine de lignes, avec leur page, gardés
 * sur l'iPhone. Une recherche rend le passage qui répond, son document et sa page, au lieu du début du fichier.
 *
 * Trois classements sont fondus : les mots (les rares comptent plus), leurs formes proches (faute de frappe, pluriel), et
 * le sens (« vol » trouve « avion »). Le sens vient de vecteurs calculés une fois par passage par le Worker (voir
 * worker/embed.js) ; hors ligne, ou sans eux, les deux premiers suffisent.
 * Un document verrouillé est indexé sur l'iPhone, mais aucun de ses passages n'en sort.
 */
import type { DocPassage, ID } from '../db/types'
import { stripAccents, tokenize } from '../lib/text'
import { currentDb, getMeta, setMeta } from './actions'
import { aiBlocked } from './docLock'
import { getCards, listDocs, type DocEntry } from './docs'
import { attachmentText, readPdfPages } from './jarvis/noteText'
import { chunksOf, datesOf } from './jarvis/passages'
import { nearest } from './jarvis/recall'
import { snippetOf } from './search'

const VERSION = 1
interface IndexEntry { v: number; /** Longueur du texte indexé : s'il change (image lue), on refait. */ len: number; n: number; pages?: number }
type IndexState = Record<ID, IndexEntry>
const STATE = 'docIndex'

export const getIndex = async (): Promise<IndexState> => (await getMeta<IndexState>(STATE)) ?? {}

/** Les pages d'un document : [texte], ou une par page d'un PDF. */
async function pagesOf(id: ID): Promise<{ pages: string[]; numbered: boolean; len: number } | null> {
  const text = (await attachmentText(id))?.text ?? ''
  if (!text.trim()) return null
  const a = await currentDb().attachments.get(id)
  if (!a || !/pdf/i.test(a.mime)) return { pages: [text], numbered: false, len: text.length }
  if (text.includes('\f')) return { pages: text.split('\f'), numbered: true, len: text.length }
  // Texte gardé avant la V0.72 sans ses sauts de page : le fichier est relu une fois
  const again = await readPdfPages(a.blob).catch(() => '')
  return again.trim() ? { pages: again.split('\f'), numbered: true, len: text.length } : { pages: [text], numbered: false, len: text.length }
}

let running: Promise<number> | null = null
/** Indexe ce qui est nouveau ou a changé, oublie ce qui n'est plus là. Rend le nombre de documents indexés. */
export function indexDocs(): Promise<number> {
  running ??= pass().finally(() => { running = null })
  return running
}

async function pass(): Promise<number> {
  const db = currentDb()
  const docs = await listDocs()
  const state = await getIndex()
  const here = new Set(docs.map((d) => d.id))
  const gone = Object.keys(state).filter((id) => !here.has(id))
  if (gone.length) {
    await db.passages.where('docId').anyOf(gone).delete()
    await patchState((s) => { for (const id of gone) delete s[id] })
  }
  let n = 0
  for (const d of docs) {
    const e = state[d.id]
    const len = (await db.attachments.get(d.id))?.text?.length ?? 0
    if (e?.v === VERSION && e.len === len) continue
    const read = await pagesOf(d.id)
    const rows: DocPassage[] = (read?.pages ?? []).flatMap((p, i) => chunksOf(p).filter((c) => c.trim()).map((text) => ({ page: i + 1, text: text.trim() })))
      .map((x, i) => ({ id: `${d.id}:${i}`, docId: d.id, n: i, text: x.text, ...(read!.numbered ? { page: x.page } : {}) }))
    await db.transaction('rw', db.passages, async () => { await db.passages.where('docId').equals(d.id).delete(); await db.passages.bulkPut(rows) })
    await patchState((s) => { s[d.id] = { v: VERSION, len: read?.len ?? len, n: rows.length, ...(read?.numbered ? { pages: read.pages.length } : {}) } })
    n++
  }
  return n
}

async function patchState(fn: (s: IndexState) => void): Promise<void> {
  const db = currentDb()
  await db.transaction('rw', db.meta, async () => {
    const s = { ...(((await db.meta.get(STATE))?.value as IndexState | undefined) ?? {}) }
    fn(s)
    await db.meta.put({ key: STATE, value: s })
  })
}

// ───────────────────────── Le sens ─────────────────────────

const BATCH = 8
/** Par passage de l'app : un gros PDF finit au suivant, sans monopoliser le réseau. */
const MAX_BATCHES = 40
const OFF = 'embedOff'

const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

/** Les vecteurs d'une liste de textes, ou null (hors ligne, IA coupée, quota du jour atteint). */
export async function embed(texts: string[], fetchImpl: typeof fetch = fetch): Promise<Uint8Array[] | null> {
  const { aiEndpoint } = await import('./jarvis/run')
  const ep = await aiEndpoint()
  if (!ep || ((await getMeta<string>(OFF)) ?? '') > new Date().toISOString()) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12_000)
  try {
    const r = await fetchImpl(`${ep.url}/ai/embed`, { method: 'POST', cache: 'no-store', signal: ctrl.signal, body: JSON.stringify({ texts }), headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' } })
    if (!r.ok) {
      // Quota du jour (429), Worker pas encore à jour ou modèle absent : les mots suffisent en attendant
      await setMeta(OFF, new Date(Date.now() + (r.status === 429 ? 6 : 1) * 36e5).toISOString())
      return null
    }
    const { vecs } = (await r.json()) as { vecs?: string[] }
    return Array.isArray(vecs) && vecs.length === texts.length ? vecs.map(toBytes) : null
  } catch { return null } finally { clearTimeout(timer) }
}

/** L'IA peut-elle voir ce document ? Verrouillé, ou notes non partagées : non. */
async function hiddenFromAi(): Promise<(id: ID) => boolean> {
  if ((await getMeta<boolean>('aiReadNotes')) === false) return () => true
  const { files } = await aiBlocked()
  return (id) => files.has(id)
}

let embedding: Promise<void> | null = null
/** Complète les vecteurs manquants, document par document. */
export function embedDocs(): Promise<void> {
  embedding ??= (async () => {
    const db = currentDb()
    const hidden = await hiddenFromAi()
    const todo = (await db.passages.toArray()).filter((p) => !p.vec && !hidden(p.docId)).slice(0, BATCH * MAX_BATCHES)
    for (let i = 0; i < todo.length; i += BATCH) {
      const part = todo.slice(i, i + BATCH)
      // Verrouillé entre-temps : son texte ne part pas
      const now = await hiddenFromAi()
      if (part.some((p) => now(p.docId))) return
      const vecs = await embed(part.map((p) => p.text))
      if (!vecs) return
      // `update` et non `put` : un document supprimé ou refait pendant l'appel ne revient pas
      for (const [k, p] of part.entries()) await db.passages.where('id').equals(p.id).and((x) => x.text === p.text).modify({ vec: vecs[k] })
    }
  })().finally(() => { embedding = null })
  return embedding
}

/** Tout tenir à jour, sans gêner : appelé à l'ouverture et après chaque arrivée. */
export const refreshDocs = async (): Promise<void> => { await indexDocs(); await embedDocs(); await (await import('./jarvis/kin')).embedKept() }

// ───────────────────────── Chercher ─────────────────────────

export interface PassageHit { docId: ID; noteId?: ID; title: string; page?: number; text: string; score: number }

const words = (s: string): string[] => [...tokenize(s), ...(stripAccents(s.toLowerCase()).match(/\b\d{2,}\b/g) ?? [])]

const signed = (v: Uint8Array) => new Int8Array(v.buffer, v.byteOffset, v.byteLength)
function cosine(a: Int8Array, b: Int8Array): number {
  if (a.length !== b.length) return 0
  let d = 0; let x = 0; let y = 0
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i] }
  return x && y ? d / Math.sqrt(x * y) : 0
}
/** En dessous, deux textes n'ont pas de rapport. */
const MIN_SENSE = 0.45

/** V0.77 : le sens d'un texte face à des vecteurs déjà calculés : ceux qui s'en approchent, de 0 (seuil) à 1. */
export async function bySense(text: string, rows: Array<{ id: ID; vec: Uint8Array }>, fetchImpl: typeof fetch = fetch): Promise<Array<{ id: ID; s: number }>> {
  const v = (await embed([text], fetchImpl))?.[0]
  return v ? rows.map((r) => ({ id: r.id, s: (cosine(signed(v), signed(r.vec)) - MIN_SENSE) / (1 - MIN_SENSE) })).filter((x) => x.s > 0) : []
}

/** Ces mots disent un genre de document, pas lequel. */
const GENERIC = new Set(words('billet ticket document pdf fichier facture contrat devis guide carnet itinéraire voyage programme planning réservation notice version'))
/** « d'après le PDF du Maroc » : la réponse est dans ce document, pas ailleurs. */
const IN_DOC = /\b(?:pdf|document|fichier|guide|carnet|itin[ée]raire|facture|contrat|devis|notice|d['’]apr[èe]s|selon)\b/i

/** Les documents que la phrase nomme (« le PDF du Maroc ») : un mot de leur titre que la plupart des autres n'ont pas. */
function named(query: string, docs: DocEntry[]): Set<ID> {
  const q = new Set(words(query))
  const titles = docs.map((d) => ({ id: d.id, t: new Set(words(`${d.title} ${d.trip?.title ?? ''}`)) }))
  const rare = [...q].filter((w) => !GENERIC.has(w)).filter((w) => { const n = titles.filter((x) => x.t.has(w)).length; return n > 0 && (n === 1 || n <= titles.length / 3) })
  return new Set(titles.filter((x) => rare.some((w) => x.t.has(w))).map((x) => x.id))
}

/**
 * Les passages qui répondent, du meilleur au moins bon.
 * `forAi` : sans les documents verrouillés. `sense` : demande aussi le sens (la question passe par le Worker).
 */
export async function searchPassages(query: string, opts: { k?: number; forAi?: boolean; sense?: boolean; now?: Date; fetchImpl?: typeof fetch } = {}): Promise<PassageHit[]> {
  const db = currentDb()
  const hidden = opts.forAi ? await hiddenFromAi() : () => false
  const docs = (await listDocs(opts.now)).filter((d) => !hidden(d.id))
  const by = new Map(docs.map((d) => [d.id, d]))
  const all = (await db.passages.toArray()).filter((p) => by.has(p.docId))
  if (!all.length) return []
  const only = named(query, docs)
  const pool = only.size && IN_DOC.test(query) ? all.filter((p) => only.has(p.docId)) : all
  const q = [...new Set(words(query))]
  /** Chaque classement, ramené à 1 pour son premier, et ce qu'il pèse. */
  const fused = new Map<string, number>()
  const blend = (rows: Array<{ id: string; s: number }>, weight: number, floor = 0) => {
    const top = Math.max(...rows.map((x) => x.s), floor)
    for (const x of rows) if (x.s > floor) fused.set(x.id, (fused.get(x.id) ?? 0) + (weight * (x.s - floor)) / (top - floor))
  }

  // Les mots (BM25)
  const toks = pool.map((p) => words(p.text))
  const avg = toks.reduce((s, t) => s + t.length, 0) / (toks.length || 1) || 1
  const score = pool.map(() => 0)
  for (const w of q) {
    const tf = toks.map((t) => t.reduce((n, x) => n + Number(x === w), 0))
    const df = tf.filter(Boolean).length
    if (!df) continue
    const idf = Math.log(1 + (pool.length - df + 0.5) / (df + 0.5))
    tf.forEach((f, i) => { if (f) score[i] += (idf * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * toks[i].length) / avg)) })
  }
  // Les dates dites (« demain », « le 28 »), telles que le document les écrit
  const dates = datesOf(query, opts.now ?? new Date())
  if (dates.length) pool.forEach((p, i) => { const t = stripAccents(p.text.toLowerCase()); if (dates.some((re) => re.test(t))) score[i] += 4 })
  blend(pool.map((p, i) => ({ id: p.id, s: score[i] })), 1)
  // Les formes proches : elles rattrapent une faute de frappe, sans passer devant les mots exacts
  blend(nearest(query, pool.map((p) => ({ id: p.id, stamp: `${p.text.length}`, text: p.text })), 20).map((x) => ({ id: x.item.id, s: x.score })), 0.35)
  // Le sens
  if (opts.sense && pool.some((p) => p.vec)) {
    const v = (await embed([query.slice(0, 1000)], opts.fetchImpl))?.[0]
    if (v) blend(pool.map((p) => ({ id: p.id, s: p.vec ? cosine(signed(v), signed(p.vec)) : 0 })), 0.8, MIN_SENSE)
  }

  const row = new Map(pool.map((p) => [p.id, p]))
  for (const [id, s] of fused) if (only.has(row.get(id)!.docId)) fused.set(id, s * 1.5)
  return [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, opts.k ?? 6).map(([id, s]) => {
    const p = row.get(id)!
    const d = by.get(p.docId)!
    return { docId: d.id, title: d.title, text: p.text, score: s, ...(d.noteId ? { noteId: d.noteId } : {}), ...(p.page ? { page: p.page } : {}) }
  })
}

// ───────────────────────── Vérifier ─────────────────────────

/** Le passage autour des mots cherchés, en une ligne. */
export const excerptOf = (text: string, query: string): string =>
  snippetOf(text, stripAccents(query.toLowerCase()).split(/[^a-z0-9]+/).filter((w) => w.length >= 4)) ?? text.replace(/\s+/g, ' ').slice(0, 90)

const bare = (s: string) => stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()

/** La citation est-elle vraiment dans ce document ? Rend sa page (la vraie, même si l'IA s'est trompée de numéro). */
export async function findQuote(docId: ID, quote: string): Promise<{ page?: number } | null> {
  const q = bare(quote)
  if (q.length < 4) return null
  const rows = await currentDb().passages.where('docId').equals(docId).sortBy('n')
  const at = rows.findIndex((p, i) => ` ${bare(p.text)} ${bare(rows[i + 1]?.text ?? '')} `.includes(` ${q} `))
  if (at < 0) return null
  // À cheval sur deux passages : la page où elle finit si elle n'est pas dans le premier
  const p = !rows[at + 1] || ` ${bare(rows[at].text)} `.includes(` ${q.split(' ').slice(0, 3).join(' ')} `) ? rows[at] : rows[at + 1]
  return p.page ? { page: p.page } : {}
}

/** Où en est un document : pour sa fiche. */
export async function indexStatus(id: ID): Promise<{ n: number; pages?: number; sense: number; locked: boolean } | null> {
  const [e, rows, cards] = await Promise.all([getIndex().then((s) => s[id]), currentDb().passages.where('docId').equals(id).toArray(), getCards()])
  return e ? { n: rows.length, ...(e.pages ? { pages: e.pages } : {}), sense: rows.filter((p) => p.vec).length, locked: Boolean(cards[id]?.locked) } : null
}
