import Dexie, { type Table } from 'dexie'
import type {
  AppEvent, Attachment, InboxItem, List, ListItem, Meta, Note, NoteLink,
  Resolution, ResolutionEntry, Task,
} from './types'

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
  }
}

export const db = new CockpitDB()

export const SCHEMA_VERSION = 1
