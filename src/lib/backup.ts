import { currentDb } from '../domain/actions'
import { nowIso } from './ids'
import { SCHEMA_VERSION } from '../db/schema'
import { migrateNoteV1, migrateTaskV1 } from '../db/migrations'

const TABLES = ['inbox', 'tasks', 'lists', 'listItems', 'notes', 'noteLinks', 'resolutions', 'resolutionEntries', 'events', 'meta', 'projects', 'threadSessions'] as const
type TableName = (typeof TABLES)[number] | 'attachments'

export interface BackupFile {
  format: 'cockpit-backup'
  schema: number
  exportedAt: string
  withAttachments: boolean
  tables: Partial<Record<TableName, unknown[]>>
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(r.error)
    r.readAsDataURL(b)
  })
}

async function dataUrlToBlob(url: string): Promise<Blob> {
  return (await fetch(url)).blob()
}

export async function exportBackup(withAttachments: boolean): Promise<Blob> {
  const db = currentDb()
  const tables: BackupFile['tables'] = {}
  for (const t of TABLES) tables[t] = await db.table(t).toArray()
  if (withAttachments) {
    const atts = await db.attachments.toArray()
    tables.attachments = await Promise.all(atts.map(async (a) => ({ ...a, blob: await blobToDataUrl(a.blob) })))
  }
  const file: BackupFile = { format: 'cockpit-backup', schema: SCHEMA_VERSION, exportedAt: nowIso(), withAttachments, tables }
  return new Blob([JSON.stringify(file)], { type: 'application/json' })
}

/**
 * Une sauvegarde à la main est vraiment partie dans Fichiers (V0.58). La copie automatique et un partage annulé
 * ne comptent plus : ils éteignaient le rappel alors que les photos et les PDF n'étaient copiés nulle part.
 */
export async function markManualBackup(withAttachments: boolean, at = nowIso()): Promise<void> {
  const db = currentDb()
  await db.meta.put({ key: 'lastBackupAt', value: at })
  if (withAttachments || !(await db.attachments.count())) await db.meta.put({ key: 'fullBackupAt', value: at })
}

export function summarizeBackup(file: BackupFile): string {
  const n = (k: TableName) => file.tables[k]?.length ?? 0
  return `${n('projects')} projets · ${n('tasks')} tâches · ${n('listItems')} éléments de liste · ${n('notes')} notes · ${n('resolutionEntries')} suivis · ${n('inbox')} captures${file.withAttachments ? ` · ${n('attachments')} pièces jointes` : ''}`
}

export function parseBackup(text: string): BackupFile {
  const j = JSON.parse(text) as BackupFile
  if (j.format !== 'cockpit-backup') throw new Error("Ce fichier n'est pas une sauvegarde Cockpit.")
  if (j.schema > SCHEMA_VERSION) throw new Error('Sauvegarde créée par une version plus récente : mets l’app à jour.')
  return j
}

/**
 * V0.58 : une app neuve crée d'office Courses, Sport… avec ses propres identifiants. La liste sauvegardée du même nom
 * était alors refusée et toute la restauration s'arrêtait là, avant les notes. Celle de la sauvegarde prend la place,
 * et ce qui a déjà été ajouté dans la neuve la suit.
 */
async function makeRoom(t: TableName, row: Record<string, unknown>): Promise<void> {
  if ((t !== 'lists' && t !== 'resolutions') || typeof row.slug !== 'string') return
  const db = currentDb()
  const id = String(row.id)
  const twin = (await db.table(t).where('slug').equals(row.slug).first()) as { id: string } | undefined
  if (!twin || twin.id === id) return
  if (t === 'lists') await db.listItems.where('listId').equals(twin.id).modify({ listId: id })
  else await db.resolutionEntries.where('resolutionId').equals(twin.id).modify({ resolutionId: id })
  await db.table(t).delete(twin.id)
}

/** Fusion par id : la version la plus récente (updatedAt) gagne. */
export async function importBackup(file: BackupFile): Promise<number> {
  const db = currentDb()
  let written = 0
  for (const t of [...TABLES, 'attachments'] as TableName[]) {
    const rows = file.tables[t] as Array<Record<string, unknown>> | undefined
    if (!rows) continue
    const table = db.table(t)
    for (const raw of rows) {
      // Une sauvegarde d'une version antérieure est migrée à la volée.
      const row = file.schema < 2 && t === 'tasks' ? migrateTaskV1({ ...raw }) : file.schema < 2 && t === 'notes' ? migrateNoteV1({ ...raw }) : raw
      const key = (t === 'meta' ? row.key : row.id) as string
      const existing = (await table.get(key)) as Record<string, unknown> | undefined
      if (existing && t !== 'meta' && String(existing.updatedAt ?? '') >= String(row.updatedAt ?? '')) continue
      if (t === 'meta' && existing) continue
      const value = t === 'attachments' && typeof row.blob === 'string' ? { ...row, blob: await dataUrlToBlob(row.blob) } : row
      await makeRoom(t, row)
      await table.put(value)
      written++
    }
  }
  return written
}
