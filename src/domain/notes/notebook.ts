/**
 * Carnets de projet (V0.48) : une seule note par projet, rangée par rubriques, au lieu de dix notes éparses.
 *
 * - Le carnet est une note épinglée en tête de son projet (`notebook`). Une note qui y entre part à l'archive
 *   (`inNotebook`) : son texte vit dans le carnet, daté, sous son titre. Tout est annulable, et une note
 *   ressortie (« Ressortir ») n'y retourne plus d'elle-même (`keepOut`).
 * - Tout se fait sans IA, à 0 € : le projet est reconnu par son vocabulaire (projectGuess), la rubrique par
 *   des mots-clés (resto → Où manger, temple → À voir, visa → Pratique…).
 * - L'IA ne sert qu'à « Mettre au propre », à la demande, et seulement sur les rubriques qui ont reçu des
 *   passages depuis la dernière fois (`notebookDirty`) : un appel court par rubrique.
 */
import type { Note, Project } from '../../db/types'
import { currentDb, getMeta, saveNote } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import { nowIso } from '../../lib/ids'
import { normalizePhrase } from '../../lib/text'
import { aiChat, AiError, type AiEndpoint } from '../jarvis/aiNet'
import { noteTitle } from './organize'
import { isRawShare } from './recap'
import { guessProject, type ProjectData } from '../projectGuess'

export interface Rubric { key: string; title: string; words: RegExp }

/** Rubriques, dans l'ordre du carnet. Une rubrique n'apparaît que si elle a du contenu. Texte normalisé (sans accents). */
export const RUBRICS: Rubric[] = [
  { key: 'route', title: '🗺️ Itinéraire', words: /\b(itineraire|etapes?|programme|circuit|parcours|road ?trip|jour \d+|arrivee|depart)\b/g },
  { key: 'sleep', title: '🛏️ Où dormir', words: /\b(hotels?|hostels?|auberges?|guest ?house|airbnb|logements?|dormir|nuits?|chambres?|resort|bungalows?|homestay)\b/g },
  { key: 'eat', title: '🍜 Où manger', words: /\b(restos?|restaurants?|cafes?|bars?|manger|cuisine|plats?|street ?food|night market|petit dej|dejeuner|diner|brunch|curry|pad thai|khao soi|ramen|sushis?|pizzas?|tapas|tajines?|boulangerie|patisserie|rooftop)\b/g },
  { key: 'see', title: '📍 À voir et à faire', words: /\b(temples?|wat|musees?|plages?|cascades?|parcs?|randonnees?|treks?|trekking|visiter?|visites?|points? de vue|iles?|plongee|poterie|snorkeling|massages?|cours|spectacles?|boxe|danse|librairies?|libraires?|quartiers?|marches?|sanctuaires?|elephants?|excursions?)\b/g },
  { key: 'move', title: '🚆 Transports', words: /\b(trains?|bus|vols?|avions?|aeroports?|ferrys?|bateaux?|taxis?|grab|tuk|songthaews?|scooters?|motos?|gares?|transferts?|minivans?|longtail|barques?)\b/g },
  { key: 'book', title: '🎟️ Réservations', words: /\b(reservations?|reserve|reserver|billets?|tickets?|confirmation|booking|check ?in|check ?out|numero de dossier)\b/g },
  { key: 'tips', title: '💡 Pratique', words: /\b(visas?|passeports?|argent|bahts?|yens?|dollars?|euros?|change|distributeurs?|atm|sim|esim|assurances?|vaccins?|sante|pharmacies?|budget|prix|couts?|pourboires?|meteo|saison|adaptateur|liquide|douane|pieces? d identite)\b/g },
  { key: 'buy', title: '🛍️ Achats', words: /\b(acheter|achats?|cadeaux?|souvenirs?|shopping|boutiques?|valise|equipement)\b/g },
  { key: 'people', title: '👥 Contacts', words: /\b(contacts?|telephone|whatsapp|line|guides?|chauffeurs?|numeros?)\b/g },
  { key: 'read', title: '📚 Lectures et liens', words: /\b(livres?|articles?|videos?|podcasts?|films?|documentaires?|blogs?|https?)\b/g },
]
export const MISC: Rubric = { key: 'misc', title: '🗒️ Divers', words: /$^/g }
const ALL = [...RUBRICS, MISC]

/** La rubrique d'un passage : celle dont les mots reviennent le plus (le titre compte double). */
export function rubricOf(title: string, body: string): Rubric {
  // « train de nuit », « bus de nuit » : un transport, pas un logement
  const clean = (x: string) => normalizePhrase(x).replace(/\b(trains?|bus|vols?|ferrys?|bateaux?) de nuit\b/g, '$1')
  const t = clean(title), b = clean(body.slice(0, 3000))
  let best: Rubric = MISC, score = 0
  for (const r of RUBRICS) {
    const s = 2 * (t.match(r.words)?.length ?? 0) + (b.match(r.words)?.length ?? 0)
    if (s > score) { best = r; score = s }
  }
  return best
}

const DAY = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })

/**
 * Le passage d'une note dans le carnet : son titre en sous-titre, sa date, puis son texte.
 * Les titres de la note deviennent du gras : ils ne doivent pas casser les rubriques du carnet.
 */
export function blockOf(n: Pick<Note, 'title' | 'body' | 'createdAt'>): string {
  const head = noteTitle(n)
  let body = n.body.replace(/\r\n?/g, '\n').trim()
  // Sans titre, la première ligne sert de titre : on ne la répète pas
  if (!n.title.trim()) body = body.split('\n').slice(1).join('\n').trim()
  body = body.split('\n').map((l) => l.replace(/^\s*#{1,6}\s+(.+?)\s*$/, '**$1**')).join('\n')
  const when = DAY.format(new Date(n.createdAt))
  return `### ${head}\n_${when}_${body ? `\n\n${body}` : ''}`
}

/** Ajoute un passage à la fin de sa rubrique (créée à sa place dans l'ordre du carnet si besoin). */
export function insertBlock(doc: string, rubric: Rubric, block: string): string {
  const lines = doc.replace(/\r\n?/g, '\n').split('\n')
  const heads = lines.map((l, i) => ({ l: l.trim(), i })).filter((x) => x.l.startsWith('## '))
  const own = heads.find((h) => h.l === `## ${rubric.title}`)
  if (own) {
    const next = heads.find((h) => h.i > own.i)
    let end = next ? next.i : lines.length
    while (end > own.i + 1 && !lines[end - 1].trim()) end--
    return [...lines.slice(0, end), '', block, ...(next ? ['', ...lines.slice(next.i)] : [])].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
  }
  // Nouvelle rubrique : avant la première rubrique qui vient après elle dans l'ordre
  const rank = (title: string) => ALL.findIndex((r) => `## ${r.title}` === title)
  const mine = ALL.indexOf(rubric)
  const after = heads.find((h) => rank(h.l) > mine)
  const section = `## ${rubric.title}\n\n${block}`
  if (!after) return `${doc.trimEnd()}\n\n${section}\n`
  return [...lines.slice(0, after.i), section, '', ...lines.slice(after.i)].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

/** Le texte d'une rubrique (sans son titre), pour la mise au propre. */
export function sectionText(doc: string, title: string): string | null {
  const lines = doc.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${title}`)
  if (start < 0) return null
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '))
  return lines.slice(start + 1, end < 0 ? lines.length : end).join('\n').trim()
}

/** V0.53 : les rubriques remplies d'un carnet, avec leur nombre de passages (page projet). */
export function filledRubrics(doc: string): Array<{ key: string; title: string; label: string; count: number }> {
  return doc.split('\n').filter((l) => /^## \S/.test(l)).flatMap((l) => {
    const title = l.slice(3).trim()
    const text = sectionText(doc, title)
    if (!text) return []
    return [{ key: ALL.find((r) => r.title === title)?.key ?? 'other', title, label: title.replace(/^[^\p{L}\p{N}]+/u, ''), count: Math.max(1, text.match(/^### /gm)?.length ?? 0) }]
  })
}
export function replaceSection(doc: string, title: string, text: string): string {
  const lines = doc.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${title}`)
  if (start < 0) return doc
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '))
  return [...lines.slice(0, start + 1), '', text.trim(), ...(end < 0 ? [] : ['', ...lines.slice(end)])].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

export const notebookTitle = (p: Pick<Project, 'name' | 'emoji'>) => `📓 Carnet · ${p.name}`
const intro = (p: Pick<Project, 'name'>) => `> 💡 Tout ce que tu notes sur ${p.name} arrive ici, rangé par rubrique. Les notes d'origine sont gardées en bas, dans « Sources ».\n`

/** Une note peut-elle entrer dans un carnet ? (ni carnet, ni épinglée, ni note d'un carnet de voyage, ni ressortie) */
export function canJoin(n: Note, tripNoteIds: Set<string>): boolean {
  return !n.deletedAt && !n.notebook && !n.pinned && !n.keepOut && !tripNoteIds.has(n.id) && Boolean(n.title.trim() || n.body.trim())
}

/** Un carnet de voyage (PDF d'itinéraire) réécrit ses notes à chaque version : elles restent à part. */
export async function tripNoteIds(): Promise<Set<string>> {
  const trips = (await getMeta<Record<string, { notes?: Record<string, string> }>>('trips')) ?? {}
  const ids: Set<string> = new Set(Object.values(trips).flatMap((t) => Object.values(t.notes ?? {})))
  // V0.52 : une note qui ne porte qu'un PDF est un document, avec sa fiche : un carnet ne l'avale pas
  const cards = new Set(Object.keys((await getMeta<Record<string, unknown>>('docs')) ?? {}))
  if (cards.size) for (const n of await currentDb().notes.filter((x) => !x.deletedAt && !x.body.trim() && x.attachmentIds.length > 0).toArray()) if (n.attachmentIds.every((a) => cards.has(a))) ids.add(n.id)
  return ids
}

export async function notebookOf(projectId: string): Promise<Note | undefined> {
  return currentDb().notes.filter((n) => !n.deletedAt && !!n.notebook && n.projectId === projectId).first()
}

/** Une opération de carnet à la fois (quitter une note et ouvrir Notes peuvent se croiser) : aucun passage écrasé. */
let chain: Promise<unknown> = Promise.resolve()
function serial<T>(f: () => Promise<T>): Promise<T> {
  const run = chain.then(f)
  chain = run.catch(() => {})
  return run
}

/** Fait entrer des notes dans un carnet, dans l'ordre où elles ont été écrites (carnet relu à l'instant). */
async function absorb(book0: Note, notes: Note[], log: UndoLog, now = nowIso()): Promise<Rubric[]> {
  const db = currentDb()
  const book = (await db.notes.get(book0.id)) ?? book0
  let body = book.body
  const used: Rubric[] = []
  for (const n of [...notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const r = rubricOf(n.title, n.body)
    body = insertBlock(body, r, blockOf(n))
    used.push(r)
  }
  await saveNote({ id: book.id, title: book.title, body, attachmentIds: [...new Set([...book.attachmentIds, ...notes.flatMap((n) => n.attachmentIds)])] }, log)
  const dirty = [...new Set([...(book.notebookDirty ?? []), ...used.map((r) => r.title)])]
  await db.notes.update(book.id, { notebookDirty: dirty, tags: [...new Set([...book.tags, ...notes.flatMap((n) => n.tags)])] })
  for (const n of notes) {
    await log.track(db.notes, n.id)
    await db.notes.update(n.id, { deletedAt: now, inNotebook: book.id, projectId: book.projectId, updatedAt: now })
  }
  return used
}

/** Les notes d'un projet qui peuvent entrer dans son carnet. */
export async function joinable(projectId: string): Promise<Note[]> {
  const trips = await tripNoteIds()
  return currentDb().notes.filter((n) => n.projectId === projectId && canJoin(n, trips)).toArray()
}

/** Crée le carnet d'un projet et y réunit ses notes (un geste, annulable). */
export function createNotebook(projectId: string): Promise<{ id: string; count: number; undo: Undo; message: string }> {
  return serial(() => createNotebookNow(projectId))
}
async function createNotebookNow(projectId: string): Promise<{ id: string; count: number; undo: Undo; message: string }> {
  const db = currentDb()
  const project = await db.projects.get(projectId)
  if (!project) throw new Error('Projet introuvable')
  const existing = await notebookOf(projectId)
  const log = new UndoLog()
  // Les notes du projet, et celles sans projet ni tag que leur texte rattache à ce projet (« libraire à vanha rauma »)
  const trips = await tripNoteIds()
  const data = await guessData()
  const loose = (await db.notes.filter((n) => !n.projectId && !n.tags.length && canJoin(n, trips)).toArray())
    .filter((n) => sureGuess(n, data) === projectId)
  const notes = [...(await joinable(projectId)), ...loose]
  let book = existing
  if (!book) {
    book = await saveNote({ title: notebookTitle(project), body: intro(project), projectId }, log)
    await db.notes.update(book.id, { notebook: true, pinned: true })
    book = (await db.notes.get(book.id))!
  }
  await absorb(book, notes, log)
  return { id: book.id, count: notes.length, undo: () => log.undo(), message: `${notes.length} note${notes.length > 1 ? 's' : ''} réunie${notes.length > 1 ? 's' : ''} dans le carnet ${project.name}` }
}

/** Projets qui gagneraient un carnet : au moins 3 notes séparées, pas encore de carnet. */
export async function notebookSuggestions(min = 3): Promise<Array<{ project: Project; count: number }>> {
  const db = currentDb()
  const trips = await tripNoteIds()
  const notes = await db.notes.filter((n) => !n.deletedAt).toArray()
  const withBook = new Set(notes.filter((n) => n.notebook && n.projectId).map((n) => n.projectId!))
  const projects = await db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray()
  return projects
    .filter((p) => !withBook.has(p.id))
    .map((p) => ({ project: p, count: notes.filter((n) => n.projectId === p.id && canJoin(n, trips)).length }))
    .filter((x) => x.count >= min)
    .sort((a, b) => b.count - a.count)
}

export interface Filed { noteId: string; project: Project; rubric: string; undo: Undo }

/**
 * Une note sans projet n'entre seule dans un carnet que sur un signal net (score 3 : un lieu du projet et un mot,
 * ou trois mots propres au projet). En dessous, le projet reste seulement proposé (« Ranger dans… »).
 */
export const AUTO_SCORE = 3
function sureGuess(n: Note, data: ProjectData): string | undefined {
  const g = guessProject(`${n.title} ${n.body.slice(0, 4000)}`, data)
  return g && g.score >= AUTO_SCORE ? g.project.id : undefined
}

/** Données pour deviner le projet d'une note (vocabulaire de chaque projet). */
async function guessData(): Promise<ProjectData> {
  const db = currentDb()
  const [projects, tasks, notes, lists, listItems] = await Promise.all([
    db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(), db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray(),
  ])
  return { projects, tasks, notes, lists, listItems }
}

/**
 * Range une note dans le carnet de son projet (ou du projet reconnu à son texte, s'il a un carnet).
 * Appelé en quittant la note, et pour les notes arrivées d'ailleurs (Jarvis, Inbox, partage).
 */
export function fileIntoNotebook(noteId: string, data?: ProjectData): Promise<Filed | null> {
  return serial(() => fileNow(noteId, data))
}
async function fileNow(noteId: string, data?: ProjectData): Promise<Filed | null> {
  const db = currentDb()
  const n = await db.notes.get(noteId)
  if (!n || !canJoin(n, await tripNoteIds())) return null
  // V0.99 : un Reel resté brut attend d'être mis au propre : dans le carnet, plus rien ne le corrigeait
  if (isRawShare(n)) return null
  let projectId = n.projectId
  // Une note sans projet ni tag : son projet est reconnu à son vocabulaire (sans IA)
  if (!projectId && !n.tags.length) projectId = sureGuess(n, data ?? (await guessData()))
  if (!projectId) return null
  const book = await notebookOf(projectId)
  const project = await db.projects.get(projectId)
  if (!book || !project) return null
  const log = new UndoLog()
  const [r] = await absorb(book, [{ ...n, projectId }], log)
  return { noteId, project, rubric: r.title, undo: () => log.undo() }
}

/** Au calme (pas touchée depuis 10 min) : une note qu'on n'est pas en train d'écrire. */
export const QUIET_MS = 10 * 60_000

/** Passe sur les notes récentes : celles d'un projet qui a un carnet y entrent. */
export function fileQuietNotes(now = new Date()): Promise<{ filed: Filed[]; undo: Undo }> {
  return serial(() => fileQuietNow(now))
}
async function fileQuietNow(now: Date): Promise<{ filed: Filed[]; undo: Undo }> {
  const db = currentDb()
  const books = await db.notes.filter((n) => !n.deletedAt && !!n.notebook && !!n.projectId).toArray()
  if (!books.length) return { filed: [], undo: async () => {} }
  const data = await guessData()
  const trips = await tripNoteIds()
  const quiet = await db.notes.filter((n) => canJoin(n, trips) && now.getTime() - Date.parse(n.updatedAt) >= QUIET_MS).toArray()
  const filed: Filed[] = []
  // Une note sans projet plus ancienne que tous les carnets a déjà été examinée à leur création
  const since = books.map((b) => b.createdAt).sort()[0]
  for (const n of quiet) {
    // Seulement les notes d'un projet qui a un carnet, ou sans projet ni tag (projet reconnu au texte)
    if (n.projectId ? !books.some((b) => b.projectId === n.projectId) : n.tags.length > 0 || n.updatedAt < since) continue
    const f = await fileNow(n.id, data)
    if (f) filed.push(f)
  }
  return { filed, undo: async () => { for (const f of [...filed].reverse()) await f.undo() } }
}

/** Les notes d'origine d'un carnet (à l'archive), les plus récentes d'abord. */
export async function notebookSources(bookId: string): Promise<Note[]> {
  return (await currentDb().notes.filter((n) => n.inNotebook === bookId).toArray()).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Ressort une note du carnet : elle redevient une note à part (son passage reste dans le carnet, à retirer si tu veux). */
export async function takeOut(noteId: string): Promise<Undo> {
  const db = currentDb()
  const log = new UndoLog()
  await log.track(db.notes, noteId)
  await db.notes.update(noteId, { deletedAt: undefined, inNotebook: undefined, keepOut: true, updatedAt: nowIso() })
  return () => log.undo()
}

// ─── Mise au propre (IA, à la demande) ──────────────────────────────────────

export const TIDY_SYSTEM = `Tu mets au propre une rubrique du carnet de projet de l'utilisateur. Elle est faite de passages ajoutés au fil de l'eau (### titre, date en italique, texte).
But : une rubrique qu'on lit d'un coup d'œil sur iPhone.
- Regroupe ce qui parle de la même chose (même lieu, même sujet) sous un seul "### Titre" ; retire les répétitions mot pour mot.
- Garde TOUTES les informations : noms, adresses, horaires, prix, chiffres, liens, avis. N'invente rien, ne résume pas une info en la perdant.
- Garde la date d'un passage en italique sous son titre (la plus récente si tu en regroupes plusieurs).
- Listes "- " et **gras** pour l'essentiel (noms, prix, horaires), avec mesure. Pas de "#" ni de "##".
Réponds avec le markdown seul, sans \`\`\` autour, sans commentaire.`

/** Sans les lignes de date des passages (en italique) : elles peuvent se regrouper. */
const noDates = (s: string) => s.split('\n').filter((l) => !/^_.*_$/.test(l.trim())).join('\n')
const words = (s: string) => new Set(normalizePhrase(noDates(s)).split(' ').filter((w) => w.length >= 3))
/** La version mise au propre garde-t-elle les faits ? (mots distincts, chiffres et liens) */
export function keepsFacts(before: string, after: string): boolean {
  const a = words(after)
  const src = [...words(before)]
  if (!src.length) return true
  const missing = src.filter((w) => !a.has(w)).length
  const kept = missing <= 1 ? 1 : 1 - missing / src.length
  const nums = (s: string) => noDates(s).match(/\d+(?:[.,:h]\d+)?/g) ?? []
  const urls = (s: string) => s.match(/https?:\/\/\S+/g) ?? []
  const afterNums = new Set(nums(after)), afterText = after
  return kept >= 0.9 && nums(before).every((x) => afterNums.has(x)) && urls(before).every((u) => afterText.includes(u.replace(/[).,;]+$/, ''))) && !/^#{1,2}\s/m.test(after)
}

export type TidyEndpoint = AiEndpoint

/** Met au propre les rubriques qui ont reçu des passages (une requête Haiku par rubrique, plafonnée). */
export async function tidyNotebook(bookId: string, ep: TidyEndpoint | null, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string; undo?: Undo; calls: number }> {
  const db = currentDb()
  const book = await db.notes.get(bookId)
  if (!book?.notebook) return { ok: false, message: 'Ce n’est pas un carnet', calls: 0 }
  const dirty = (book.notebookDirty ?? []).filter((t) => sectionText(book.body, t))
  if (!dirty.length) return { ok: false, message: 'Rien de nouveau à mettre au propre', calls: 0 }
  if (!ep) return { ok: false, message: 'Mise au propre indisponible hors ligne', calls: 0 }
  let changed = 0, calls = 0, quota = false
  const left: string[] = []
  const tidied = new Map<string, { from: string; md: string }>()
  for (const title of dirty) {
    const text = sectionText(book.body, title)!
    // Une rubrique d'un seul passage court n'a rien à regrouper : pas d'appel
    if ((text.match(/^### /gm)?.length ?? 0) < 2) continue
    if (text.length > 12000) { left.push(title); continue }
    calls++
    try {
      const content = await aiChat(ep, { messages: [{ role: 'system', content: TIDY_SYSTEM }, { role: 'user', content: `Rubrique « ${title.replace(/^\S+\s/, '')} » :\n"""\n${text}\n"""` }], maxTokens: 4000, engine: ep.engine ?? 'auto', tier: 'fast', feature: 'carnet' }, { fetchImpl })
      const md = content.trim().replace(/^```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim()
      if (!md || !keepsFacts(text, md)) { left.push(title); continue }
      tidied.set(title, { from: text, md })
    } catch (e) {
      // Quota atteint : on garde ce qui est déjà au propre, le reste attendra
      if (e instanceof AiError && e.status === 429) { quota = true; left.push(...dirty.slice(dirty.indexOf(title))); break }
      left.push(title)
    }
  }
  // Pendant les appels, une note a pu entrer dans le carnet : on repart du carnet tel qu'il est maintenant,
  // et une rubrique qui a bougé entre-temps garde son nouveau texte (elle reste « à mettre au propre »)
  const log = new UndoLog()
  await serial(async () => {
    const fresh = (await db.notes.get(book.id)) ?? book
    let body = fresh.body
    for (const [title, t] of tidied) {
      if (sectionText(body, title) !== t.from) { left.push(title); continue }
      body = replaceSection(body, title, t.md)
      changed++
    }
    const extra = (fresh.notebookDirty ?? []).filter((t) => !dirty.includes(t))
    if (changed) await saveNote({ id: fresh.id, title: fresh.title, body }, log)
    else await log.track(db.notes, fresh.id)
    const still = [...new Set([...left, ...extra])]
    await db.notes.update(fresh.id, { notebookDirty: still.length ? still : undefined })
  })
  const why = quota ? ' · quota IA du jour atteint, la suite plus tard' : left.length ? ` · ${left.length} rubrique${left.length > 1 ? 's' : ''} gardée${left.length > 1 ? 's' : ''} telle${left.length > 1 ? 's' : ''} (une info aurait pu se perdre)` : ''
  return changed
    ? { ok: true, calls, undo: () => log.undo(), message: `Carnet mis au propre : ${changed} rubrique${changed > 1 ? 's' : ''}${why}` }
    : { ok: false, calls, undo: () => log.undo(), message: quota ? 'Quota IA du jour atteint' : calls ? `Rien changé${why}` : 'Déjà propre : rien à regrouper' }
}

/** Supprimer un carnet rend leurs notes d'origine : rien ne se perd (annulable). */
export async function deleteNotebook(bookId: string): Promise<{ undo: Undo; restored: number }> {
  const db = currentDb()
  const log = new UndoLog()
  const now = nowIso()
  const sources = await notebookSources(bookId)
  await log.track(db.notes, bookId)
  await db.notes.update(bookId, { deletedAt: now, updatedAt: now })
  for (const n of sources) {
    await log.track(db.notes, n.id)
    await db.notes.update(n.id, { deletedAt: undefined, inNotebook: undefined, keepOut: true, updatedAt: now })
  }
  return { undo: () => log.undo(), restored: sources.length }
}

/** Rubriques qui valent un appel : du nouveau, et au moins deux passages à regrouper. */
export function tidyable(book: Pick<Note, 'body' | 'notebookDirty'>): string[] {
  return (book.notebookDirty ?? []).filter((t) => ((sectionText(book.body, t) ?? '').match(/^### /gm)?.length ?? 0) >= 2)
}
