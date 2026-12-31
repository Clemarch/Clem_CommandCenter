export type ID = string
export type ISO = string

export interface Base {
  id: ID
  createdAt: ISO
  updatedAt: ISO
  deletedAt?: ISO
}

export type Source = 'user' | 'rule'

export type InboxKind = 'text' | 'link' | 'photo' | 'audio'
export type TriageTarget = 'task' | 'list' | 'note' | 'resolution'

export interface Suggestion {
  target: TriageTarget
  refId?: ID
  label: string
  reason: string
}

export interface InboxItem extends Base {
  kind: InboxKind
  text?: string
  url?: string
  attachmentId?: ID
  source: 'app' | 'reminders' | 'clipboard'
  externalId?: string
  status: 'new' | 'triaged' | 'dismissed'
  suggestion?: Suggestion
  triagedTo?: { type: TriageTarget; id: ID }
  /** Déjà passé par le rangement automatique (pour ne pas le refaire après un Annuler). */
  autoTried?: boolean
  /** Mémo vocal transcrit, ou photo lue (V0.26) : lecture déjà tentée. */
  transcribeTried?: boolean
  /** Proposition de Jarvis IA quand elle n'était pas assez sûre pour agir seule (commandes Jarvis). */
  aiPlan?: { commands: unknown[]; summary: string; confidence: number; warning?: string; doubts?: string[]; /** V0.28 : une ligne par action, à cocher. */ lines?: string[]; /** ce que Jarvis en dit (résumé du contenu) */ say?: string; /** V0.63 : chaque action en clair (quoi, sur quoi, avant → après), dans l'ordre de `commands` */ changes?: import('../domain/jarvis/proposal').Change[]; /** V0.76 : ce que Jarvis a compris du contenu, avec l'origine de chaque information. */ fiche?: import('../domain/jarvis/fiche').Fiche; /** V0.76 : plusieurs suites se valent ; `choice` : celle qui est montrée (`commands`). */ choices?: import('../domain/jarvis/fiche').PlanChoice[]; choice?: number; /** V0.77 : le contenu lu, s'il n'est pas dans le texte de l'élément. */ source?: string; /** V0.77 : ce que tu as répondu sur la fiche. */ thread?: Array<{ said: string; answer: string }>; /** V0.77 : là où Jarvis voulait ranger au départ ; vide s'il te laissait le choix. */ first?: string }
}

export type Recurrence =
  | { mode: 'fixed'; every: number; unit: 'day' | 'week' | 'month' }
  | { mode: 'afterCompletion'; every: number; unit: 'day' | 'week' }

export type TaskStatus = 'active' | 'done' | 'drift' | 'ghost'

/** Niveau 0 à 3. Importance : mineure, utile, importante, critique. Urgence : pas pressé, bientôt, urgent, immédiat. */
export type Level = 0 | 1 | 2 | 3

/** task = tâche ponctuelle ou récurrente ; thread = « fil continu » sans fin (trier les photos, avancer un sujet). */
export type TaskKind = 'task' | 'thread'

export interface Task extends Base {
  kind: TaskKind
  title: string
  details?: string
  status: TaskStatus
  importance: Level
  importanceSource: Source
  urgency: Level
  urgencySource: Source
  hardDeadline?: ISO
  windowStart?: ISO
  windowEnd?: ISO
  /** Moment où la tâche (ré)apparaît dans le Cockpit. */
  dueAt?: ISO
  /** Vrai quand l'heure de dueAt a été choisie (calée dans le calendrier), même 9 h pile (V0.18). */
  timed?: boolean
  /** Durée prévue en minutes (V0.19), choisie dans la fiche, au calendrier (étirer le bloc) ou dite à Jarvis. */
  durationMin?: number
  /** Date prévue d'origine de l'occurrence (récurrences fixes). */
  scheduledAt?: ISO
  snoozeCount: number
  lastSnoozedAt?: ISO
  recurrence?: Recurrence
  seriesId?: ID
  listItemId?: ID
  resolutionId?: ID
  projectId?: ID
  /** Étape du projet (facultatif). */
  stageId?: ID
  tags: string[]
  /** Fil continu : relancer doucement après N jours sans séance. */
  nudgeEveryDays?: number
  lastSessionAt?: ISO
  /** Fil continu : numéro du tour en cours (+1 à chaque séance). Chaque tour a son propre rappel dans l'app Rappels. */
  threadRun?: number
  /** V0.97 : combien de fois la tâche faite a été remise à faire. Chaque fois, un nouveau rappel dans l'app Rappels. */
  reopened?: number
  attachmentIds?: ID[]
  completedAt?: ISO
  remindersHash?: string
  /** Tâche créée depuis une action repérée dans une note. */
  sourceNoteId?: ID
  /** Relance : un second rappel N minutes après l'échéance. */
  followUpMin?: number
  /** Sonnerie façon réveil (alarme de l'app Horloge) plutôt qu'une simple notification. */
  alarm?: boolean
  /** Sous-tâche (V0.22) : la tâche découpée dont elle est une étape. */
  parentId?: ID
  /** Ordre de l'étape dans la tâche découpée (V0.22). */
  step?: number
  /** Dépendances (V0.22) : tâches à finir avant celle-ci. */
  blockedBy?: ID[]
  /** V0.49 : en attente de quelqu'un (délégation, réponse promise). La tâche revient à `dueAt` pour relancer. */
  waitingOn?: WaitingOn
}

/** V0.49 : qui doit faire ou répondre, depuis quand, et combien de relances déjà faites. */
export interface WaitingOn {
  who: string
  since: ISO
  /** Délégué (« délègue X à Paul ») ou simple réponse attendue (« j'attends le devis de Paul »). */
  kind: 'delegated' | 'reply'
  nudges?: number
  lastNudgeAt?: ISO
}

/** V1.00 : thème d'une liste, pour la retrouver parmi des centaines (`src/domain/lists/browse.ts`). */
export type ListTheme = 'gifts' | 'shopping' | 'travel' | 'food' | 'culture' | 'home' | 'sport' | 'create' | 'tools' | 'other'

export interface List extends Base {
  projectId?: ID
  name: string
  slug: string
  order: number
  builtIn: boolean
  mirrorToReminders: boolean
  /** V1.00 : thème choisi à la main ; absent, il est déduit. */
  theme?: ListTheme
  /** V0.30 : lien de partage en lecture seule (identifiant chez le Worker) et date de la dernière photo envoyée. */
  shareId?: string
  sharedAt?: ISO
}

/** V0.28 : nature d'un élément de liste thématique (« Recommandations Finlande », « Cadeaux »…). */
export type ListItemKind = 'item' | 'link' | 'place' | 'photo' | 'note' | 'idea' | 'product' | 'video' | 'book' | 'event' | 'recipe' | 'contact' | 'document' | 'voice' | 'music'
export const LIST_ITEM_KINDS: readonly ListItemKind[] = ['item', 'link', 'place', 'photo', 'note', 'idea', 'product', 'video', 'book', 'event', 'recipe', 'contact', 'document', 'voice', 'music']
/** Infos pratiques d'un élément (lieu, prix, horaires…), tirées du contenu par Jarvis. */
export interface ListItemInfo { address?: string; hours?: string; price?: string; author?: string; when?: string; where?: string }

export interface ListItem extends Base {
  listId: ID
  text: string
  url?: string
  attachmentId?: ID
  kind?: ListItemKind
  /** Résumé en 1 à 3 phrases (ce que c'est, pourquoi c'est là). */
  summary?: string
  info?: ListItemInfo
  /** V0.81 : tes détails, ou ce que Jarvis a lu du lien. Jamais dans une liste partagée. */
  notes?: string
  /** Note détaillée liée. */
  noteId?: ID
  done: boolean
  doneAt?: ISO
  promotedTaskId?: ID
  externalId?: string
  /** V1.04 : nombre de fois décoché. Chaque fois prend un nouveau rappel iPhone : l'ancien, coché, reviendrait le cocher. */
  reopened?: number
  order: number
}

export interface Note extends Base {
  projectId?: ID
  tags: string[]
  title: string
  body: string
  attachmentIds: ID[]
  keywords: string[]
  openCount?: number
  lastOpenedAt?: ISO
  /** V0.31 : épinglée en tête de la liste des notes. */
  pinned?: boolean
  /** Actions repérées que tu as écartées (clés normalisées). */
  dismissedActions?: string[]
  /** V0.48 : carnet du projet (une note qui réunit toutes les autres, par rubriques). */
  notebook?: boolean
  /** V0.48 (carnet) : rubriques qui ont reçu des passages depuis la dernière mise au propre. */
  notebookDirty?: string[]
  /** V0.48 : note entrée dans le carnet `inNotebook` (elle part à l'archive, son texte vit dans le carnet). */
  inNotebook?: ID
  /** V0.48 : ressortie du carnet par toi : elle n'y retourne plus d'elle-même. */
  keepOut?: boolean
}

export type LinkTargetType = 'note' | 'task' | 'list' | 'listItem' | 'resolution' | 'project'

export type ProjectStatus = 'idea' | 'active' | 'paused' | 'done'

export interface Project extends Base {
  name: string
  emoji?: string
  status: ProjectStatus
  /** Début du projet (facultatif). */
  startDate?: ISO
  /** Fin / date cible. */
  targetDate?: ISO
  description: string
  order: number
  /** Image de couverture (pièce jointe locale) et sa source web pour l'attribution. */
  coverAttachmentId?: ID
  coverCredit?: { label: string; url: string }
  /** Étapes datées à l'intérieur du projet (ex. les pays d'un roadtrip). */
  stages?: ProjectStage[]
  /** V0.53 : présentation choisie à la main (sinon elle suit le contenu, voir projectPage.ts). */
  look?: ProjectLook
  /** V0.53 : blocs épinglés en haut ou masqués de la page. */
  pinnedBlocks?: ProjectBlock[]
  hiddenBlocks?: ProjectBlock[]
  /** V0.54 : toujours en premier dans l'onglet Projets. */
  pinned?: boolean
  /** V0.54 : autres pays à garder dans ce projet (voir countries.ts). */
  also?: string[]
}

/** V0.53 : ce que montre le haut de la page : la journée, les préparatifs, le chantier, le fil continu ou l'idée. */
export type ProjectLook = 'day' | 'ready' | 'build' | 'thread' | 'idea'
export type ProjectBlock = 'stages' | 'todo' | 'waiting' | 'rhythm' | 'threads' | 'book' | 'lists' | 'docs' | 'notes'

export interface ProjectStage {
  id: ID
  name: string
  start?: ISO
  end?: ISO
}

export interface ThreadSession {
  id: ID
  taskId: ID
  at: ISO
  /** Décalage de l'iPhone à ce moment, en minutes (V1.04) : voir lib/localTime.ts. */
  off?: number
  note?: string
  /** Entrée de suivi créée par cette séance, pour pouvoir la retirer avec. */
  resolutionEntryId?: ID
}

export interface NoteLink {
  id: ID
  fromId: ID
  toType: LinkTargetType
  toId: ID
  score: number
  reason: string
}

export interface Resolution extends Base {
  name: string
  slug: string
  description: string
  order: number
  autoTrack?: 'appUsage'
  /** Série 🔥 : au moins une entrée par période (tous les N jours / N semaines). */
  streak?: StreakRule
  /** Objectif chiffré : N fois par semaine, mois ou année. */
  goal?: { n: number; per: 'week' | 'month' | 'year' }
}

export interface StreakRule {
  every: number
  unit: 'day' | 'week' | 'month' | 'year'
}

export interface ResolutionEntry {
  id: ID
  resolutionId: ID
  at: ISO
  /** Décalage de l'iPhone à ce moment, en minutes (V1.04) : le jour noté reste le même au retour d'un voyage. */
  off?: number
  delta: 1 | -1
  comment?: string
}

export interface Attachment {
  id: ID
  blob: Blob
  mime: string
  bytes: number
  width?: number
  height?: number
  durationMs?: number
  /** Nom du fichier (PDF joint à une note, V0.23). */
  name?: string
  /** Texte d'un PDF, extrait une fois sur l'iPhone (V0.25) : Jarvis lit le PDF sans le rouvrir. */
  text?: string
  createdAt: ISO
}

/** V0.72 : un morceau de document, avec sa page. Refait depuis le fichier : absent des sauvegardes. */
export interface DocPassage {
  id: ID
  docId: ID
  n: number
  page?: number
  text: string
  /** Son sens, un octet par dimension (voir worker/embed.js). */
  vec?: Uint8Array
}

/** V0.77 : le sens de ce que tu as gardé (élément de liste, note, tâche), recalculé quand il change. Absent des sauvegardes. */
export interface KeptVec { id: ID; stamp: string; vec?: Uint8Array }

export interface AppEvent {
  id: ID
  at: ISO
  /** Décalage de l'iPhone à ce moment, en minutes (V1.04). */
  off?: number
  type: string
  entityType: string
  entityId: ID
  payload?: unknown
}

/** V1.04 : un rendez-vous fini, gardé sans limite de durée ni de nombre. */
export interface PastEvent {
  /** Son identifiant du Calendrier et son début : un rendez-vous qui se répète a une ligne par fois. */
  key: string
  id: ID
  title: string
  start: ISO
  end: ISO
  /** Décalage de l'iPhone le jour même, en minutes. */
  off?: number
  allDay?: boolean
  location?: string
  calendar?: string
}

export interface Meta {
  key: string
  value: unknown
}
