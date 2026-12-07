/**
 * Jarvis local : traduit une phrase française en UNE commande du Cockpit, sans réseau.
 * Règles écrites à la main, testées ; ce qui n'est pas compris retourne `null` (et part dans l'Inbox).
 * L'étage IA (V0.4) produira les mêmes commandes : l'exécution ne change pas.
 */
import type { Level, SnoozeKindOrDate } from './types'
import { findDate } from './dates'
import { hashtagsIn } from '../rules/tags'
import { normalizePhrase, stem, stripAccents, tokenize } from '../../lib/text'

export type { SnoozeKindOrDate }

export interface Ctx {
  lists: Array<{ id: string; name: string; slug: string }>
  listItems: Array<{ id: string; listId: string; text: string }>
  resolutions: Array<{ id: string; name: string; slug: string; description: string; autoTrack?: string }>
  projects: Array<{ id: string; name: string }>
  tasks: Array<{ id: string; title: string; kind: 'task' | 'thread' }>
}

export type Command =
  | { kind: 'listAdd'; listId: string; items: string[] }
  | { kind: 'listCheck'; itemId: string }
  | { kind: 'task'; title: string; dueAt?: string; hardDeadline?: string; importance?: Level; urgency?: Level; projectId?: string; tags: string[]; thread?: boolean; followUpMin?: number; alarm?: boolean }
  | { kind: 'complete'; taskId: string }
  | { kind: 'snooze'; taskId: string; to: SnoozeKindOrDate }
  | { kind: 'increment'; resolutionId: string; n: number; comment?: string }
  | { kind: 'session'; taskId: string; note?: string }
  | { kind: 'note'; title: string; body: string; projectId?: string; tags: string[] }
  | { kind: 'project'; name: string; startDate?: string }
  | { kind: 'edit'; taskId: string; patch: TaskPatch }
  | { kind: 'tidy' }

/** Modifications qu'on peut demander sur une tâche existante (null = retirer). */
export interface TaskPatch {
  followUpMin?: number | null
  alarm?: boolean
  importance?: Level
  urgency?: Level
  title?: string
}

// Mots qui renvoient à un suivi, en plus de son nom et de sa description
const RES_WORDS: Record<string, string[]> = {
  sport: ['sport', 'course', 'couru', 'courir', 'running', 'footing', 'escalade', 'grimpe', 'bloc', 'salle', 'muscu', 'musculation', 'natation', 'nage', 'piscine', 'velo', 'yoga', 'rando', 'randonnee', 'seance'],
  culture: ['culture', 'cine', 'cinema', 'film', 'theatre', 'musee', 'expo', 'exposition', 'concert', 'spectacle', 'opera'],
  'liens-proches': ['proche', 'proches', 'appele', 'appelle', 'vu', 'diner', 'dejeuner', 'cafe', 'ami', 'amis', 'famille', 'mamie', 'papy', 'maman', 'papa'],
  lecture: ['lecture', 'lu', 'lire', 'livre', 'chapitre', 'roman', 'bd', 'article'],
}

const ARTICLE = /^(?:du |de la |de l'|des |de |d'|le |la |les |l'|un |une |mes |ma |mon |nos |notre )/i
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,:;.-]+|[\s,:;.!?-]+$/g, '').trim()
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const simple = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")

/** Retire « Jarvis », les politesses et les mots d'amorce. */
export function stripWake(text: string): string {
  return clean(text
    .replace(/[’‘]/g, "'")
    .replace(/^\s*(?:ok |hey |dis )?jarvis\b[\s,:!.-]*/i, '')
    .replace(/[\s,]*(?:s'il te pla[iî]t|s'il vous pla[iî]t|stp|svp|merci)[\s.!]*$/i, '')
    .replace(/^(?:est-ce que tu peux|tu peux|peux-tu|pourrais-tu)\s+/i, ''))
}

export function isJarvisText(text?: string): boolean {
  return Boolean(text && /^\s*(?:ok |hey |dis )?jarvis\b/i.test(text))
}

/** Meilleur élément dont le nom correspond à la requête (mots racinisés), ou undefined. */
export function bestMatch<T>(query: string, items: T[], names: (t: T) => string[], min = 0.5): T | undefined {
  const qPhrase = ` ${normalizePhrase(query)} `
  const q = new Set(tokenize(query))
  let best: { item: T; score: number } | undefined
  for (const it of items) {
    let score = 0
    for (const n of names(it)) {
      const np = normalizePhrase(n)
      if (!np) continue
      if (qPhrase.includes(` ${np} `)) score = Math.max(score, 1 + np.length / 100)
      const nt = tokenize(n)
      if (nt.length && q.size) {
        const shared = nt.filter((w) => q.has(w)).length
        score = Math.max(score, shared / Math.max(nt.length, Math.min(q.size, nt.length + 1)))
      }
    }
    if (score >= min && (!best || score > best.score)) best = { item: it, score }
  }
  return best?.item
}

function findList(query: string, ctx: Ctx) {
  return bestMatch(query.replace(/\bliste( de)?\b/gi, ''), ctx.lists, (l) => [l.name, l.slug.replace(/-/g, ' ')], 0.6)
}

export function findResolution(query: string, ctx: Ctx) {
  const words = new Set(simple(query).split(/[^a-z0-9]+/).filter(Boolean).map(stem))
  let best: { id: string; score: number } | undefined
  for (const r of ctx.resolutions) {
    if (r.autoTrack) continue
    const vocab = [r.name, r.slug.replace(/-/g, ' '), r.description, ...(RES_WORDS[r.slug] ?? [])].join(' ')
    const vw = new Set(simple(vocab).split(/[^a-z0-9]+/).filter((w) => w.length >= 2).map(stem))
    const hits = [...words].filter((w) => vw.has(w)).length
    if (hits && (!best || hits > best.score)) best = { id: r.id, score: hits }
  }
  return best ? ctx.resolutions.find((r) => r.id === best!.id) : undefined
}

const findTask = (q: string, ctx: Ctx, kind?: 'task' | 'thread') => bestMatch(q, ctx.tasks.filter((t) => !kind || t.kind === kind), (t) => [t.title])

/**
 * Pour modifier ou reporter, un mot-clé suffit (« lentilles ») : si tous les mots de la demande
 * sont dans le titre d'une seule tâche, c'est elle. Sinon, la recherche habituelle.
 */
function findTaskByWords(q: string, ctx: Ctx, kind?: 'task' | 'thread') {
  const exact = findTask(q, ctx, kind)
  if (exact) return exact
  const words = tokenize(q.replace(ARTICLE, ''))
  if (!words.length) return undefined
  const hits = ctx.tasks.filter((t) => (!kind || t.kind === kind) && words.every((w) => tokenize(t.title).some((x) => x === w || (w.length >= 4 && x.startsWith(w)))))
  return hits.length === 1 ? hits[0] : undefined
}

function levels(text: string): { text: string; importance?: Level; urgency?: Level } {
  let importance: Level | undefined
  let urgency: Level | undefined
  let t = text
  const take = (re: RegExp, fn: () => void) => { if (re.test(simple(t))) { fn(); t = t.replace(new RegExp(re.source, 'i'), ' ') } }
  take(/\b(tres important|critique|vital)e?\b/, () => { importance = 3 })
  take(/\bimportante?\b/, () => { importance = importance ?? 2 })
  take(/\b(tres urgent|immediatement|tout de suite)e?\b/, () => { urgency = 3 })
  take(/\burgente?\b/, () => { urgency = urgency ?? 2 })
  // le texte simplifié et le texte réel ont la même longueur : on nettoie aussi les accents restants
  if (importance !== undefined || urgency !== undefined) {
    // « …, important et urgent » / « c'est très important » : on retire les liaisons restées seules
    for (let i = 0; i < 3; i++) t = t.replace(/(?:[\s,]+(?:et|c'est|c est|mais|tres|très))+[\s,.!]*$/i, '').replace(/[\s,]+$/, '')
  }
  return { text: clean(t), importance, urgency }
}

function projectIn(text: string, ctx: Ctx): { text: string; projectId?: string } {
  const m = text.match(/\s*[\s,(]\s*(?:pour|dans|au|du) (?:le )?projet\s+(.+?)\)?\s*$/i)
  if (m) {
    const p = bestMatch(m[1], ctx.projects, (x) => [x.name], 0.4)
    if (p) return { text: clean(text.slice(0, m.index)), projectId: p.id }
  }
  return { text }
}

function splitItems(s: string): string[] {
  return s.split(/\s*,\s*|\s+et\s+|\s*\+\s*/i).map((x) => cap(clean(x.replace(ARTICLE, '')))).filter(Boolean)
}

/** « relance 5 min après », « avec alarme », « sonnerie » : options de rappel, retirées du titre. */
export function extractReminderOptions(text: string): { text: string; followUpMin?: number; alarm?: boolean; earlyMin?: number } {
  let t = text
  let followUpMin: number | undefined
  let alarm: boolean | undefined
  let earlyMin: number | undefined
  const NUM = '(\\d{1,3}|cinq|dix|quinze|vingt|trente)\\s*(?:min(?:ute)?s?|mn)'
  const num = (x: string) => ({ cinq: 5, dix: 10, quinze: 15, vingt: 20, trente: 30 } as Record<string, number>)[x] ?? Number(x)
  // « relance 5 min après », « rappel 5min après », « un 2e rappel 10 minutes plus tard »
  const f = simple(t).match(new RegExp(`[,\\s]*(?:et |avec )?(?:une |un )?(?:(?:second|deuxieme|2e|nouveau|autre) )?(?:relance|relance-moi|relancer|rappelle-moi encore|re-?rappel(?:le)?(?:-moi)?|rappel)\\s*(?:de |dans |apres |au bout de )?${NUM}(?:\\s*(?:apres|plus tard|d'intervalle))?(?![\\p{L}])`, 'u'))
  if (f && !/^\s*(?:avant|en avance|plus tot)/.test(simple(t).slice((f.index ?? 0) + f[0].length))) {
    followUpMin = Math.max(1, Math.min(240, num(f[1])))
    t = t.slice(0, f.index) + ' ' + t.slice((f.index ?? 0) + f[0].length)
  }
  // « rappel 5 min avant » : la notification arrive N minutes plus tôt
  const e = simple(t).match(new RegExp(`[,\\s]*(?:et |avec )?(?:une |un )?(?:rappel|relance|alerte|notification|previens-moi)\\s*(?:de )?${NUM}\\s*(?:avant|en avance|plus tot)`, 'u'))
  if (e) {
    earlyMin = Math.max(1, Math.min(240, num(e[1])))
    t = t.slice(0, e.index) + ' ' + t.slice((e.index ?? 0) + e[0].length)
  }
  const a = simple(t).match(/[,\s]*(?:et |avec )?(?:une |un )?(?:alarme|sonnerie|reveil|qui sonne)\b/)
  if (a) { alarm = true; t = t.slice(0, a.index) + ' ' + t.slice((a.index ?? 0) + a[0].length) }
  return { text: clean(t), followUpMin, alarm, earlyMin }
}

/** Phrase → tâche (titre, date, deadline, niveaux, tags, projet, relance, alarme). Exporté pour le tri de l'Inbox. */
export function parseTask(raw: string, ctx: Ctx, now: Date = new Date()) {
  const c = buildTask(stripWake(raw).replace(/^(?:rappelle[- ]moi|n'oublie pas|il faut que je|je dois|penser? [àa])\s*(?:de |d'|que )?/i, ''), ctx, now)
  return c?.kind === 'task' ? c : null
}

function buildTask(raw: string, ctx: Ctx, now: Date, thread = false): Command | null {
  const opts = extractReminderOptions(raw)
  let text = opts.text
  const tags = hashtagsIn(` ${text}`)
  text = text.replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, ' ')
  const proj = projectIn(text, ctx); text = proj.text
  const lv = levels(text); text = lv.text
  const d = findDate(text, now)
  if (d) text = d.rest
  const title = cap(clean(text.replace(/^(?:de |d')/i, '')))
  if (!title) return null
  return {
    kind: 'task', title, tags, projectId: proj.projectId, importance: lv.importance, urgency: lv.urgency, thread,
    followUpMin: opts.followUpMin, alarm: opts.alarm,
    dueAt: d && !d.deadline ? new Date(d.date.getTime() - (opts.earlyMin ?? 0) * 60_000).toISOString() : undefined,
    hardDeadline: d?.deadline ? d.date.toISOString() : undefined,
  }
}

export function parseCommand(input: string, ctx: Ctx, now: Date = new Date()): Command | null {
  const text = stripWake(input)
  if (!text) return null
  const s = simple(text)
  let m: RegExpMatchArray | null

  // Note
  if ((m = text.match(/^(?:nouvelle note|note|noter|prends? note|prendre note)(?:\s+que|\s*:)?\s+([\s\S]+)$/i))) {
    const body = m[1].trim()
    const proj = projectIn(body, ctx)
    const first = proj.text.split(/[.\n!?]/)[0]
    return { kind: 'note', title: cap(clean(first)).slice(0, 80), body: cap(proj.text), projectId: proj.projectId, tags: hashtagsIn(` ${body}`) }
  }

  // Projet
  if ((m = text.match(/^(?:nouveau projet|cr[ée]e[rz]? (?:un |le )?(?:nouveau )?projet|ouvre (?:un )?projet)\s*:?\s+(.+)$/i))) {
    const d = findDate(m[1], now)
    return { kind: 'project', name: cap(clean(d ? d.rest : m[1])), startDate: d?.date.toISOString() }
  }

  // +1 / +2 sur un suivi
  const plus = text.match(/^\+\s*(\d+)?\s*(?:en |au |à |a |pour )?(.+)$/i)
    ?? (() => { const x = text.match(/^(?:ajoute |mets )?(?:un )?(?:point|plus un)\s+(?:en |au |à |a |pour )(.+)$/i); return x ? [x[0], undefined, x[1]] as unknown as RegExpMatchArray : null })()
  if (plus) {
    const r = findResolution(plus[2], ctx)
    if (r) {
      const rest = clean(plus[2].replace(new RegExp(`^${r.name}\\b`, 'i'), ''))
      return { kind: 'increment', resolutionId: r.id, n: Math.min(10, Number(plus[1] ?? 1) || 1), comment: rest ? cap(rest) : undefined }
    }
  }

  // Séance d'un fil continu
  if ((m = text.match(/^(?:s[ée]ance(?: de| d'| sur| pour)?|j'ai (?:avanc[ée]|boss[ée]|travaill[ée]|bien avanc[ée])(?: sur| dans| pour)?|avanc[ée] sur)\s+(.+)$/i))) {
    const parts = m[1].split(/\s*[:—–]\s*|\s+-\s+/)
    const th = findTask(parts[0], ctx, 'thread') ?? findTask(m[1], ctx, 'thread')
    if (th) return { kind: 'session', taskId: th.id, note: parts[1] ? cap(clean(parts[1])) : undefined }
  }

  // Cocher : tâche ou élément de liste
  if ((m = text.match(/^(?:coche[rz]?|termine[rz]?|valide[rz]?|j'ai (?:fini|termin[ée]|fait|achet[ée]|pris|r[ée]gl[ée]|pay[ée]|envoy[ée]|appel[ée])|c'est fait\s*:?|fait\s*:)\s+(.+)$/i)) || (m = text.match(/^(.+?)\s*(?:,\s*)?(?:c'est fait|est fait|c'est r[ée]gl[ée]|termin[ée]e?)$/i))) {
    const target = m[1].replace(/\s+(?:dans|de|des|sur) (?:la liste |les |le |la )?(\S+)$/i, (all, l) => (findList(l, ctx) ? '' : all))
    const t = findTask(target, ctx, 'task')
    if (t) return { kind: 'complete', taskId: t.id }
    const it = bestMatch(target.replace(ARTICLE, ''), ctx.listItems, (i) => [i.text])
    if (it) return { kind: 'listCheck', itemId: it.id }
    // « j'ai fait du sport » : pas une tâche → peut-être un suivi
    if (/^j'ai (?:fait|fini)/i.test(text)) {
      const r = findResolution(m[1], ctx)
      if (r) return { kind: 'increment', resolutionId: r.id, n: 1, comment: cap(clean(m[1].replace(ARTICLE, ''))) }
    }
  }

  // Ranger : doublons et titres à corriger
  if (/^(?:supprime[rz]?|enl[eè]ve[rz]?|retire[rz]?|fusionne[rz]?|nettoie[rz]?|range[rz]?|corrige[rz]?|r[ée]pare[rz]?)\s+(?:les |mes )?(?:doublons?|t[âa]ches? en double|rappels?|relances?|t[âa]ches?)(?:\s+en double)?$/i.test(text)
    || /^(?:fais (?:le |un )?m[ée]nage|range (?:le )?cockpit|nettoie (?:le )?cockpit)$/i.test(text)) return { kind: 'tidy' }

  // Modifier une tâche : relance, sonnerie, niveaux, titre
  if ((m = text.match(/^(?:ajoute[rz]?|rajoute[rz]?|mets|met|mettre|programme[rz]?)\s+(?:une |un )?(?:(?:second|deuxi[eè]me|2e|autre) )?(relance|rappel|sonnerie|alarme|r[ée]veil)\s*(?:de\s*)?(?:(\d{1,3})\s*(?:min\w*|mn))?(?:\s*(?:apr[eè]s|plus tard))?\s+(?:à|a|sur|pour|au|aux|dans)\s+(?:la t[âa]che\s+)?(.+)$/i))) {
    const t = findTaskByWords(m[3], ctx, 'task')
    if (t) {
      const kind = simple(m[1])
      if (kind === 'relance' || kind === 'rappel') return { kind: 'edit', taskId: t.id, patch: { followUpMin: Math.max(1, Math.min(240, Number(m[2] ?? 5))) } }
      return { kind: 'edit', taskId: t.id, patch: { alarm: true } }
    }
  }
  if ((m = text.match(/^(?:enl[eè]ve[rz]?|retire[rz]?|supprime[rz]?|annule[rz]?|coupe[rz]?)\s+(?:la |le |l'|les )?(relances?|rappels?|sonneries?|alarmes?|r[ée]veils?)\s+(?:de|du|des|sur|à|a|pour|d')\s*(?:la t[âa]che\s+)?(.+)$/i))) {
    const t = findTaskByWords(m[2], ctx, 'task')
    if (t) return { kind: 'edit', taskId: t.id, patch: /^(relance|rappel)/.test(simple(m[1])) ? { followUpMin: null } : { alarm: false } }
  }
  if ((m = text.match(/^(?:mets?|passe[rz]?)\s+(.+?)\s+en\s+(tr[eè]s important|critique|important|pas important|tr[eè]s urgent|urgent|pas urgent)e?$/i))
    || (m = text.match(/^(.+?)\s+(?:est|c'est)\s+(tr[eè]s important|critique|important|tr[eè]s urgent|urgent|pas urgent|pas important)e?$/i))) {
    const t = findTaskByWords(m[1], ctx, 'task')
    if (t) {
      const w = simple(m[2])
      const patch: TaskPatch = /urgent/.test(w) ? { urgency: (w.startsWith('pas') ? 0 : w.startsWith('tres') ? 3 : 2) as Level } : { importance: (w.startsWith('pas') ? 0 : w === 'critique' || w.startsWith('tres') ? 3 : 2) as Level }
      return { kind: 'edit', taskId: t.id, patch }
    }
  }
  if ((m = text.match(/^(?:renomme[rz]?|appelle[rz]?(?! moi))\s+(?:la t[âa]che\s+)?(.+?)\s+(?:en|par|comme)\s+[«"]?(.+?)[»"]?$/i))) {
    const t = findTaskByWords(m[1], ctx)
    if (t) return { kind: 'edit', taskId: t.id, patch: { title: cap(clean(m[2])) } }
  }

  // Reporter
  if ((m = text.match(/^(?:reporte[rz]?|repousse[rz]?|d[ée]cale[rz]?|remets?|d[ée]place[rz]?)\s+(.+)$/i))) {
    let rest = m[1]
    let to: SnoozeKindOrDate | undefined
    if (/\b(a|à) plus tard\b|\bplus tard\b/i.test(rest)) { to = 'later'; rest = rest.replace(/\s*(?:à|a)?\s*plus tard/i, '') }
    else if (/\bd'une heure\b|\bdans une heure\b/i.test(rest)) { to = '+1h'; rest = rest.replace(/\s*(?:d'une heure|dans une heure)/i, '') }
    else {
      const d = findDate(rest.replace(/\b(?:à|a|au|pour) (?=(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|la semaine|ce|le \d|\d))/i, ''), now)
      if (d) { to = d.date.toISOString(); rest = d.rest }
    }
    rest = rest.replace(/\s+(?:à|a|au|pour|de)\s*$/i, '')
    const t = findTaskByWords(rest, ctx)
    if (t) return { kind: 'snooze', taskId: t.id, to: to ?? 'tomorrow' }
  }

  // Ajouter à une liste : « ajoute du lait et des œufs aux courses », « mets X dans la liste Y »
  if ((m = text.match(/^(?:ajoute[rz]?|rajoute[rz]?|mets|mettre|note[rz]?|inscris)\s+(.+)\s+(?:à la liste|a la liste|dans la liste|sur la liste|aux|au|à|a|dans les|dans le|dans|sur)\s+(?:la liste\s+(?:de |des |du )?|ma liste\s+(?:de |des |du )?|liste\s+)?(.+)$/i))) {
    const l = findList(m[2], ctx)
    if (l) return { kind: 'listAdd', listId: l.id, items: splitItems(m[1]) }
  }
  // « Courses : lait, œufs »
  if ((m = text.match(/^(?:liste\s+)?([^:]{2,40})\s*:\s*(.+)$/i))) {
    const l = findList(m[1], ctx)
    if (l) return { kind: 'listAdd', listId: l.id, items: splitItems(m[2]) }
  }

  // Fil continu
  if ((m = text.match(/^(?:nouveau fil(?: continu)?|fil continu)\s*:?\s+(.+)$/i))) return buildTask(m[1], ctx, now, true)

  // Tâche explicite
  if ((m = text.match(/^(?:rappelle[- ]moi|rappelle[- ]toi|n'oublie pas|il faut que je|il faut|je dois|faut que je|t[âa]che\s*:?|nouvelle t[âa]che\s*:?|[àa] faire\s*:?|ajoute (?:une )?t[âa]che\s*:?|pense[rz]? [àa]|todo\s*:?)\s*(?:de |d'|que )?(.+)$/i))) {
    return buildTask(m[1], ctx, now)
  }

  // Tâche implicite : une phrase avec une date (« appeler le plombier demain 18h »)
  if (findDate(text, now) && !/\?$/.test(text) && !/^(?:quand|qu'est|quoi|est-ce)/.test(s)) return buildTask(text, ctx, now)

  return null
}
