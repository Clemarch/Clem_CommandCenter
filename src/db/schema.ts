import Dexie, { type Table } from 'dexie'
import type {
  AppEvent, Attachment, DocPassage, KeptVec, InboxItem, List, ListItem, Meta, Note, NoteLink, PastEvent,
  Project, Resolution, ResolutionEntry, Task, ThreadSession,
} from './types'
import { migrateTaskV1, migrateNoteV1, OLD_PAST, pastRow } from './migrations'

export class CockpitDB extends Dexie {
  inbox!: Table<InboxItem, string>
  tasks!: Table<Task, string>
  lists!: Table<List, string>
  listItems!: Table<ListItem, string>
  notes!: Table<Note, string>
  noteLinks!: Table<NoteLink, string>
  resolutions!: Table<Resolution, string>
  resolutionEntries!: Table<ResolutionEntry, string>
  attachments!: Table<Attachment, string>
  events!: Table<AppEvent, string>
  meta!: Table<Meta, string>
  projects!: Table<Project, string>
  threadSessions!: Table<ThreadSession, string>
  passages!: Table<DocPassage, string>
  kept!: Table<KeptVec, string>
  past!: Table<PastEvent, string>

  constructor(name = 'cockpit') {
    super(name)
    // Toute évolution du schéma = nouvelle version + migration (jamais modifier la v1).
    this.version(1).stores({
      inbox: 'id, status, createdAt, externalId',
      tasks: 'id, status, dueAt, seriesId, listItemId, updatedAt',
      lists: 'id, &slug, order',
      listItems: 'id, listId, done, order, externalId, promotedTaskId',
      notes: 'id, updatedAt',
      noteLinks: 'id, fromId, toId, [toType+toId]',
      resolutions: 'id, &slug, order',
      resolutionEntries: 'id, resolutionId, at',
      attachments: 'id',
      events: 'id, at, type, entityId',
      meta: 'key',
    })
    // v2 (Cockpit 0.2) : niveaux 0–3, fils continus, projets, tags.
    this.version(2).stores({
      tasks: 'id, status, dueAt, seriesId, listItemId, updatedAt, projectId, kind, *tags',
      notes: 'id, updatedAt, projectId, *tags',
      lists: 'id, &slug, order, projectId',
      projects: 'id, status, order',
      threadSessions: 'id, taskId, at',
    }).upgrade(async (tx) => {
      await tx.table('tasks').toCollection().modify((t: Record<string, unknown>) => { migrateTaskV1(t) })
      await tx.table('notes').toCollection().modify((n: Record<string, unknown>) => { migrateNoteV1(n) })
    })
    // v3 (Cockpit 0.72) : les passages des documents, pour chercher dedans.
    this.version(3).stores({ passages: 'id, docId' })
    // v4 (Cockpit 0.77) : le sens de ce que tu as gardé, pour y relier ce qui arrive.
    this.version(4).stores({ kept: 'id' })
    // v5 (Cockpit 1.04) : les rendez-vous passés ont leur table, sans limite. Ils tenaient dans un réglage réécrit à chaque
    // synchro, 400 jours et 4 000 au plus. L'ancien réglage reste là jusqu'à la première copie qui contient la table.
    this.version(5).stores({ past: 'key, start' }).upgrade(async (tx) => {
      const old = (await tx.table('meta').get(OLD_PAST))?.value
      if (Array.isArray(old)) await tx.table('past').bulkPut(old.map(pastRow))
    })
  }
}

export const db = new CockpitDB()

/** Format des sauvegardes : les passages et le sens de ce que tu as gardé, recalculés, n'y sont pas. */
export const SCHEMA_VERSION = 2
