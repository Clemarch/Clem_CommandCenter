/**
 * V0.99 : relire tout ce qui vient d'Instagram dans les notes, les carnets et les listes, puis dire les titres en mots-clés.
 *
 * - Lancé par toi (Réglages › Jarvis › Liens Instagram), avec le coût d'abord. Un lien à la fois ; l'app fermée, la suite
 *   reprend à l'ouverture.
 * - Rien de ce que tu as écrit n'est remplacé : seuls un texte technique recopié ou un champ vide le sont. Un ancien nom
 *   raccourci reste dans la description.
 * - Chaque changement garde son avant et son après (une ligne `reread:c:…` par changement) : il s'annule seul, ou avec tous
 *   les autres, même des semaines plus tard, sans toucher à ce que tu as modifié depuis.
 */
import type { ListItem, Note } from '../db/types'
import { nowIso, uid } from '../lib/ids'
import { currentDb, getMeta, saveNote, setMeta } from './actions'
import { aiBlocked } from './docLock'
import { describeForList, type AiEndpoint } from './jarvis/ai'
import { AiError } from './jarvis/aiNet'
import { sharedNote, splitCapture } from './jarvis/capture'
import { isComic, isRoundup } from './jarvis/comics'
import { pageDescription } from './jarvis/keepLink'
import { isInstagram, pageAsContent, PAGE_HEAD, readLink, wellRead } from './jarvis/link'
import { emptyTitle, keywordTitle, KEYWORDS, wordyTitle } from './keywords'
import { tripNoteIds } from './notes/notebook'
import { isRawShare, recapOf } from './notes/recap'
import { isLoginWall } from './notes/reread'

const STATE = 'reread'
const CHANGE = 'reread:c:'
const TRIES = 2
const TITLES = 20
/** Dollars par lien lu : récap et fiche (Haiku 5.5). Au pire, Instagram fermé : la recherche web du serveur en plus. */
const COST = { low: 0.003, high: 0.028, titles: 0.001 }

/** Une note, ou un passage d'un carnet : `block` est alors son texte exact dans le carnet. */
interface TextRef { key: string; noteId: string; title: string; body: string; date?: string; block?: string }
type Job = { key: string; item: ListItem } | { key: string; text: TextRef }

export interface Change {
  id: string
  at: string
  what: 'item' | 'note' | 'passage'
  /** L'élément ou la note à ouvrir. */
  ref: string
  listId?: string
  from: string
  to: string
  before: Record<string, unknown>
  after: Record<string, unknown>
  undoneAt?: string
}
export interface RereadState {
  on: boolean
  total: number
  done: number
  /** Liens illisibles, par leur nom. */
  unread: Array<{ label: string; url: string }>
  /** Clé → nombre d'essais ; 9 : terminé. */
  seen: Record<string, number>
  /** Pourquoi c'est arrêté avant la fin. */
  stopped?: string
}
const DONE = 9
const EMPTY: RereadState = { on: false, total: 0, done: 0, unread: [], seen: {} }

export const rereadState = async (): Promise<RereadState> => ({ ...EMPTY, ...(await getMeta<RereadState>(STATE)) })
export async function rereadChanges(): Promise<Change[]> {
  return (await currentDb().meta.where('key').startsWith(CHANGE).toArray()).map((m) => m.value as Change).sort((a, b) => a.at.localeCompare(b.at))
}

const linksIn = (s: string): string[] => [...new Set((s.match(/https?:\/\/[^\s<>"'«»[\])]+/gi) ?? []).map((u) => u.replace(/[),.;:!?»]+$/, '')))].filter(isInstagram)
/** Une ligne qui n'est qu'un lien Instagram : rien ne dit ce que c'est. */
const bareLine = (l: string): string | undefined => { const t = l.trim().replace(/^[-*•]\s+/, ''); return /^https?:\/\/\S+$/.test(t) && isInstagram(t) ? t : undefined }
/** Les liens nus que rien ne décrit encore juste au-dessus. */
const bareLinks = (body: string): string[] => { const ls = body.split('\n'); return ls.flatMap((l, i) => { const u = bareLine(l); return u && !/^\*\*.+\*\*/.test(ls[i - 1]?.trim() ?? '') ? [u] : [] }) }
const isRaw = (t: Pick<Note, 'title' | 'body'>) => isRawShare(t)
const walled = (t: Pick<Note, 'title' | 'body'>) => isLoginWall(`${t.title}\n${t.body}`) && linksIn(`${t.body}\n${t.title}`).length === 1
const needsText = (t: TextRef) => isRaw(t) || walled(t) || bareLinks(t.body).length > 0

const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36) }

/** Les passages d'un carnet (« ### titre », date, texte). */
export function passages(book: Pick<Note, 'id' | 'body'>): TextRef[] {
  const out: TextRef[] = []
  const lines = book.body.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('### ')) continue
    let end = i + 1
    while (end < lines.length && !/^#{2,3} /.test(lines[end])) end++
    while (end > i + 1 && !lines[end - 1].trim()) end--
    const block = lines.slice(i, end).join('\n')
    const date = /^_.+_$/.test(lines[i + 1]?.trim() ?? '') && i + 1 < end ? lines[i + 1].trim() : undefined
    const body = lines.slice(i + (date ? 2 : 1), end).join('\n').trim()
    out.push({ key: `p:${book.id}:${hash(block)}`, noteId: book.id, title: lines[i].slice(4).trim(), body, ...(date ? { date } : {}), block })
    i = end - 1
  }
  return out
}
const blockText = (t: TextRef, title: string, body: string) => [`### ${title}`, ...(t.date ? [t.date] : []), ...(body.trim() ? ['', body.trim().split('\n').map((l) => l.replace(/^\s*#{1,6}\s+(.+?)\s*$/, '**$1**')).join('\n')] : [])].join('\n')

/** Les notes et passages que l'IA a le droit de lire. */
async function texts(): Promise<TextRef[]> {
  if ((await getMeta('aiReadNotes')) === false) return []
  const [trips, { files }] = await Promise.all([tripNoteIds(), aiBlocked()])
  const notes = await currentDb().notes.filter((n) => !n.deletedAt && !trips.has(n.id) && !n.attachmentIds.some((a) => files.has(a))).toArray()
  return notes.flatMap((n) => (n.notebook ? passages(n) : [{ key: `n:${n.id}`, noteId: n.id, title: n.title, body: n.body }]))
}
async function jobs(seen: RereadState['seen']): Promise<Job[]> {
  const db = currentDb()
  const lists = new Set((await db.lists.filter((l) => !l.deletedAt).toArray()).map((l) => l.id))
  const items = await db.listItems.filter((i) => !i.deletedAt && !i.done && !i.noteId && lists.has(i.listId) && linksIn(i.url ?? i.text).length > 0).toArray()
  const open = (key: string) => (seen[key] ?? 0) < TRIES
  return [
    ...items.map((item) => ({ key: `i:${item.id}`, item })),
    ...(await texts()).filter(needsText).map((text) => ({ key: text.key, text })),
  ].filter((j) => open(j.key))
}
const titleKey = (t: TextRef) => `t:${t.noteId}:${hash(t.title)}`
const wordy = async (seen: RereadState['seen']) => (await texts()).filter((t) => t.title.trim() && wordyTitle(t.title) && !needsText(t) && (seen[titleKey(t)] ?? 0) < TRIES)

export interface RereadPlan { items: number; texts: number; titles: number; low: number; high: number }
/** Ce qui reste à relire, et ce que ça coûte (en dollars). */
export async function rereadPlan(): Promise<RereadPlan> {
  const { seen } = await rereadState()
  const todo = await jobs(seen)
  const titles = (await wordy(seen)).length
  // Un texte brut contient déjà ce qui a été lu : le lien n'est pas rouvert
  const links = todo.reduce((n, j) => n + ('item' in j ? 1 : isRaw(j.text) ? 0 : Math.max(1, bareLinks(j.text.body).length)), 0)
  const base = (todo.length + Math.max(0, links - todo.length)) * COST.low + Math.ceil(titles / TITLES) * COST.titles
  return { items: todo.filter((j) => 'item' in j).length, texts: todo.filter((j) => 'text' in j).length, titles, low: base, high: base + links * (COST.high - COST.low) }
}

async function addChange(c: Omit<Change, 'id' | 'at'>): Promise<void> {
  const id = uid()
  await currentDb().meta.put({ key: CHANGE + id, value: { id, at: nowIso(), ...c } satisfies Change })
}

/** Écrit un texte refait, si la note n'a pas bougé pendant la lecture. */
async function writeText(t: TextRef, title: string, body: string): Promise<boolean> {
  const db = currentDb()
  const n = await db.notes.get(t.noteId)
  if (!n || n.deletedAt) return false
  if (t.block !== undefined) {
    const next = blockText(t, title, body)
    if (next === t.block || !n.body.includes(t.block)) return false
    await saveNote({ id: n.id, title: n.title, body: n.body.replace(t.block, () => next) })
    await addChange({ what: 'passage', ref: n.id, from: t.title, to: title, before: { block: t.block }, after: { block: next } })
    return true
  }
  if (n.title !== t.title || n.body !== t.body || (title === n.title && body === n.body)) return false
  const saved = await saveNote({ id: n.id, title, body })
  await addChange({ what: 'note', ref: n.id, from: t.title, to: title, before: { title: t.title, body: t.body }, after: { title: saved.title, body: saved.body } })
  return true
}

/** 'ok', 'unread', ou l'adresse précise restée illisible. */
type Read = string

/** Une publication, lue puis résumée. null : Instagram ne la montre pas. */
async function readCard(ep: AiEndpoint, url: string, listName: string, fetchImpl: typeof fetch) {
  const page = await readLink(ep, url, fetchImpl)
  if (!page || !wellRead(page) || isLoginWall(page.text)) return null
  const content = pageAsContent(page)
  return { page, content, card: await describeForList(ep, content, listName, fetchImpl) }
}

async function doItem(ep: AiEndpoint, it: ListItem, fetchImpl: typeof fetch): Promise<Read> {
  const db = currentDb()
  const url = linksIn(it.url ?? it.text)[0]
  const listName = (await db.lists.get(it.listId))?.name ?? 'Liste'
  const got = await readCard(ep, url, listName, fetchImpl)
  // Illisible aujourd'hui : ce qui avait été gardé suffit parfois pour un nom clair
  const kept = [it.text, it.summary, it.notes].filter(Boolean).join('\n')
  const card = got?.card ?? (kept.replace(/https?:\/\/\S+/g, '').trim().length >= 60 && wordyTitle(it.text) ? await describeForList(ep, kept, listName, fetchImpl) : null)
  if (!card) return 'unread'
  // Une œuvre garde son titre exact ; les BD ont leur propre passage
  const exact = !emptyTitle(it.text) && (/\s[—–]\s/.test(it.text) || isComic(it.text, it) || isRoundup(it.text) || it.kind === 'book' || it.kind === 'music')
  const name = !exact && wordyTitle(it.text) ? keywordTitle(card.title, `${got?.content ?? ''}\n${kept}`) : null
  const rawNotes = Boolean(it.notes) && PAGE_HEAD.test(it.notes!.trim())
  const fresh = got ? pageDescription(got.content) ?? card.details : undefined
  const mine = rawNotes ? '' : it.notes?.trim() ?? ''
  // Ta description reste en tête ; le récap ne s'ajoute que si elle ne dit presque rien
  const notes = [mine, fresh && mine.length < 200 && !mine.includes(fresh) ? fresh : '', name && !emptyTitle(it.text) && !mine.includes(it.text) ? `Nom d’origine : ${it.text}` : ''].filter(Boolean).join('\n\n')
  const filled = Object.fromEntries(Object.entries({ ...card.info, ...Object.fromEntries(Object.entries(it.info ?? {}).filter(([, v]) => v)) }))
  const patch: Partial<ListItem> = {
    ...(name ? { text: name } : {}),
    ...(!it.url ? { url } : {}),
    ...(card.kind && (!it.kind || it.kind === 'item' || it.kind === 'link') && !it.attachmentId ? { kind: card.kind } : {}),
    ...(card.summary && (!it.summary?.trim() || emptyTitle(it.summary)) ? { summary: card.summary } : {}),
    ...(Object.keys(filled).length ? { info: filled } : {}),
    ...(notes ? { notes } : {}),
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const keys = (Object.keys(patch) as Array<keyof ListItem>).filter((k) => !same(patch[k], it[k]))
  const now = await db.listItems.get(it.id)
  // Modifié ou supprimé pendant la lecture : ta version reste
  if (keys.length && now && !now.deletedAt && now.updatedAt === it.updatedAt && now.text === it.text && same(now.notes, it.notes)) {
    const pick = (o: Partial<ListItem>) => Object.fromEntries(keys.map((k) => [k, o[k]]))
    await db.listItems.update(it.id, { ...pick(patch), updatedAt: nowIso() })
    await addChange({ what: 'item', ref: it.id, listId: it.listId, from: it.text, to: name ?? it.text, before: pick(it), after: pick(patch) })
  }
  return got ? 'ok' : 'unread'
}

async function doText(ep: AiEndpoint, t: TextRef, fetchImpl: typeof fetch): Promise<Read> {
  if (isRaw(t) || walled(t)) {
    const cap = splitCapture(t.body.trim())
    let content = cap?.contenu ?? t.body.trim()
    if (!isRaw(t)) {
      const page = await readLink(ep, linksIn(`${t.body}\n${t.title}`)[0], fetchImpl)
      if (!page || !wellRead(page) || isLoginWall(page.text)) return 'unread'
      content = pageAsContent(page)
    }
    const full = await recapOf(ep, content, fetchImpl)
    const read = full && sharedNote(full)
    if (!read) return 'unread'
    const title = keywordTitle(read.title, content) ?? (emptyTitle(read.title) && !emptyTitle(t.title) ? t.title : read.title)
    await writeText(t, title, [cap?.consigne ? `Consigne : ${cap.consigne}` : '', read.body].filter(Boolean).join('\n\n'))
    return 'ok'
  }
  // Des liens seuls sur leur ligne : ce que c'est s'écrit juste au-dessus, le reste ne bouge pas
  let body = t.body
  let title = t.title
  let missed = ''
  for (const url of new Set(bareLinks(t.body))) {
    const got = await readCard(ep, url, 'Notes', fetchImpl)
    if (!got) { missed = url; continue }
    const { card, content } = got
    const name = keywordTitle(card.title, content) ?? card.title
    if (!name) { missed = url; continue }
    const line = [`**${name}**${card.summary ? ` : ${card.summary}` : ''}`, [card.info.price, card.info.where ?? card.info.address].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')
    body = body.split('\n').map((l) => (bareLine(l) === url ? `${line}\n${l}` : l)).join('\n')
    if (emptyTitle(title) && !wordyTitle(name)) title = name
  }
  if (body !== t.body) await writeText(t, title, body)
  return missed || 'ok'
}

const TITLE_SYSTEM = `Tu raccourcis des titres de notes en français, pour les reconnaître d'un coup d'œil dans une liste sur iPhone.
Réponds en JSON seul : {"titles":[{"n":1,"title":"…"}]}, une entrée par note.
Un bon titre : ${KEYWORDS}. Il garde ce qui distingue la note des autres (le lieu, la personne, la date). N'invente rien : chaque nom et chaque nombre vient du titre ou du texte. Titre impossible : ne renvoie pas la note.`

/** Raccourcit un lot de titres. Le texte des notes ne bouge pas. */
async function doTitles(ep: AiEndpoint, lot: TextRef[], fetchImpl: typeof fetch): Promise<void> {
  const { aiText } = await import('./jarvis/notesAi')
  const raw = await aiText(ep, TITLE_SYSTEM, lot.map((t, i) => `${i + 1}. titre : ${t.title.slice(0, 300)}\n   texte : ${t.body.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n'), { json: true, maxTokens: 1500, fetchImpl, tier: 'fast', feature: 'titre-note' })
  let got: Array<{ n?: unknown; title?: unknown }> = []
  try { const o = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { titles?: unknown }; if (Array.isArray(o.titles)) got = o.titles as typeof got } catch { return }
  for (const [i, t] of lot.entries()) {
    const title = keywordTitle(got.find((x) => Number(x?.n) === i + 1)?.title, `${t.title}\n${t.body}`)
    if (!title) continue
    // L'ancien titre disait quelque chose : il reste dans le texte
    await writeText(t, title, emptyTitle(t.title) || t.body.includes(t.title) ? t.body : `${t.body.trimEnd()}\n\n_Titre d’origine : ${t.title}_`.trim())
  }
}

let running: Promise<void> | null = null
let halt = false
/** Lance, ou reprend là où ça s'était arrêté. */
export function runReread(deps: { ep?: AiEndpoint | null; fetchImpl?: typeof fetch } = {}): Promise<void> {
  running ??= pass(deps.ep, deps.fetchImpl ?? fetch).finally(() => { running = null })
  return running
}
export async function startReread(deps: { ep?: AiEndpoint | null; fetchImpl?: typeof fetch } = {}): Promise<void> {
  const s = await rereadState()
  const left = (await jobs(s.seen)).length + (await wordy(s.seen)).length
  await setMeta(STATE, { ...s, on: true, total: left, done: 0, stopped: undefined })
  return runReread(deps)
}
export async function pauseReread(): Promise<void> {
  halt = true
  await setMeta(STATE, { ...(await rereadState()), on: false, stopped: 'En pause' })
}
/** Redonne leur chance aux liens restés illisibles. */
export async function retryUnread(): Promise<void> {
  const s = await rereadState()
  await setMeta(STATE, { ...s, unread: [], seen: Object.fromEntries(Object.entries(s.seen).filter(([k, n]) => n === DONE || k.startsWith('t:'))) })
  return startReread()
}
/** À l'ouverture de l'app : la suite d'une relecture commencée. */
export async function resumeReread(): Promise<void> { if ((await rereadState()).on) await runReread() }

async function pass(ep0: AiEndpoint | null | undefined, fetchImpl: typeof fetch): Promise<void> {
  const R = await import('./jarvis/run')
  const ep = ep0 === undefined ? await R.aiEndpoint() : ep0
  halt = false
  const save = async (f: (s: RereadState) => Partial<RereadState>) => { const s = await rereadState(); await setMeta(STATE, { ...s, ...f(s) }) }
  // Hors ligne ou IA en pause : ce sera pour la prochaine ouverture
  if (!ep) return save(() => ({ stopped: 'L’IA n’est pas disponible : la suite reprendra à la prochaine ouverture' }))
  await save(() => ({ stopped: undefined }))
  let silent = 0
  const tried = new Set<string>()
  let current = ''
  try {
    while (!halt) {
      const job = (await jobs((await rereadState()).seen)).find((j) => !tried.has(j.key))
      if (!job) break
      tried.add(job.key)
      current = job.key
      const r = 'item' in job ? await doItem(ep, job.item, fetchImpl) : await doText(ep, job.text, fetchImpl)
      await R.bumpAiCount()
      silent = r === 'ok' ? 0 : silent + ('text' in job && isRaw(job.text) ? 0 : 1)
      const label = 'item' in job ? job.item.text : job.text.title
      const url = r !== 'ok' && r !== 'unread' ? r : 'item' in job ? linksIn(job.item.url ?? job.item.text)[0] : linksIn(`${job.text.body}\n${job.text.title}`)[0]
      await save((s) => {
        const n = r === 'ok' ? DONE : (s.seen[job.key] ?? 0) + 1
        return { done: Math.min(s.total, s.done + 1), seen: { ...s.seen, [job.key]: n }, unread: [...s.unread.filter((u) => u.url !== url), ...(r !== 'ok' && url ? [{ label: emptyTitle(label) ? 'Lien sans nom' : label, url }] : [])] }
      })
      if (silent >= 5) return save(() => ({ on: false, stopped: 'Instagram ne répond plus : reprends dans une heure' }))
    }
    current = ''
    while (!halt) {
      const lot = (await wordy((await rereadState()).seen)).filter((t) => !tried.has(titleKey(t))).slice(0, TITLES)
      if (!lot.length) break
      for (const t of lot) tried.add(titleKey(t))
      await doTitles(ep, lot, fetchImpl)
      await R.bumpAiCount()
      await save((s) => ({ done: Math.min(s.total, s.done + lot.length), seen: { ...s.seen, ...Object.fromEntries(lot.map((t) => [titleKey(t), (s.seen[titleKey(t)] ?? 0) + 1])) } }))
    }
    if (!halt) await save((s) => ({ on: false, done: s.total, stopped: undefined }))
  } catch (e) {
    await R.noteAiError(e)
    // Une panne propre à ce lien ne doit pas bloquer les autres ; un quota ou une coupure ne compte pas
    const own = current && e instanceof AiError && ![0, 401, 402, 429, 503].includes(e.status)
    await save((s) => ({ ...(own ? { seen: { ...s.seen, [current]: (s.seen[current] ?? 0) + 1 } } : {}), stopped: e instanceof AiError ? e.message : 'Relecture interrompue : la suite reprendra à la prochaine ouverture' }))
  }
}

/** Annule un changement. Ce que tu as modifié depuis reste. false : tout a changé depuis. */
export async function undoChange(c: Change): Promise<boolean> {
  const db = currentDb()
  let ok = false
  if (c.what === 'item') {
    const it = await db.listItems.get(c.ref) as unknown as Record<string, unknown> | undefined
    const keys = it ? Object.keys(c.after).filter((k) => JSON.stringify(it[k] ?? null) === JSON.stringify(c.after[k] ?? null)) : []
    if (keys.length) { await db.listItems.update(c.ref, { ...Object.fromEntries(keys.map((k) => [k, c.before[k]])), updatedAt: nowIso() } as Partial<ListItem>); ok = true }
  } else {
    const n = await db.notes.get(c.ref)
    if (n && c.what === 'passage' && n.body.includes(c.after.block as string)) {
      await saveNote({ id: n.id, title: n.title, body: n.body.replace(c.after.block as string, () => c.before.block as string) })
      ok = true
    } else if (n && c.what === 'note') {
      const title = n.title === c.after.title ? c.before.title as string : n.title
      const body = n.body === c.after.body ? c.before.body as string : n.body
      if (title !== n.title || body !== n.body) { await saveNote({ id: n.id, title, body }); ok = true }
    }
  }
  if (ok) await db.meta.put({ key: CHANGE + c.id, value: { ...c, undoneAt: nowIso() } })
  // Ce que tu annules n'est pas refait
  if (ok && c.what !== 'item') {
    const s = await rereadState()
    const n = await db.notes.get(c.ref)
    const back = n ? (c.what === 'passage' ? passages(n).filter((p) => p.block === c.before.block) : [{ key: `n:${n.id}`, noteId: n.id, title: n.title, body: n.body }]) : []
    await setMeta(STATE, { ...s, seen: { ...s.seen, ...Object.fromEntries(back.flatMap((t) => [[t.key, DONE], [titleKey(t), DONE]])) } })
  }
  return ok
}
/** Annule tout, du plus récent au plus ancien. */
export async function undoReread(): Promise<{ undone: number; kept: number }> {
  let undone = 0, kept = 0
  for (const c of (await rereadChanges()).reverse()) if (!c.undoneAt) { if (await undoChange(c)) undone++; else kept++ }
  return { undone, kept }
}
