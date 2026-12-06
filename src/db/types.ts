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
}

export type Recurrence =
  | { mode: 'fixed'; every: number; unit: 'day' | 'week' | 'month' }
  | { mode: 'afterCompletion'; every: number; unit: 'day' | 'week' }

export type TaskStatus = 'active' | 'done' | 'drift' | 'ghost'

export interface Task extends Base {
  title: string
  details?: string
  status: TaskStatus
  important: boolean
  importantSource: Source
  urgent: boolean
  urgentSource: Source
  hardDeadline?: ISO
  windowStart?: ISO
  windowEnd?: ISO
  /** Moment où la tâche (ré)apparaît dans le Cockpit. */
  dueAt?: ISO
  /** Date prévue d'origine de l'occurrence (récurrences fixes). */
  scheduledAt?: ISO
  snoozeCount: number
  lastSnoozedAt?: ISO
  recurrence?: Recurrence
  seriesId?: ID
  listItemId?: ID
  resolutionId?: ID
  attachmentIds?: ID[]
  completedAt?: ISO
  remindersHash?: string
}

export interface List extends Base {
  name: string
  slug: string
  order: number
  builtIn: boolean
  mirrorToReminders: boolean
}

export interface ListItem extends Base {
  listId: ID
  text: string
  url?: string
  attachmentId?: ID
  done: boolean
  doneAt?: ISO
  promotedTaskId?: ID
  externalId?: string
  order: number
}

export interface Note extends Base {
  title: string
  body: string
  attachmentIds: ID[]
  keywords: string[]
}

export type LinkTargetType = 'note' | 'task' | 'list' | 'listItem' | 'resolution'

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
}

export interface ResolutionEntry {
  id: ID
  resolutionId: ID
  at: ISO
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
  createdAt: ISO
}

export interface AppEvent {
  id: ID
  at: ISO
  type: string
  entityType: string
  entityId: ID
  payload?: unknown
}

export interface Meta {
  key: string
  value: unknown
}
