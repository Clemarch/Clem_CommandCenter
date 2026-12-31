/**
 * Jarvis local : traduit une phrase française en UNE commande du Cockpit, sans réseau.
 * Règles écrites à la main, testées ; ce qui n'est pas compris retourne `null` (et part dans l'Inbox).
 * L'étage IA (V0.4) produira les mêmes commandes : l'exécution ne change pas.
 */
import type { DocType } from '../docRead'
import { applyWordRules, DEFAULT_WORD_RULES, intensities, type WordRule } from './wordRules'
import type { Level, SnoozeKindOrDate } from './types'
import type { ListItem } from '../../db/types'
import { findDate } from './dates'
import { WHOLE_DAY } from '../eventTime'
import { parseWaiting } from '../waiting'
import type { MoreCommand, StageEdit } from './moreActions'
import { parseHealth, type HealthInput } from '../life/health'
import { hashtagsIn } from '../rules/tags'
import { normalizePhrase, stem, stripAccents, tokenize } from '../../lib/text'

export type { SnoozeKindOrDate }

export interface Ctx {
  lists: Array<{ id: string; name: string; slug: string; projectId?: string }>
  listItems: Array<{ id: string; listId: string; text: string }>
  resolutions: Array<{ id: string; name: string; slug: string; description: string; autoTrack?: string }>
  projects: Array<{ id: string; name: string }>
  tasks: Array<{ id: string; title: string; kind: 'task' | 'thread'; projectId?: string; dueAt?: string; importance?: number; urgency?: number; timed?: boolean; waitingFor?: string }>
  /** V0.91 : faites depuis hier : à rouvrir si tu le demandes, jamais à reproposer. */
  doneLately?: Array<{ id: string; title: string }>
  /** V0.91 : ce qui attend dans l'Inbox. */
  inbox?: Array<{ id: string; label: string; plan?: string }>
  /** V1.01 : listes et projets que l'Inbox propose déjà de créer ; `from` : l'élément qui les propose. */
  pendingNew?: Array<{ from: string; kind: 'list' | 'project'; name: string; projectId?: string; newProject?: string }>
  /** V0.91 : e-mails retrouvés par l'IA (leur nom, pour les propositions). */
  mails?: Array<{ id: string; label: string }>
  /** V0.91 : l'instant présent : focus en cours, e-mails à traiter. */
  nowLine?: string
  /** Titres des notes (V0.21) ; le texte n'est envoyé que par le contexte total (V0.25), si le réglage le permet. */
  notes?: Array<{ id: string; title: string; projectId?: string }>
  /** V0.91 : projets nommés dans la phrase : leurs objets passent avant les autres dans ce que l'IA reçoit. */
  named?: string[]
  /** Ce que Jarvis vient de faire (moins de 30 min) : cible des corrections « non, je voulais… ». */
  last?: LastAction
  /** Règles de langage apprises (« apprendre… » = un fil tous les 2 jours). */
  rules?: LangRule[]
  /** Profils de focus (« focus lecture »). */
  focusProfiles?: Array<{ name: string; minutes: number }>
  /** Calendriers où créer un événement (V0.13) ; shared = celui que tu partages, `with` = avec qui. */
  calendars?: Array<{ title: string; shared?: boolean; with?: string; isDefault?: boolean }>
  /** Objets cités par l'utilisateur (@) ou ouverts à l'écran : la demande porte sur eux (V0.18). */
  focus?: Array<{ type: 'task' | 'note' | 'project' | 'listItem' | 'resolution' | 'list'; id: string; label: string }>
  /** Corrections passées : ce que l'utilisateur a dit, ce que Jarvis a fait de travers, ce qu'il voulait (V0.18). */
  lessons?: Lesson[]
  /** Mots-règles (V0.24) : « hyper », « parfois », « continue »… réglent un champ au lieu d'aller dans le titre. */
  wordRules?: WordRule[]
  /** Ce que Jarvis sait de l'utilisateur (V0.23), en phrases courtes. */
  memory?: string[]
  /** V0.44 : fiche « Mon contexte » (résumé court), pour que Jarvis connaisse ta vie. */
  life?: string
  /** Derniers échanges avec Jarvis, en texte court (V0.18) : pour comprendre « tu t'es trompé, c'était l'autre ». */
  history?: string
  /** Événements des 14 prochains jours (V0.22) : Jarvis peut les modifier ou les retirer. */
  events?: Array<{ id: string; title: string; start: string; end: string; allDay?: boolean; calendar?: string }>
  /** V0.52 : documents (PDF), une ligne chacun, que Jarvis peut corriger. */
  docs?: Array<{ id: string; title: string; line: string }>
  /** V0.25 : contexte total choisi sur l'iPhone (objets liés, notes lues, fiches projets, voyage). */
  total?: import('./context').TotalContext
  /** V0.26 : la dernière proposition (en attente ou appliquée), que la phrase peut commenter. */
  proposal?: { open: boolean; lines: string[] }
  /** V0.77 : ce que tu as déjà gardé et qui ressemble au contenu reçu. */
  kept?: import('./kin').KeptThing[]
  /** V0.77 : règles tirées de tes choix, pour un contenu reçu. */
  choiceRules?: string[]
  /** V0.77 : tes réponses sur la fiche : ce que tu y dis est une information sûre. */
  replies?: string[]
}

/** Une correction retenue : sert d'exemple à l'IA pour ne pas refaire la même erreur. */
export interface Lesson { said: string; wrong: string; right: string; at: string }

/** Dernière chose créée ou modifiée par Jarvis. */
export interface LastAction {
  at: string
  text: string
  type: 'task' | 'note' | 'listItem' | 'project' | 'event' | 'list'
  id: string
  /** Vrai si Jarvis l'a créée (une correction peut alors la transformer ou la supprimer). */
  created: boolean
  title?: string
}

/** Règle apprise : un mot de l'utilisateur → un réglage. */
export interface LangRule {
  word: string
  thread?: boolean
  nudgeEveryDays?: number
  projectId?: string
  listId?: string
  resolutionId?: string
  at: string
}

/** Élément riche d'une liste thématique (V0.28). */
export type RichItem = Partial<Pick<ListItem, 'kind' | 'summary' | 'url' | 'info' | 'attachmentId' | 'notes'>>

export interface MoveTarget { type: 'task' | 'note' | 'list'; id: string }

export type Command =
  | { kind: 'listAdd'; listId: string; items: string[]; /** V0.28 : éléments riches, alignés sur items. */ rich?: RichItem[]; /** rangés dans la liste créée par la même proposition */ newList?: boolean; /** V1.01 : la liste visée, pour la recréer si elle disparaît avant ton accord. */ made?: { name: string; projectId?: string } }
  | { kind: 'list'; name: string; projectId?: string; newProject?: boolean; /** V1.01 : créée entre-temps par une autre proposition. */ is?: string }
  | { kind: 'listCheck'; itemId: string }
  | { kind: 'task'; title: string; details?: string; dueAt?: string; hardDeadline?: string; importance?: Level; urgency?: Level; projectId?: string; tags: string[]; thread?: boolean; nudgeEveryDays?: number; followUpMin?: number; alarm?: boolean; durationMin?: number; /** V0.26 : rangée dans le projet créé par la même proposition. */ newProject?: boolean; /** V0.49 : en attente de quelqu'un (délégation, réponse attendue). */ waitingOn?: { who: string; kind: 'delegated' | 'reply' }; /** V0.73 : rappel posé à l'arrivée dans cette ville : il suit le trajet. */ arrival?: string }
  | { kind: 'complete'; taskId: string }
  | { kind: 'snooze'; taskId: string; to: SnoozeKindOrDate }
  | { kind: 'increment'; resolutionId: string; n: number; comment?: string }
  | { kind: 'session'; taskId: string; note?: string }
  | { kind: 'note'; title: string; body: string; projectId?: string; tags: string[]; newProject?: boolean; /** V1.01 : la note créée entre-temps par une proposition jumelle : elle est complétée. */ is?: string }
  | { kind: 'project'; name: string; startDate?: string; is?: string; /** V1.02 : un apprentissage demandé comme une tâche : sa date limite et ses détails suivent. */ targetDate?: string; description?: string }
  | { kind: 'edit'; taskId: string; patch: TaskPatch }
  | { kind: 'tidy' }
  | { kind: 'delete'; target: { type: 'task' | 'note' | 'listItem'; id: string } }
  | { kind: 'toNote'; taskId: string }
  | { kind: 'toList'; taskId: string; listId: string }
  | { kind: 'moveItem'; itemId: string; listId: string }
  | { kind: 'moveNote'; noteId: string; projectId: string | null }
  /** V0.91 : ranger d'un coup des tâches, des notes et des listes dans un projet. */
  | { kind: 'moveAll'; targets: MoveTarget[]; projectId: string | null; newProject?: boolean }
  | { kind: 'cancelLast' }
  | { kind: 'learn'; rule: LangRule; label: string }
  | { kind: 'batch'; commands: Command[] }
  | { kind: 'focusStart'; minutes?: number; taskId?: string; title?: string; profile?: string; rounds?: number }
  | { kind: 'focusExtend'; minutes: number }
  | { kind: 'focusProfile'; name: string; minutes?: number; allow?: string[]; fromCurrent?: boolean; remove?: boolean }
  | { kind: 'focusStop' }
  | { kind: 'event'; title: string; start: string; end?: string; allDay?: boolean; location?: string; notes?: string; calendar?: string; noAutoTasks?: boolean; /** V0.26 : validé par l'utilisateur (revue, « ok ») : part tout de suite vers le Calendrier. */ confirmed?: boolean; /** V0.73 : dit par toi sans heure : Jarvis la demande au lieu de l'estimer. */ askTime?: boolean }
  | { kind: 'focusAllow'; add: string[]; remove: string[]; only?: boolean; forMin?: number }
  /** Mettre en forme des notes (titres, gras, listes…) : notes précises, d'un projet, ou toutes. */
  | { kind: 'formatNotes'; noteIds?: string[]; projectId?: string; all?: boolean }
  /** V0.21 : Jarvis a la main sur tout */
  | { kind: 'resolution'; name: string; description?: string; goal?: { n: number; per: 'week' | 'month' | 'year' }; streak?: { every: number; unit: 'day' | 'week' | 'month' | 'year' } }
  | { kind: 'noteEdit'; noteId: string; title?: string; append?: string; projectId?: string | null; /** V0.91 */ tags?: string[]; pinned?: boolean; replace?: { from: string; to: string } }
  | { kind: 'projectEdit'; projectId: string; name?: string; status?: 'idea' | 'active' | 'paused' | 'done'; emoji?: string; remove?: boolean; /** V0.91 */ description?: string; startDate?: string | null; endDate?: string | null; stages?: StageEdit[] }
  | { kind: 'link'; a: { type: 'task' | 'note'; id: string }; b: { type: 'task' | 'note' | 'project'; id: string } }
  | { kind: 'ask'; question: string; options: string[] }
  | { kind: 'remember'; fact: string }
  | { kind: 'breakdown'; taskId: string; steps: Array<{ title: string; durationMin?: number }>; sequential?: boolean }
  | { kind: 'depend'; taskId: string; on: string; remove?: boolean }
  | { kind: 'eventEdit'; eventId: string; title?: string; start?: string; end?: string; allDay?: boolean; location?: string }
  | { kind: 'eventDelete'; eventId: string }
  /** V0.52 : un moment en plus dans le programme du voyage (Cockpit seulement) */
  /** V0.73 : une étape ne fait plus partie du voyage (ou y revient), pour toutes les versions du carnet */
  | { kind: 'tripPlace'; places: string[]; date?: string; back?: boolean }
  | { kind: 'programAdd'; title: string; start: string; end?: string }
  /** V0.52 : corriger la fiche d'un document (PDF) ; from = date à remplacer (AAAA-MM-JJ) */
  | { kind: 'docEdit'; docId: string; title?: string; type?: DocType; amount?: string; done?: boolean; locked?: boolean; date?: { from?: string; day: string; time?: string } }
  /** V0.52 : proposer les dates d'un document pour l'agenda et les tâches */
  | { kind: 'docDates'; docId: string }
  /** V0.84 : supprimer un document. Sans `with`, Jarvis montre d'abord ce qui en vient. */
  | { kind: 'docDelete'; docId: string; with?: 'all' | 'none' }
  /** V0.68 : mettre le Calendrier au niveau du carnet : ajouter, déplacer, retirer ce qui vient d'une ancienne version. */
  | { kind: 'tripSync' }
  | { kind: 'planDay'; day: 'today' | 'tomorrow' }
  | { kind: 'replan' }
  | { kind: 'noteSynth'; noteId: string; mode: 'summary' | 'plan' }
  | { kind: 'extractTasks'; noteId: string }
  | { kind: 'mergeNotes'; noteIds: string[]; query?: string; title?: string; projectId?: string }
  /** V0.50 : nuit et pas envoyés par le Raccourci Santé */
  | { kind: 'health'; input: HealthInput }
  /** V0.50 : poser dans l'agenda les séances qui manquent cette semaine à un suivi hebdomadaire */
  | { kind: 'placeHabit'; resolutionId: string; minutes?: number }
  | { kind: 'deepWork'; patch: { on?: boolean; days?: number[]; start?: string; end?: string; toCalendar?: boolean } }
  /** V0.91 : rouvrir, corriger un élément, une liste, un suivi, trier l'Inbox et les e-mails */
  | MoreCommand

/** Modifications qu'on peut demander sur une tâche existante (null = retirer). */
export interface TaskPatch {
  followUpMin?: number | null
  alarm?: boolean
  importance?: Level
  urgency?: Level
  title?: string
  /** true : devient un fil continu ; false : redevient une tâche. */
  thread?: boolean
  nudgeEveryDays?: number
  dueAt?: string | null
  projectId?: string | null
  recurrence?: { every: number; unit: 'day' | 'week' | 'month' } | null
  /** Deadline obligatoire (null = retirer). */
  hardDeadline?: string | null
  /** Texte ajouté aux détails de la tâche (à la suite de l'existant). */
  addDetails?: string
  /** V0.91 : remplace tout le texte des détails. */
  details?: string
  /** V0.91 : la liste complète des mots-clés. */
  tags?: string[]
  /** V0.91 : étape du projet, par son nom (null = aucune). */
  stage?: string | null
  /** V0.91 : la personne attendue (null = plus personne). */
  waitingOn?: string | null
  /** Durée prévue en minutes (null = revenir à l'estimation). */
  durationMin?: number | null
  /** Règle à retenir après une correction. */
  learn?: LangRule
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

/** Règle apprise dont le mot est dans la requête (« courses » → la liste Courses). */
function ruled<K extends 'listId' | 'projectId' | 'resolutionId'>(query: string, ctx: Ctx, key: K): string | undefined {
  const q = ` ${simple(query).replace(/[^a-z0-9']+/g, ' ')} `
  return ctx.rules?.find((r) => r[key] && q.includes(` ${r.word} `))?.[key]
}

export function findList(query: string, ctx: Ctx) {
  const id = ruled(query, ctx, 'listId')
  if (id) { const l = ctx.lists.find((x) => x.id === id); if (l) return l }
  return bestMatch(query.replace(/\bliste( de)?\b/gi, ''), ctx.lists, (l) => [l.name, l.slug.replace(/-/g, ' ')], 0.6)
}

export function findResolution(query: string, ctx: Ctx) {
  const rid = ruled(query, ctx, 'resolutionId')
  if (rid) { const r = ctx.resolutions.find((x) => x.id === rid); if (r) return r }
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
 * Pour modifier ou reporter, un mot-clé suffit (« gants ») : si tous les mots de la demande
 * sont dans le titre d'une seule tâche, c'est elle. Sinon, la recherche habituelle.
 */
export function findTaskByWords(q: string, ctx: Ctx, kind?: 'task' | 'thread') {
  const exact = findTask(q, ctx, kind)
  if (exact) return exact
  const words = tokenize(q.replace(ARTICLE, ''))
  if (!words.length) return undefined
  const hits = ctx.tasks.filter((t) => (!kind || t.kind === kind) && words.every((w) => tokenize(t.title).some((x) => x === w || (w.length >= 4 && x.startsWith(w)))))
  return hits.length === 1 ? hits[0] : undefined
}

export function levels(text: string, rules?: WordRule[]): { text: string; importance?: Level; urgency?: Level } {
  let importance: Level | undefined
  let urgency: Level | undefined
  let t = text
  // V0.24 : l'intensité dite devant le mot (« hyper important », « assez urgent », « pas très urgent ») vient des
  // mots-règles (réglables) ; elle donne le niveau et disparaît du titre, avec son « c'est » éventuel.
  const LEAD = "(?:(?:c'est|c est|et|mais|,)\\s+)*"
  const ints = intensities(rules ?? DEFAULT_WORD_RULES)
  const MODS = ints.map(([w]) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const levelOf = (word: string, set: (l: Level) => void, strong: string) => {
    const re = new RegExp(`${LEAD}\\b(?:(${MODS})\\s+)?(${word})e?s?\\b`, 'g')
    // « critique », « vital » seuls ne comptent qu'en fin de phrase (« lire la critique du film » reste un titre)
    const m = [...simple(t).matchAll(re)].find((x) => !new RegExp(`^(?:${strong})$`).test(x[2]) || x[1] || /^[\s,.!]*(?:$|et\b)/.test(simple(t).slice((x.index ?? 0) + x[0].length)))
    if (!m) return
    const mod = ints.find(([w]) => w === m[1])?.[1]
    const isStrong = new RegExp(`^(?:${strong})$`).test(m[2])
    set(mod === 0 ? 0 : isStrong ? 3 : mod ?? 2)
    t = t.slice(0, m.index) + ' ' + t.slice((m.index ?? 0) + m[0].length)
  }
  levelOf('critique|vitale?|cruciale?|prioritaire|important', (l) => { importance = l }, 'critique|vitale?|cruciale?')
  levelOf('immediatement|tout de suite|urgent', (l) => { urgency = l }, 'immediatement|tout de suite')
  // le texte simplifié et le texte réel ont la même longueur : on nettoie aussi les accents restants
  if (importance !== undefined || urgency !== undefined) {
    // « …, important et urgent » / « c'est très important » : on retire les liaisons restées seules
    for (let i = 0; i < 3; i++) t = t.replace(/(?:[\s,]+(?:et|c'est|c est|mais|tres|très))+[\s,.!]*$/i, '').replace(/[\s,]+$/, '')
  }
  return { text: clean(t), importance, urgency }
}

export function findProject(query: string, ctx: Ctx, min = 0.4) {
  const id = ruled(query, ctx, 'projectId')
  if (id) { const p = ctx.projects.find((x) => x.id === id); if (p) return p }
  return bestMatch(query, ctx.projects, (x) => [x.name], min)
}

function projectIn(text: string, ctx: Ctx): { text: string; projectId?: string } {
  const m = text.match(/\s*[\s,(]\s*(?:pour|dans|au|du) (?:le )?projet\s+(.+?)\)?\s*$/i)
  if (m) {
    const p = findProject(m[1], ctx)
    if (p) return { text: clean(text.slice(0, m.index)), projectId: p.id }
  }
  return { text }
}

/** V0.81 : « note pour le potager : arroser le matin », « note pour Lyon que le musée ferme le lundi » : le projet est dit en tête. */
function projectFirst(text: string, ctx: Ctx): { text: string; projectId?: string } {
  const m = text.match(/^(?:pour|dans|sur)\s+(?:le |la |les |l['’]|mon |ma |mes )?(?:projet\s+)?([^:\n]{2,40}?)(?:\s*:\s*|\s+que\s+|\s+qu['’])(\S[\s\S]*)$/i)
  // « Lyon » pour « Week-end à Lyon » : un seul projet porte ces mots
  const words = (x: string) => simple(x).split(/[^\p{L}\d]+/u).filter(Boolean)
  const named = m ? ctx.projects.filter((x) => words(m[1]).every((w) => words(x.name).includes(w))) : []
  const p = m ? findProject(m[1], ctx) ?? (named.length === 1 ? named[0] : undefined) : undefined
  return p ? { text: m![2].trim(), projectId: p.id } : projectIn(text, ctx)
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
/**
 * Retire la consigne d'un titre (V0.20) : « peux-tu me créer une tâche pour appeler la banque » → « appeler la banque ».
 * Une consigne adressée à Jarvis ne doit jamais devenir le titre d'une tâche.
 */
const TASK_WANT = /^(?:je (?:veux|voudrais)|il me faut|j'ai besoin d'|j'aimerais)\s*(?:une?|1)\s+(?:seule?\s+|nouvelle?\s+|petite?\s+)?(?:t[âa]che|rappel|todo)\b\s*(?::|pour\s+(?:me\s+(?:rappeler|dire)\s+)?|afin\s+(?:de\s+|d')|de\s+|d')?\s*(?:(?:de|d'|que)\s+)?/i
const TASK_ORDER = /^(?:(?:est-ce que )?(?:tu peux|peux-tu|pourrais-tu|tu pourrais|merci de|il faut que (?:je|tu)|je (?:veux|voudrais|dois)|j'aimerais)\s+)?(?:me\s+|m')?(?:cr[ée]{1,2}r?|cr[ée]es?|ajoute[rz]?|fai[st]|faire|mets?|mettre|programme[rz]?|planifie[rz]?|cale[rz]?|pr[ée]voi[rst]?)(?:[- ]?moi)?\s+(?:une?|1)\s+(?:seule?\s+|nouvelle?\s+|petite?\s+|autre\s+)?(?:t[âa]che|rappel|todo|to-do)\b\s*(?::|pour\s+(?:me\s+(?:rappeler|dire)\s+)?|afin\s+(?:de\s+|d')|qui\s+(?:dit|me\s+rappelle)\s+|de\s+|d')?\s*(?:(?:de|d'|que)\s+)?/i
export function stripTaskOrder(raw: string): string {
  const t = raw.trim()
  const m = TASK_ORDER.exec(t) ?? TASK_WANT.exec(t)
  return stripTaskLabel(m && m[0].trim() ? t.slice(m[0].length).replace(/^[\s,;:.-]+/, '').trim() : t)
}

/**
 * V0.44 : un titre ne commence jamais par l'étiquette de ce qu'il est. « Tâche : appeler maman », « Tâche appeler
 * le garage », « Nouvelle tâche - payer la facture », « Rappel : rappeler Paul », « To-do : laver » → l'action seule.
 * « Tâches administratives » (un sujet) ou « Rappel vaccin » (sans séparateur ni verbe) restent tels quels.
 */
const LABEL_HEAD = /^(?:(?:une?|la|ma|nouvelle|petite|autre)\s+)?(?:t[âa]che|todo|to-do|rappel|[àa] faire|action|reminder)(?:\s+(?:[àa] faire|de rappel|importante|urgente|rapide|simple))?/i
const INFINITIVE = String.raw`(?:(?:me|m'|se|s'|te|t')\s*)?\p{L}+(?<!è)(?:er|ir|re|oir)\b`
const LABEL_SEP = new RegExp(String.raw`^\s*(?:[:\-–—>»|«"“]+\s*|\s+(?:pour|afin\s+de|afin\s+d'|qui\s+consiste\s+[àa]|consistant\s+[àa]|de|d')\s*(?=${INFINITIVE})|\s+(?=${INFINITIVE}))`, 'iu')
export function stripTaskLabel(raw: string): string {
  let t = raw.trim()
  for (let i = 0; i < 2; i++) {
    const h = LABEL_HEAD.exec(t)
    if (!h) break
    const after = t.slice(h[0].length)
    const s = LABEL_SEP.exec(after)
    if (!s) break
    // « Rappel loyer », « Rappel dossier » : après « rappel », seul un séparateur (« : », « - », « pour ») compte
    if (/^(?:\S+\s+)?(?:rappel|reminder)$/i.test(h[0].trim()) && !/[:\-–—>»|«"“]|pour|afin|de|d'/i.test(s[0])) break
    const rest = after.slice(s[0].length).replace(/^[\s,;:.\-–—«"“]+/, '').replace(/\s*[»"”]\s*$/, '').trim()
    if (rest.length < 3) break
    t = rest
  }
  return t
}

/**
 * V0.39 : un titre de tâche n'est jamais une consigne. « Jarvis crée une tâche à partir de cet e-mail (ce que je
 * dois faire…) » devient l'objet de l'e-mail (ou la précision donnée après « : »). Sert à la création et au rangement.
 */
const MAIL_ORDER = /^(?:[àa] partir d[eu']\s*|depuis\s+|pour\s+|avec\s+|sur\s+)?(?:cet|cette|ce|l'|le|un)\s*(?:e-?mail|mail|message|courriel)\b\s*(?:\([^)]*\)?)?\s*/i
const MAIL_VERB = /^(?:trie|analyse|lis|traite)\s+(?:cet|ce|l')\s*(?:e-?mail|mail|message)\b\s*/i
export function mailSubject(details: string): string {
  const s = /^Objet\s*:\s*(.+)$/im.exec(details)?.[1]?.replace(/^(?:(?:re|tr|fwd?|fw|réf)\s*:\s*)+/i, '').trim() ?? ''
  return s.length >= 3 ? s.slice(0, 90) : ''
}
export function cleanTaskTitle(title: string, details = ''): string {
  const t = stripTaskOrder(stripWake(title))
  const m = MAIL_ORDER.exec(t) ?? MAIL_VERB.exec(t)
  const fromMail = Boolean(m && m[0].trim()) || (t !== title.trim() && !t)
  let out = t
  if (fromMail) {
    const hint = m ? t.slice(m[0].length).replace(/^[\s:,;.-]+/, '').trim() : ''
    out = hint.length >= 3 ? hint : mailSubject(details) || 'E-mail à traiter'
  }
  return out ? out[0].toUpperCase() + out.slice(1) : title
}

export function parseTask(raw: string, ctx: Ctx, now: Date = new Date()) {
  const c = buildTask(stripTaskOrder(stripWake(raw)).replace(/^(?:rappelle[- ]moi|n'oublie pas|il faut que je|je dois|penser? [àa])\s*(?:de |d'|que )?/i, ''), ctx, now)
  return c?.kind === 'task' ? c : null
}

/** Règle de création qui s'applique à un titre (son mot est dans le titre). */
function ruleFor(title: string, ctx: Ctx): LangRule | undefined {
  const t = ` ${simple(title).replace(/[^a-z0-9']+/g, ' ')} `
  return ctx.rules?.find((r) => (r.thread || r.projectId) && !r.listId && !r.resolutionId && t.includes(` ${r.word} `))
}

/** Durée dite dans la capture (V0.22) : « (30 min) », « pendant 2h », « durée 1h30 », « prévoir 45 min ». */
const CAPTURE_DURATION = /\s*(?:\(|\b(?:pendant|dur[ée]e(?: de| :)?|pr[ée]voir|compter|ça prend|ca prend))\s*(\d+(?:[.,]\d+)?)\s*(h(?![a-z])|heures?|min(?:utes?)?|mn)\s*(\d{1,2})?\s*\)?/i
export function captureDuration(text: string): { min?: number; rest: string } {
  const m = CAPTURE_DURATION.exec(text)
  if (!m) return { rest: text }
  const n = Number(m[1].replace(',', '.'))
  const min = /^h/i.test(m[2]) ? n * 60 + (m[3] ? Number(m[3]) : 0) : n
  if (min < 5 || min > 600) return { rest: text }
  return { min: Math.round(min / 5) * 5, rest: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').trim() }
}

function buildTask(raw: string, ctx: Ctx, now: Date, thread = false): Command | null {
  const opts = extractReminderOptions(raw)
  const dur = captureDuration(opts.text)
  let text = dur.rest
  const tags = hashtagsIn(` ${text}`)
  text = text.replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, ' ')
  const proj = projectIn(text, ctx); text = proj.text
  const lv = levels(text, ctx.wordRules); text = lv.text
  // V0.24 : mots-règles (« continue », « parfois », « vite fait »…) : un réglage, jamais dans le titre
  const wr = applyWordRules(text, ctx.wordRules ?? DEFAULT_WORD_RULES); text = wr.text
  if (wr.thread) thread = true
  // V0.47.2 : un fil « rappelle-moi tous les jours » : la fréquence dite devient la relance du fil (pas 7 jours d'office)
  const ev = thread ? parseEvery(text) : { text }
  text = ev.text
  const d = findDate(text, now)
  if (d) text = d.rest
  const title = cap(clean(text.replace(/^(?:de |d')/i, '')).replace(/^[«"“]\s*(.+?)\s*[»"”]$/, '$1'))
  if (!title) return null
  // Règles apprises : « apprendre… » devient un fil tous les 2 jours, etc.
  const rule = ruleFor(title, ctx)
  if (rule?.thread) thread = true
  const nudge = thread ? (ev.every ? daysOf(ev.every) : undefined) ?? wr.nudgeEveryDays ?? rule?.nudgeEveryDays : undefined
  return {
    kind: 'task', title, tags: [...new Set([...tags, ...wr.tags])], projectId: proj.projectId ?? rule?.projectId, importance: lv.importance ?? wr.importance, urgency: lv.urgency ?? wr.urgency, thread,
    ...(nudge ? { nudgeEveryDays: nudge } : {}),
    followUpMin: opts.followUpMin, alarm: opts.alarm,
    ...(dur.min ?? wr.durationMin ? { durationMin: dur.min ?? wr.durationMin } : {}),
    dueAt: d && !d.deadline ? new Date(d.date.getTime() - (opts.earlyMin ?? 0) * 60_000).toISOString() : undefined,
    hardDeadline: d?.deadline ? d.date.toISOString() : undefined,
  }
}

export function parseCommand(input: string, ctx: Ctx, now: Date = new Date()): Command | null {
  // V0.24 : « fusionne toutes mes notes sur la Finlande » (l'app retrouve les notes elle-même)
  const mg = stripWake(input).replace(/[’]/g, "'").match(/^(?:peux-tu |tu peux )?(?:fusionne|assemble|regroupe|r[ée]unis|rassemble|combine|compile)[rz]?\s+(?:toutes\s+|tous\s+)?(?:mes\s+|les\s+)?notes\s+(?:sur|de|du|des|à propos de|a propos de|concernant|qui parlent d[eu']|li[ée]es? [àa])\s*(?:la |le |l'|les )?(.+?)(?:\s+(?:en une(?: seule)?(?: note)?|dans une(?: seule)? note|ensemble))?\s*[.!]?$/i)
  if (mg) return { kind: 'mergeNotes', noteIds: [], query: mg[1].trim() }
  const text = stripWake(input)
  if (!text) return null
  const s = simple(text)
  let m: RegExpMatchArray | null

  // « Annule », « annule ça » : défait ce que Jarvis vient de faire
  if (/^(?:annule[rz]?|d[ée]fais|undo)(?:[- ](?:le|la|les|[çc]a|tout|ce que tu viens de faire|la derni[eè]re(?: action)?))?$/i.test(text)) return { kind: 'cancelLast' }

  // Mode focus : « focus 30 min sur les impôts », « arrête le focus », « pendant le focus, autorise WhatsApp »
  const focus = parseFocus(text, ctx)
  if (focus) return focus

  // « Retiens que quand je dis X, c'est… » : une règle de langage
  const learned = parseLearn(text, ctx)
  if (learned) return learned

  // « Non, tu t'es trompé, je voulais un fil continu tous les 2 jours » : corrige la dernière action
  const corr = stripCorrection(text)
  if (corr.found) {
    if (!corr.rest) return ctx.last ? { kind: 'cancelLast' } : null
    const fresh = corr.strong && !(VERB_START.test(corr.rest) && !PRONOUN.test(corr.rest)) ? null : parseCommand(corr.rest, { ...ctx, last: undefined }, now)
    if (fresh) return fresh
    if (ctx.last) { const c = parseCorrection(corr.rest, ctx, now, corr.strong); if (c) return c }
    return corr.strong ? null : parseCommand(corr.rest, { ...ctx, last: undefined }, now)
  }

  // V0.50 : « santé sommeil 6h40 pas 8432 » (Raccourci Santé, chaque matin)
  const health = parseHealth(text, now)
  if (health) return { kind: 'health', input: health }
  // V0.50 : « place mes séances de sport », « cale mon sport de la semaine dans l'agenda »
  if ((m = simple(text).match(/^(?:place[rz]?|cale[rz]?|planifie[rz]?|programme[rz]?|pose[rz]?|mets?)(?:[- ]moi)?\s+(?:mes |les |mon |ma )?(?:(\d|deux|trois|quatre|cinq) )?(?:seances?|sessions?|creneaux?|moments?)?\s*(?:de |d'|du |de la )?(.+?)(?:\s+(?:de|pour|cette) (?:la |cette )?semaine)?(?:\s+dans (?:l'|mon )?agenda)?(?:\s+de (\d+)\s*(?:min|h))?$/))) {
    // Seulement une demande claire (« séances », « de la semaine », « dans l'agenda ») sur un suivi nommé en 1 à 3 mots
    const clear = /\b(?:seances?|sessions?|semaine|agenda)\b/.test(simple(text)) && m[2].split(/\s+/).length <= 3
    const r = clear ? findResolution(m[2], ctx) : undefined
    if (r) return { kind: 'placeHabit', resolutionId: r.id }
  }

  // V0.49 : « délègue la compta à Paul pour vendredi », « j'attends le devis de Marc » : une tâche en attente, relancée à la date dite
  const wt = parseWaiting(text, now)
  if (wt) return { kind: 'task', title: wt.title, dueAt: wt.dueAt, tags: [], waitingOn: { who: wt.who, kind: wt.kind } }

  // « Ajoute au calendrier dîner chez Paul samedi 20h », « mets dans l'agenda partagé le dentiste jeudi 14h »
  const ev = parseEvent(text, now)
  if (ev) return ev

  // « Mets en forme la note Japon », « structure les notes du projet Pérou », « mets à jour mes notes avec des titres et du gras »
  const fmt = parseFormatNotes(text, ctx)
  if (fmt) return fmt

  // Note (et ses synonymes : mémo, idée, retiens que…)
  if ((m = text.match(/^(?:nouvelle note|note|noter|prends? note|prendre note)(?:\s+que|\s*:)?\s+([\s\S]+)$/i))
    || (m = text.match(/^(?:nouveau m[ée]mo|nouvelle id[ée]e|m[ée]mo|id[ée]e|pense[- ]b[êe]te|[àa] retenir|info)\s*:\s*([\s\S]+)$/i))
    || (m = text.match(/^(?:retiens|souviens[- ]toi|garde en t[êe]te)\s+(?:que\s+|qu')([\s\S]+)$/i))) {
    const body = m[1].trim()
    const proj = projectFirst(body, ctx)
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
  if ((m = text.match(/^(?:coche[rz]?|termine[rz]?|valide[rz]?|j'ai (?:fini|termin[ée]|fait|achet[ée]|pris|r[ée]gl[ée]|pay[ée]|envoy[ée]|appel[ée]|boucl[ée]|rendu|post[ée]|d[ée]pos[ée]|r[ée]cup[ée]r[ée]|r[ée]serv[ée]|lu|vu)|c'est fait\s*:?|c'est bon pour|ok pour|check|boucle[rz]?|fait\s*:)\s+(.+)$/i)) || (m = text.match(/^(.+?)\s*(?:,\s*)?(?:c'est fait|est fait|c'est r[ée]gl[ée]|termin[ée]e?)$/i))) {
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

  // Transformer, déplacer, supprimer (réorganisation en langage libre)
  const reorg = parseReorganize(text, ctx, now)
  if (reorg) return reorg

  // Reporter
  if ((m = text.match(/^(?:reporte[rz]?|repousse[rz]?|d[ée]cale[rz]?|remets?|d[ée]place[rz]?|recule[rz]?|glisse[rz]?|pousse[rz]?|bascule[rz]?)\s+(.+)$/i))) {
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

  // « Il manque du lait », « on n'a plus de café », « acheter des piles » : la liste Courses
  if ((m = text.match(/^(?:il (?:me |nous )?manque|on n'a plus|on a plus|il n'y a plus|y a plus|plus de|ach[eè]te[rz]?|rach[eè]te[rz]?|pense[rz]? [àa] acheter)\s+(.+)$/i)) && !findDate(m[1], now)) {
    const l = ctx.lists.find((x) => x.slug === 'courses') ?? findList('courses', ctx)
    if (l) return { kind: 'listAdd', listId: l.id, items: splitItems(m[1].replace(/^(?:de |d')/i, '')) }
  }

  // Fil continu
  if ((m = text.match(/^(?:nouveau (?:fil|sujet|chantier)(?: continu| de fond| rouge)?|fil (?:continu|rouge)|sujet de fond)\s*:?\s+(.+)$/i))) {
    const ev = parseEvery(m[1])
    const c = buildTask(ev.text, ctx, now, true)
    return c?.kind === 'task' && ev.every ? { ...c, nudgeEveryDays: daysOf(ev.every) } : c
  }

  // Tâche explicite
  if ((m = text.match(/^(?:rappelle[- ]moi|rappelle[- ]toi|n'oublie pas|(?:ne )?pas oublier|il faut que je|il faudrait que je|faudrait que je|il faut|je dois|faut que je|j'ai besoin de|il me faut|je vais devoir|pr[ée]vois|pr[ée]voir|[àa] pr[ée]voir|t[âa]che\s*:?|nouvelle t[âa]che\s*:?|[àa] faire\s*:?|ajoute (?:une )?t[âa]che\s*:?|pense[rz]? [àa]|todo\s*:?)\s*(?:de |d'|que )?(.+)$/i))) {
    return buildTask(m[1], ctx, now)
  }

  // Tâche implicite : une phrase avec une date (« appeler le plombier demain 18h »)
  if (findDate(text, now) && !/\?$/.test(text) && !/^(?:quand|qu'est|quoi|est-ce)/.test(s)) return buildTask(text, ctx, now)

  return null
}


// ─── V0.8 : corrections, règles apprises, réorganisation ─────────────────────

const NUMS: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, quinze: 15, vingt: 20, trente: 30 }
const VERB_START = /^(?:ajoute|rajoute|mets|met|note|cr[ée]e|rappelle|coche|reporte|repousse|d[ée]cale|supprime|efface|nouveau|nouvelle|il faut|je dois|achète|achete)\b/i
const PRONOUN = /^\S+[- ](?:le|la|les|l[àa])\b|^\S+ (?:[çc]a|l'|le|la)\b/i

/** « tous les 2 jours », « chaque semaine », « une fois par mois » : retire l'expression du texte. */
export function parseEvery(text: string): { text: string; every?: { n: number; unit: 'day' | 'week' | 'month' } } {
  const re = /[,\s]*(?:avec (?:un |une )?(?:rappel|relance)s?\s*|et (?:un |une )?(?:rappel|relance)\s*|(?:rappel|relance)s?\s*|qui (?:revient|se r[ée]p[eè]te|me relance)\s*|(?:et )?(?:rappelle|relance)[- ]moi(?: [çc]a| le| la)?\s*)?(?:tous les|toutes les|chaque|une fois (?:par|tous les|toutes les))\s*(\d{1,3}|un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|quinze|vingt|trente)?\s*(jours?|semaines?|mois)\b/i
  const m = text.match(re)
  if (!m) return { text }
  const n = m[1] ? (NUMS[m[1].toLowerCase()] ?? Number(m[1])) : 1
  const u = simple(m[2])
  const unit = u.startsWith('jour') ? 'day' : u.startsWith('semaine') ? 'week' : 'month'
  return { text: clean(text.slice(0, m.index) + ' ' + text.slice((m.index ?? 0) + m[0].length)), every: { n: Math.max(1, Math.min(365, n)), unit } }
}
export const daysOf = (e: { n: number; unit: 'day' | 'week' | 'month' }) => e.n * (e.unit === 'day' ? 1 : e.unit === 'week' ? 7 : 30)

const CORRECTION = /^(?:non+|nan|mais non|non pas [çc]a|pas [çc]a|corrige(?!\s+(?:les|mes|tous|toutes|des|la t[âa]che|le titre))(?:[- ](?:le|la|moi [çc]a)| [çc]a)?|correction|rectifie(?:[- ](?:le|la))?|erreur|tu t'es tromp[ée]e?|t'es tromp[ée]e?|tu t'es plant[ée]e?|tu as fait (?:une )?erreur|je me suis tromp[ée]e?|c'est pas [çc]a|oups|attends|en fait|plut[ôo]t|change[- ](?:le|la|[çc]a)|modifie[- ](?:le|la|[çc]a)|je voulais(?: dire)?|j'voulais(?: dire)?|je pensais|c'[ée]tait)(?=$|[\s,.:!;-])[\s,.:!;-]*/i
const WEAK = /^(?:je voulais|j'voulais|je pensais|en fait|c'[ée]tait)/i

/** Retire les mots de correction en tête (« non, tu t'es trompé, je voulais… »). */
export function stripCorrection(text: string): { found: boolean; strong: boolean; rest: string } {
  let rest = text
  let found = false
  let strong = false
  for (let i = 0; i < 6; i++) {
    const m = rest.match(CORRECTION)
    if (!m) break
    found = true
    if (!WEAK.test(m[0])) strong = true
    rest = rest.slice(m[0].length)
  }
  return { found, strong, rest: clean(rest) }
}

/** Mot retenu d'un titre pour une règle (« Apprendre le finnois » → « apprendre »). */
function keyWord(title: string): string | undefined {
  const STOP = new Set(['faire', 'le', 'la', 'les', 'un', 'une', 'des', 'mon', 'ma', 'mes', 'nouveau', 'nouvelle'])
  return simple(title).split(/[^a-z0-9']+/).find((w) => w.length >= 3 && !STOP.has(w))
}

/** Applique une correction à la dernière action de Jarvis. */
function parseCorrection(raw: string, ctx: Ctx, now: Date, strong: boolean): Command | null {
  const last = ctx.last
  if (!last) return null
  let t = raw.replace(/^(?:c'est|c'[ée]tait|ce sera|ce serait|ça doit [êe]tre|il fallait|fallait|fais[- ]en|mets[- ]le|mets[- ]la|passe[- ]le|passe[- ]la|transforme[- ]le|transforme[- ]la|range[- ]le|range[- ]la|d[ée]place[- ]le|d[ée]place[- ]la)\s+/i, '')
  const r = simple(t)
  if (/^(?:annule[rz]?|supprime[rz]?|efface[rz]?|laisse tomber|oublie|retire[rz]?|enl[eè]ve[rz]?|vire[rz]?)(?:[- ](?:le|la|les|[çc]a|tout))?$|^(?:rien|aucune?)$/.test(r)) return { kind: 'cancelLast' }

  if (last.type === 'note') {
    // « non, c'est une tâche » : la note devient une tâche (ou un fil)
    if (/\b(?:tache|fil|rappel)\b/.test(r)) {
      const ev = parseEvery(t)
      const task = buildTask(`${last.title ?? ''} ${ev.text.replace(/\b(?:une |un )?(?:t[âa]che|fil(?: continu)?|rappel)\b/gi, '')}`, ctx, now, /\bfil\b/.test(r))
      if (task?.kind !== 'task') return null
      return { kind: 'batch', commands: [{ kind: 'delete', target: { type: 'note', id: last.id } }, ev.every && task.thread ? { ...task, nudgeEveryDays: daysOf(ev.every) } : task] }
    }
    const pm = t.match(/(?:dans|pour|au|sur|avec) (?:le )?projet\s+(.+)$/i)
    const p = pm ? findProject(pm[1], ctx) : undefined
    if (p) return { kind: 'moveNote', noteId: last.id, projectId: p.id }
    return null
  }

  if (last.type === 'listItem') {
    const lm = t.match(/^(?:dans|aux?|sur|[àa]|en|pour)\s+(?:la liste\s+(?:de |des |du )?)?(.+)$/i)
    const l = lm ? findList(lm[1], ctx) : undefined
    if (l) return { kind: 'moveItem', itemId: last.id, listId: l.id }
    if (/\b(?:tache|fil|rappel)\b/.test(r) && last.title) {
      const task = buildTask(`${last.title} ${t.replace(/\b(?:une |un )?(?:t[âa]che|fil(?: continu)?|rappel)\b/gi, '')}`, ctx, now, /\bfil\b/.test(r))
      return task ? { kind: 'batch', commands: [{ kind: 'delete', target: { type: 'listItem', id: last.id } }, task] } : null
    }
    return null
  }

  // V1.02 : « non, c'est une tâche », « non, un fil tous les 2 jours » : le projet que Jarvis vient de créer change de forme
  if (last.type === 'project') {
    if (!last.created || !last.title || !/\b(?:tache|fil|rappel)\b/.test(r)) return null
    const thread = /\bfil\b/.test(r)
    const ev = thread ? parseEvery(t) : { text: t }
    const task = buildTask(`${last.title} ${ev.text.replace(/\b(?:en |une |un )?(?:t[âa]che(?: simple| normale)?|fil(?: continu)?|(?:avec |sans )?rappel)\b/gi, '')}`, ctx, now, thread)
    if (task?.kind !== 'task') return null
    const nudge = ev.every ? daysOf(ev.every) : undefined
    const word = thread ? keyWord(last.title) : undefined
    return { kind: 'batch', commands: [
      { kind: 'projectEdit', projectId: last.id, remove: true }, { ...task, title: last.title, ...(nudge ? { nudgeEveryDays: nudge } : {}) },
      ...(word ? [{ kind: 'learn' as const, rule: { word, thread: true, ...(nudge ? { nudgeEveryDays: nudge } : {}), at: now.toISOString() }, label: `« ${word} » = un fil continu` }] : []),
    ] }
  }

  if (last.type !== 'task') return null

  // Devient une note, ou part dans une liste
  if (/^(?:une |en |un )?(?:note|m[ée]mo|id[ée]e)\b/.test(r) || /\b(?:en|une) note$/.test(r)) return { kind: 'toNote', taskId: last.id }
  const lm = t.match(/(?:^|\s)(?:dans|aux|au|sur|[àa])\s+(?:la liste\s+(?:de |des |du )?|ma liste\s+(?:de |des |du )?|les |le )?([^,]+)$/i)
  const list = lm && !/projet/i.test(lm[1]) ? findList(lm[1], ctx) : undefined
  if (list && !findDate(lm![1], now)) return { kind: 'toList', taskId: last.id, listId: list.id }

  const patch: TaskPatch = {}
  // Fil continu ou tâche
  if (/\bfil\b|\bsujet\b|\bchantier\b|\bthread\b/.test(r)) { patch.thread = true; t = t.replace(/\b(?:en |un |une )?(?:fil(?: continu| rouge)?|sujet(?: de fond)?|chantier)\b/gi, ' ') }
  else if (/\b(?:une |en )?tache\b/.test(r)) { patch.thread = false; t = t.replace(/\b(?:en |une )?t[âa]che(?: normale| simple)?\b/gi, ' ') }
  // Fréquence
  const ev = parseEvery(t)
  t = ev.text
  if (ev.every) {
    const asThread = patch.thread ?? (ctx.tasks.find((x) => x.id === last.id)?.kind === 'thread')
    if (asThread) patch.nudgeEveryDays = daysOf(ev.every)
    else patch.recurrence = { every: ev.every.n, unit: ev.every.unit }
  }
  if (/\b(?:sans (?:rappel|relance|repetition)|pas de (?:rappel|repetition))\b/.test(simple(t))) { patch.recurrence = null; t = t.replace(/sans (?:rappel|relance|r[ée]p[ée]tition)|pas de (?:rappel|r[ée]p[ée]tition)/i, ' ') }
  // Projet
  const pm = t.match(/(?:dans|pour|au|sur|avec) (?:le )?projet\s+(.+)$/i)
  if (pm) { const p = findProject(pm[1], ctx); if (p) { patch.projectId = p.id; t = t.slice(0, pm.index) } }
  else if (/\b(?:sans|hors) projet\b/i.test(t)) { patch.projectId = null; t = t.replace(/\b(?:sans|hors) projet\b/i, ' ') }
  // Titre
  const tm = t.match(/(?:appelle[- ]l[ae]|renomme[- ]l[ae]|intitul[ée]e?|le titre (?:c'est|est)|nomme[- ]l[ae])\s+[«"]?(.+?)[»"]?$/i)
  if (tm) { patch.title = cap(clean(tm[1])); t = t.slice(0, tm.index) }
  // Relance, sonnerie, niveaux, date
  const opts = extractReminderOptions(t); t = opts.text
  if (opts.followUpMin) patch.followUpMin = opts.followUpMin
  if (opts.alarm) patch.alarm = true
  const lv = levels(t); t = lv.text
  if (lv.importance !== undefined) patch.importance = lv.importance
  if (lv.urgency !== undefined) patch.urgency = lv.urgency
  if (/\bsans date\b|\bpas de date\b/i.test(t)) { patch.dueAt = null; t = t.replace(/\bsans date\b|\bpas de date\b/i, ' ') }
  const d = patch.thread ? null : findDate(t, now)
  if (d) { patch.dueAt = d.date.toISOString(); t = d.rest }
  // Rien reconnu : « non, je voulais dire Appeler la plombière » = le bon titre
  const leftover = clean(t.replace(/^(?:avec|et|mais|pour|en|un|une|de|d')\s+/i, ''))
  if (!Object.keys(patch).length) {
    if (strong && leftover && last.created && !VERB_START.test(leftover)) patch.title = cap(leftover)
    else return null
  }
  // Une correction en fil continu sur une tâche créée par Jarvis : on retient la règle pour la suite
  if (patch.thread && last.created) {
    const w = keyWord(last.title ?? ctx.tasks.find((x) => x.id === last.id)?.title ?? '')
    if (w) patch.learn = { word: w, thread: true, ...(patch.nudgeEveryDays ? { nudgeEveryDays: patch.nudgeEveryDays } : {}), at: now.toISOString() }
  }
  return { kind: 'edit', taskId: last.id, patch }
}

/** « Retiens que quand je dis courses, c'est la liste Courses » ; « …apprendre, c'est un fil tous les 2 jours ». */
function parseLearn(text: string, ctx: Ctx): Command | null {
  const m = text.match(/^(?:retiens|souviens[- ]toi|rappelle[- ]toi|apprends|m[ée]morise|note bien|n'oublie pas)\s+(?:bien\s+)?(?:que\s+|qu')?(?:quand|si|lorsque|chaque fois que)\s+je\s+(?:dis|parle de|te dis)\s+[«"]?(.+?)[»"]?\s*,?\s*(?:c'est|ça veut dire|ca veut dire|ça signifie|cela veut dire|je parle de|il s'agit de|tu fais|tu mets|tu cr[ée]es|=|alors)\s+(.+)$/i)
  if (!m) return null
  const word = simple(clean(m[1].replace(ARTICLE, ''))).replace(/[^a-z0-9' ]+/g, ' ').trim()
  if (!word) return null
  const right = m[2]
  const rs = simple(right)
  const at = new Date().toISOString()
  const noRules = { ...ctx, rules: [] }
  if (/\bfil\b|\bsujet\b/.test(rs)) {
    const ev = parseEvery(right)
    const nudge = ev.every ? daysOf(ev.every) : undefined
    return { kind: 'learn', rule: { word, thread: true, ...(nudge ? { nudgeEveryDays: nudge } : {}), at }, label: `« ${word} » = un fil continu${nudge ? `, relance tous les ${nudge} jours` : ''}` }
  }
  let x: RegExpMatchArray | null
  if ((x = right.match(/(?:le |du |au )?projet\s+(.+)$/i))) {
    const p = findProject(x[1], noRules)
    return p ? { kind: 'learn', rule: { word, projectId: p.id, at }, label: `« ${word} » = le projet ${p.name}` } : null
  }
  if ((x = right.match(/(?:le |au |du )?suivi\s+(.+)$/i))) {
    const r = findResolution(x[1], noRules)
    return r ? { kind: 'learn', rule: { word, resolutionId: r.id, at }, label: `« ${word} » = le suivi ${r.name}` } : null
  }
  const l = findList(right.replace(/^(?:la |ma |dans la |dans )?(?:liste\s+(?:de |des |du )?)?/i, ''), noRules)
  if (l) return { kind: 'learn', rule: { word, listId: l.id, at }, label: `« ${word} » = la liste ${l.name}` }
  return null
}

const FORMAT_VERB = /\b(?:(?:re)?met(?:s|tre|z)? (?:en forme|en page|au propre|en ordre)|(?:re)?formate[rz]?|structure[rz]?|(?:fais|fait|faire) la mise en (?:forme|page)|mise en (?:forme|page)|embelli[rst]?|rends?\b.*\blisibles?)\b/
const FORMAT_WORD = /\b(?:forme|format(?:ting|age)?|formate|titres?|gras|structur\w*|lisibles?|mise en page|markdown|headings?)\b/

/** « Mets en forme / structure / mets à jour (avec titres et gras) » + une ou des notes. */
export function parseFormatNotes(text: string, ctx: Ctx): Command | null {
  const s = simple(text)
  if (!/\bnotes?\b/.test(s)) return null
  // « note : structure du mémoire » est une note à créer, pas une demande de mise en forme
  if (/^(?:nouvelle note|note|noter|prends? note|memo|idee)\s*:/.test(s)) return null
  if (!FORMAT_VERB.test(s) && !(/\b(?:mets?|met|mettre|remets?) a jour\b|\bameliore[rz]?\b|\barrange[rz]?\b/.test(s) && FORMAT_WORD.test(s))) return null
  // projet : « les notes du projet Pérou », « mes notes Pérou »
  const pm = text.match(/notes?\s+(?:du|de|dans le|pour le)\s+projet\s+(.+?)(?:\s+(?:pour|avec|en|afin)\b.*)?$/i)
  if (pm) { const p = findProject(pm[1], ctx); if (p) return { kind: 'formatNotes', projectId: p.id } }
  // toutes : « toutes les notes », « mes notes », « les notes » sans autre précision
  if (/\btoutes?\b.*\bnotes\b|\b(?:mes|les|nos) notes\b(?!\s+(?:sur|de la|du|de|qui))/.test(s)) {
    const after = text.replace(/^.*?\bnotes\b/i, '').replace(/^\s*(?:pour|avec|en|afin)\b.*$/i, '').trim()
    const p = after ? findProject(after.replace(/^(?:de |du |sur )/i, ''), ctx, 0.6) : undefined
    return p ? { kind: 'formatNotes', projectId: p.id } : { kind: 'formatNotes', all: true }
  }
  // une note : « la note Japon », « cette note », « ma note sur le pass JR »
  const nm = text.match(/\bnote\s+(.+?)(?:\s+(?:pour|avec|en|afin)\s+(?:qu|que|de|d'|y|la|le|les|mettre|avoir|faire|des|du)\b.*)?$/i)
  const q = nm?.[1]?.replace(/^(?:sur |à propos de |a propos de |de |du |« )/i, '').replace(/[»"]/g, '').trim()
  const q2 = q?.replace(/\s+(?:(?:plus )?lisibles?|au propre|en forme|en page|en ordre)\s*$/i, '').trim()
  if (q2 && !/^(?:pour|avec|en)\b/i.test(q2)) {
    // « Japon » suffit pour « Japon : infos pratiques » : tous les mots demandés sont dans le titre
    const qt = tokenize(q2)
    const n = findNote(q2, ctx, 0.5) ?? (qt.length ? (ctx.notes ?? []).filter((x) => { const nt = new Set(tokenize(x.title)); return qt.every((w) => nt.has(w)) }).sort((a, b) => a.title.length - b.title.length)[0] : undefined)
    if (n) return { kind: 'formatNotes', noteIds: [n.id] }
  }
  if (ctx.last?.type === 'note') return { kind: 'formatNotes', noteIds: [ctx.last.id] }
  return null
}

function findNote(q: string, ctx: Ctx, min = 0.6) {
  return bestMatch(q.replace(ARTICLE, '').replace(/^(?:sur |à propos de |a propos de )/i, ''), ctx.notes ?? [], (n) => [n.title], min)
}

type Target = { type: 'task' | 'note' | 'listItem'; id: string; listId?: string }
/** Ce que désigne un bout de phrase : tâche, note ou élément de liste. */
function findTarget(raw: string, ctx: Ctx): Target | undefined {
  let q = clean(raw)
  if (/^(?:la |les )?notes?\s+/i.test(q)) { const n = findNote(q.replace(/^(?:la |les )?notes?\s+/i, ''), ctx, 0.5); return n ? { type: 'note', id: n.id } : undefined }
  q = q.replace(/^(?:la |les )?(?:t[âa]ches?|fils?(?: continus?)?|rappels?|[ée]l[ée]ments?)\s+/i, '')
  let listId: string | undefined
  const lm = q.match(/\s+(?:de|des|du|dans|sur) (?:la liste |les |le |la |ma liste )?([^\s]+(?: [^\s]+)?)$/i)
  if (lm) { const l = findList(lm[1], ctx); if (l) { listId = l.id; q = q.slice(0, lm.index) } }
  if (!listId) { const t = findTaskByWords(q, ctx); if (t) return { type: 'task', id: t.id } }
  const it = bestMatch(q.replace(ARTICLE, ''), ctx.listItems.filter((i) => !listId || i.listId === listId), (i) => [i.text], 0.6)
  if (it) return { type: 'listItem', id: it.id, listId: it.listId }
  const n = findNote(q, ctx)
  return n ? { type: 'note', id: n.id } : undefined
}

/** Supprimer, transformer, déplacer, en langage libre. */
function parseReorganize(text: string, ctx: Ctx, now: Date): Command | null {
  let m: RegExpMatchArray | null
  // Transformer : « transforme trier les photos en fil continu tous les 3 jours », « passe X en note »
  if ((m = text.match(/^(?:transforme[rz]?|change[rz]?|convertis|passe[rz]?|fais|mets?)\s+(?:la t[âa]che\s+|le fil\s+)?(.+?)\s+en\s+(?:un |une )?(fil(?: continu)?|sujet|t[âa]che(?: normale| simple)?|note)\b(.*)$/i))) {
    const t = findTaskByWords(m[1], ctx)
    if (t) {
      const what = simple(m[2])
      if (what === 'note') return { kind: 'toNote', taskId: t.id }
      const ev = parseEvery(m[3] ?? '')
      const thread = !what.startsWith('tache')
      const patch: TaskPatch = { thread }
      if (ev.every) { if (thread) patch.nudgeEveryDays = daysOf(ev.every); else patch.recurrence = { every: ev.every.n, unit: ev.every.unit } }
      return { kind: 'edit', taskId: t.id, patch }
    }
  }
  // Fréquence d'un fil : « relance trier les photos tous les 3 jours »
  if ((m = text.match(/^(?:relance[- ]moi (?:pour |sur )?|rappelle[- ]moi )(.+?)\s+((?:tous les|toutes les|chaque|une fois par).+)$/i))) {
    const t = findTaskByWords(m[1], ctx, 'thread')
    const ev = parseEvery(m[2])
    if (t && ev.every && !ev.text) return { kind: 'edit', taskId: t.id, patch: { nudgeEveryDays: daysOf(ev.every) } }
  }
  // Déplacer dans un projet : « mets / range / déplace X dans le projet Pérou »
  if ((m = text.match(/^(?:d[ée]place[rz]?|range[rz]?|bouge[rz]?|classe[rz]?|transf[eè]re[rz]?|mets|met|ajoute[rz]?|rattache[rz]?|associe[rz]?|relie[rz]?)\s+(.+?)\s+(?:dans|au|à|a|vers|sous|avec|sur)\s+(?:le )?(?:projet|dossier)\s+(.+)$/i))) {
    const p = findProject(m[2], ctx)
    const target = p ? findTarget(m[1], ctx) : undefined
    if (p && target?.type === 'task') return { kind: 'edit', taskId: target.id, patch: { projectId: p.id } }
    if (p && target?.type === 'note') return { kind: 'moveNote', noteId: target.id, projectId: p.id }
  }
  // Sortir d'un projet
  if ((m = text.match(/^(?:sors|retire[rz]?|enl[eè]ve[rz]?)\s+(.+?)\s+(?:du|de son) projet(?:\s+.+)?$/i))) {
    const target = findTarget(m[1], ctx)
    if (target?.type === 'task') return { kind: 'edit', taskId: target.id, patch: { projectId: null } }
    if (target?.type === 'note') return { kind: 'moveNote', noteId: target.id, projectId: null }
  }
  // Déplacer vers une liste : « déplace le lait dans idées cadeaux », « range appeler maman dans les courses »
  if ((m = text.match(/^(?:d[ée]place[rz]?|range[rz]?|bouge[rz]?|transf[eè]re[rz]?|classe[rz]?)\s+(.+?)\s+(?:dans|vers|sur|aux|au)\s+(?:la liste\s+(?:de |des |du )?|ma liste\s+(?:de |des |du )?|les |le )?(.+)$/i))) {
    const l = findList(m[2], ctx)
    if (l) {
      const target = findTarget(m[1], ctx)
      if (target?.type === 'listItem') return { kind: 'moveItem', itemId: target.id, listId: l.id }
      if (target?.type === 'task') return { kind: 'toList', taskId: target.id, listId: l.id }
    }
  }
  // Supprimer : « supprime la tâche plombier », « efface le lait et le pain des courses », « vire la note sur l'hôtel »
  if ((m = text.match(/^(?:supprime[rz]?|efface[rz]?|vire[rz]?|d[ée]gage[rz]?|enl[eè]ve[rz]?|retire[rz]?|jette[rz]?|oublie[rz]?|laisse tomber|[ée]limine[rz]?)\s+(.+)$/i))) {
    let body = m[1]
    let suffix = ''
    const lm = body.match(/\s+(?:de|des|du|dans) (?:la liste |les |le |la |ma liste )?([^\s,]+(?: [^\s,]+)?)$/i)
    if (lm && findList(lm[1], ctx)) { suffix = ` de ${lm[1]}`; body = body.slice(0, lm.index) }
    const split = body.split(/\s*,\s*|\s+et\s+/i).filter(Boolean)
    const each = split.length > 1 ? split.map((x) => findTarget(x + suffix, ctx)) : []
    const targets = each.length && each.every(Boolean) && new Set(each.map((x) => x!.id)).size === each.length ? each : [findTarget(body + suffix, ctx)]
    if (targets.length && targets.every(Boolean)) {
      const cmds: Command[] = targets.map((x) => ({ kind: 'delete', target: { type: x!.type, id: x!.id } }))
      return cmds.length === 1 ? cmds[0] : { kind: 'batch', commands: cmds }
    }
  }
  void now
  return null
}


// ─── V0.9 : mode focus ───────────────────────────────────────────────────────

/** « 30 min », « 1h30 », « une heure », « une demi-heure », « trois quarts d'heure » → minutes. */
export function durationIn(text: string): { minutes?: number; rest: string } {
  const t = simple(text)
  const pats: Array<[RegExp, (m: RegExpMatchArray) => number]> = [
    [/\b(\d{1,2})\s*h(?:eures?)?\s*(\d{1,2})(?:\s*(?:min\w*|mn))?\b/, (m) => +m[1] * 60 + +m[2]],
    [/\b(\d{1,2}(?:[.,]5)?)\s*h(?:eures?)?\b/, (m) => Math.round(parseFloat(m[1].replace(',', '.')) * 60)],
    [/\b(\d{1,3})\s*(?:min\w*|mn)\b/, (m) => +m[1]],
    [/\b(?:une |1 )?demi[- ]heure\b/, () => 30],
    [/\btrois quarts? d'heure\b/, () => 45],
    [/\bun quart d'heure\b/, () => 15],
    [/\b(?:une|1) heure et demie\b/, () => 90],
    [/\b(une|deux|trois|quatre) heures?\b/, (m) => 60 * ({ une: 1, deux: 2, trois: 3, quatre: 4 } as Record<string, number>)[m[1]]],
    [/\b(cinq|dix|quinze|vingt|vingt-cinq|trente|quarante|quarante-cinq|cinquante) minutes?\b/, (m) => ({ cinq: 5, dix: 10, quinze: 15, vingt: 20, 'vingt-cinq': 25, trente: 30, quarante: 40, 'quarante-cinq': 45, cinquante: 50 } as Record<string, number>)[m[1]]],
  ]
  for (const [re, f] of pats) {
    const m = t.match(re)
    if (m) return { minutes: f(m), rest: clean(text.slice(0, m.index) + ' ' + text.slice((m.index ?? 0) + m[0].length)) }
  }
  return { rest: text }
}

function parseFocus(text: string, ctx: Ctx): Command | null {
  const s = simple(text)
  // Arrêter
  if (/^(?:arr[eê]te[rz]?|stop(?:pe)?|termine[rz]?|fini[rs]?|coupe[rz]?|fin d[eu]|j'ai fini)\s+(?:le |la |mon |ma |du |de la )?(?:focus|session|concentration|pomodoro|deep work)(?: de travail)?$/.test(s)
    || /^(?:focus|session|pomodoro) (?:termine|fini)e?$/.test(s)) return { kind: 'focusStop' }
  // Prolonger : « +10 min », « encore 5 minutes », « prolonge le focus de 10 min », « rajoute 5 min au focus »
  let em: RegExpMatchArray | null
  if ((em = s.match(/^(?:\+\s*(\d{1,3})\s*(?:min\w*|mn)?|encore (\d{1,3}) ?(?:min\w*|mn)(?: de focus)?|(?:prolonge[rz]?|rallonge[rz]?) (?:le |la |mon |ma )?(?:focus|session|pomodoro)(?: de)? (\d{1,3}) ?(?:min\w*|mn)?|(?:rajoute[rz]?|ajoute[rz]?) (\d{1,3}) ?(?:min\w*|mn) (?:au|a la|de) (?:focus|session|pomodoro))$/))) {
    const n = +(em[1] ?? em[2] ?? em[3] ?? em[4])
    if (n >= 1 && n <= 120) return { kind: 'focusExtend', minutes: n }
  }

  // Profils : « crée un profil focus Sport de 45 min avec Musique et Strava », « enregistre ce focus comme profil Écriture »
  let pm: RegExpMatchArray | null
  if ((pm = text.match(/^(?:enregistre[rz]?|sauve(?:garde)?[rz]?|garde[rz]?)\s+(?:ce |le )?(?:focus|r[ée]glage)(?: actuel)?\s+(?:comme|en|sous le nom(?: de)?)\s+(?:profil\s+)?(.+)$/i))) {
    return { kind: 'focusProfile', name: cap(clean(pm[1].replace(/^profil\s+/i, ''))), fromCurrent: true }
  }
  if ((pm = text.match(/^(?:supprime[rz]?|efface[rz]?|retire[rz]?)\s+(?:le )?profil(?: (?:de )?focus)?\s+(.+)$/i))) {
    const p = findFocusProfile(pm[1], ctx)
    return p ? { kind: 'focusProfile', name: p.name, remove: true } : null
  }
  if ((pm = text.match(/^(?:cr[ée]e[rz]?|ajoute[rz]?|nouveau|fais(?:-moi)?)\s+(?:un |le )?(?:nouveau )?profil(?: (?:de )?focus)?\s*:?\s+(.+)$/i))) {
    let rest = pm[1]
    let allow: string[] | undefined
    const w = rest.match(/\s+(?:avec|autoris(?:ant|e[rz]?)|apps?\s*:)\s+(.+)$/i)
    if (w) { allow = /^(?:rien|aucune(?: app)?)$/i.test(w[1].trim()) ? [] : splitApps(w[1]); rest = rest.slice(0, w.index) }
    const d = durationIn(rest)
    const name = cap(clean(d.rest.replace(/\s+(?:de|d'|pour|pendant)\s*$/i, '')))
    return name ? { kind: 'focusProfile', name, ...(d.minutes ? { minutes: d.minutes } : {}), ...(allow ? { allow } : {}) } : null
  }
  // « focus lecture », « mode admin », « lance le profil travail profond 40 min »
  if ((pm = text.match(/^(?:(?:lance[rz]?|d[ée]marre[rz]?|active[rz]?|passe[rz]? en|mets?(?:-moi)? en)\s+)?(?:le |mon |un )?(?:focus|profil|mode|session)\s+(.+)$/i))) {
    const d = durationIn(pm[1])
    const p = findFocusProfile(clean(d.rest.replace(/^(?:de |d')/i, '')), ctx)
    if (p) return { kind: 'focusStart', profile: p.name, ...(d.minutes ? { minutes: d.minutes } : {}) }
  }

  // Liste blanche : « pendant le focus, autorise WhatsApp et Spotify », « interdis YouTube », « n'autorise que Messages »
  const ctxRe = /\s*(?:,\s*)?(?:pendant (?:le |la |les |mes )?(?:focus|sessions?(?: de travail)?|concentration)|en focus)\s*(?:,\s*)?/i
  const inFocus = ctxRe.test(text)
  const body = text.replace(ctxRe, ' ').trim()
  let m: RegExpMatchArray | null
  if ((m = body.match(/^(?:n'autorise(?:r)? que|autorise[rz]? seulement|autorise[rz]? uniquement|seules? (?:les apps? )?autoris[ée]es? ?:?)\s+(.+)$/i))) return { kind: 'focusAllow', add: splitApps(m[1]), remove: [], only: true }
  if ((m = body.match(/^(?:autorise[rz]?|ajoute[rz]? (?:aux? )?apps? autoris[ée]es|laisse(?:-moi)? (?:passer |utiliser |ouvrir )?)\s+(?:l'app(?:li(?:cation)?)?\s+|les apps?\s+)?(.+)$/i)) && (inFocus || /^autorise/i.test(body))) {
    // « autorise Instagram 2 min » : une exception courte, la liste ne change pas
    const d = durationIn(m[1])
    if (d.minutes && d.minutes <= 60) {
      const apps = splitApps(clean(d.rest.replace(/\s+(?:pendant|pour)\s*$/i, '')))
      if (apps.length) return { kind: 'focusAllow', add: apps, remove: [], forMin: d.minutes }
    }
    return { kind: 'focusAllow', add: splitApps(m[1]), remove: [] }
  }
  if ((m = body.match(/^(?:interdis|n'autorise plus|retire[rz]? des apps autoris[ée]es|enl[eè]ve[rz]? des apps autoris[ée]es|bloque[rz]?)\s+(?:l'app(?:li(?:cation)?)?\s+|les apps?\s+)?(.+)$/i)) && (inFocus || !/^bloque/i.test(body) || /^bloque[rz]? l'app/i.test(body))) {
    if (/^bloque/i.test(body) && /\b(?:demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|cr[ée]neau|\d{1,2}h)\b/i.test(m[1])) return null
    return { kind: 'focusAllow', add: [], remove: splitApps(m[1]) }
  }

  // Démarrer
  m = text.match(/^(?:(?:lance[rz]?|d[ée]marre[rz]?|commence[rz]?|active[rz]?|go|on fait|je fais|je me mets en|mets[- ]moi en)\s+)?(?:un |une |le |la |mon |ma |mode |(?:\d|deux|trois|quatre|cinq|six) )?(?:focus|session(?: de travail| de focus| de concentration)?|concentration|pomodoros?|deep work|mode concentration)\b(.*)$/i)
    ?? text.match(/^(?:concentre[- ]moi|je me concentre)\b(.*)$/i)
  if (!m) return null
  // « pomodoro », « 3 pomodoros sur le rapport » : le profil Pomodoro (séances enchaînées avec pauses)
  const pomo = /pomodoros?/i.test(text) ? ctx.focusProfiles?.find((p) => simple(p.name) === 'pomodoro') : undefined
  const roundsM = text.match(/\b(\d|deux|trois|quatre|cinq|six)\s+pomodoros\b/i)
  const rounds = roundsM ? (({ deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6 } as Record<string, number>)[roundsM[1].toLowerCase()] ?? +roundsM[1]) : undefined
  let rest = m[1].replace(/^\s*(?:de |d')?/i, ' ')
  const d = durationIn(rest)
  rest = d.rest
  // Sans durée : le dernier réglage (ou le profil)
  // « pomodoro » sans profil Pomodoro : 25 min, la durée classique
  const minutes = d.minutes ?? (/pomodoros?/i.test(text) && !pomo ? 25 : undefined)
  if (minutes !== undefined && (minutes < 1 || minutes > 240)) return null
  rest = clean(rest.replace(/^(?:de |d'|pendant |sur |pour |avec )?/i, '').replace(/^(?:la t[âa]che |le fil |le projet |mon |ma |mes )/i, ''))
  const base: Extract<Command, { kind: 'focusStart' }> = { kind: 'focusStart', ...(minutes ? { minutes } : {}), ...(pomo ? { profile: pomo.name } : {}), ...(rounds && rounds > 1 ? { rounds } : {}) }
  if (!rest) return base
  const t = findTaskByWords(rest, ctx)
  return t ? { ...base, taskId: t.id } : { ...base, title: cap(rest) }
}

function findFocusProfile(q: string, ctx: Ctx): { name: string; minutes: number } | undefined {
  const k = simple(q.replace(/^(?:le |mon )?profil\s+/i, '')).trim()
  if (!k || !ctx.focusProfiles?.length) return undefined
  return ctx.focusProfiles.find((p) => simple(p.name) === k)
    ?? ctx.focusProfiles.find((p) => simple(p.name).startsWith(k) || (k.length >= 4 && simple(p.name).split(' ').includes(k)))
}

function splitApps(s: string): string[] {
  return s.split(/\s*,\s*|\s+et\s+|\s+ou\s+|\s*\+\s*/i).map((x) => clean(x).replace(/^(?:l'app(?:li(?:cation)?)?\s+|les? |la )/i, '')).filter(Boolean)
}


// ─── V0.13 : événements du Calendrier ───────────────────────────────────────

/** La phrase parle de l'agenda / du calendrier (« ajoute à l'agenda », « mets dans le calendrier partagé »). */
export const CALENDAR_WORDS = /\b(?:agenda|calendrier|calendar)\b/i

/**
 * « Ajoute à l'agenda dîner chez Paul samedi 20h » → un événement.
 * Seulement si la phrase nomme l'agenda ou le calendrier et donne une date : sinon c'est une tâche.
 */
export function parseEvent(text: string, now: Date = new Date()): Command | null {
  if (!CALENDAR_WORDS.test(text)) return null
  // V0.73 : la réponse à « À quelle heure ? » : « … (précision : 14h) »
  text = text.replace(/\s*\(précision : ([^)]*)\)/g, (_m, x: string) => ` ${/^\d{1,2}\s?(?:h|:)/i.test(x.trim()) ? 'à ' : ''}${x.trim()}`)
  const whole = WHOLE_DAY.test(text)
  // Une question (« qu'est-ce que j'ai dans l'agenda ») n'est pas un ajout
  if (/\?\s*$/.test(text) || /^(?:qu'est-ce|quoi|qu'ai|j'ai quoi|montre|affiche|lis|dis-moi)/i.test(text.replace(/[’]/g, "'"))) return null
  let rest = text.replace(/[’]/g, "'").replace(WHOLE_DAY, ' ')
  // « dans l'agenda partagé », « au calendrier Famille », « dans notre agenda » : retiré du titre.
  // Le choix du calendrier se fait sur la phrase entière (noms de calendriers, prénom, « nous »).
  rest = rest.replace(/(?:^|\s)(?:(?:dans|à|a|au|sur|en)\s+)?(?:l'|le |la |mon |ma |notre |nos )?(?:agenda|calendrier|calendar)(?:\s+(?:partag[ée]e?|commun|perso(?:nnel)?|pro(?:fessionnel)?|du travail))?(?=[\s,.:;!]|$)/i, ' ')
  rest = rest.replace(/^\s*(?:ajoute[rz]?|mets?|mettre|note[rz]?|cr[ée]e[rz]?|inscri[st]|bloque[rz]?|pose[rz]?|programme[rz]?)\b\s*/i, '')
  rest = rest.replace(/^\s*(?:un |une )?(?:nouvel? )?(?:[ée]v[ée]nement|rdv|rendez-vous)\s*(?::|pour |de |d')?\s*/i, (m0) => (/rdv|rendez-vous/i.test(m0) ? 'Rendez-vous ' : ''))
  rest = rest.replace(/^\s*:\s*/, '')
  // « de 14h à 16h », « 14h-15h30 » : début et fin
  let endHm: [number, number] | undefined
  rest = rest.replace(/\b(?:de\s+)?(\d{1,2})\s*h\s*(\d{2})?\s*(?:à|a|-|–|jusqu'à)\s*(\d{1,2})\s*h\s*(\d{2})?\b/i, (_m, h1, m1, h2, m2) => { endHm = [+h2, +(m2 ?? 0)]; return `à ${h1}h${m1 ?? ''}` })
  // « pendant 2 h », « durée 1h30 »
  let minutes: number | undefined
  rest = rest.replace(/\s*\b(?:pendant|dur[ée]e(?: de)?)\s+(\d+\s*h(?:eures?)?(?:\s*\d+)?|\d+\s*min\w*|une heure(?: et demie)?|une demi-heure|deux heures|trois heures)/i, (_m, x: string) => { minutes = durationIn(x).minutes; return ' ' })
  const d = findDate(rest, now)
  if (!d) return null
  let title = clean(d.rest.replace(/\s+(?:pour|avec)\s*$/i, ''))
  const where = title.match(/\s+(?:à|au|chez)\s+([A-ZÉ][\p{L}' -]+)$/u)
  const location = where && !/^chez/i.test(where[0].trim()) ? clean(where[1]) : undefined
  if (location) title = clean(title.slice(0, where!.index))
  if (!title) return null
  const start = d.date.toISOString()
  let end: string | undefined
  if (d.hasTime && endHm) { const e = new Date(d.date); e.setHours(endHm[0], endHm[1], 0, 0); if (e > d.date) end = e.toISOString() }
  else if (d.hasTime && minutes) end = new Date(d.date.getTime() + minutes * 60_000).toISOString()
  return {
    kind: 'event', title: cap(title).slice(0, 140), start,
    ...(d.hasTime ? {} : { allDay: true, ...(whole ? {} : { askTime: true }) }),
    ...(end ? { end } : {}),
    ...(location ? { location } : {}),
    calendar: text,
  }
}
