import { currentDb } from '../domain/actions'
import { nowIso } from './ids'
import { SCHEMA_VERSION } from '../db/schema'
import { migrateNoteV1, migrateTaskV1, OLD_PAST, pastRow } from '../db/migrations'
import type { PastEvent } from '../db/types'

const TABLES = ['inbox', 'tasks', 'lists', 'listItems', 'notes', 'noteLinks', 'resolutions', 'resolutionEntries', 'events', 'meta', 'projects', 'threadSessions', 'past'] as const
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

/** Lignes lues à la fois : une année de journal ne fige pas l'écran, la copie part maintenant chaque jour (V1.04). */
const PAGE = 1000

export async function exportBackup(withAttachments: boolean): Promise<Blob> {
  const db = currentDb()
  const head: Omit<BackupFile, 'tables'> = { format: 'cockpit-backup', schema: SCHEMA_VERSION, exportedAt: nowIso(), withAttachments }
  const out: BlobPart[] = [JSON.stringify(head).slice(0, -1), ',"tables":{']
  for (const [i, t] of TABLES.entries()) {
    const table = db.table(t)
    const key = table.schema.primKey.keyPath as string
    out.push(`${i ? ',' : ''}"${t}":[`)
    for (let last: string | undefined, more = true; more;) {
      const rows = await (last === undefined ? table.orderBy(':id') : table.where(':id').above(last)).limit(PAGE).toArray() as Record<string, string>[]
      if (rows.length) out.push(last === undefined ? '' : ',', JSON.stringify(rows).slice(1, -1))
      more = rows.length === PAGE
      last = rows.at(-1)?.[key]
    }
    out.push(']')
  }
  if (withAttachments) {
    out.push(',"attachments":[')
    // Une pièce jointe à la fois : les photos n'ont pas à tenir toutes ensemble en mémoire
    let n = 0
    for (const id of await db.attachments.toCollection().primaryKeys()) {
      const a = await db.attachments.get(id)
      if (a) out.push(new Blob([n++ ? ',' : '', JSON.stringify({ ...a, blob: await blobToDataUrl(a.blob) })]))
    }
    out.push(']')
  }
  out.push('}}')
  return new Blob(out, { type: 'application/json' })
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

/** Les tables d'une sauvegarde, telles que cette version les attend : une copie d'avant est mise à jour à la volée. */
function rowsOf(file: BackupFile, t: TableName): Record<string, unknown>[] {
  const rows = (file.tables[t] ?? []) as Record<string, unknown>[]
  if (file.schema < 2 && t === 'tasks') return rows.map((r) => migrateTaskV1({ ...r }))
  if (file.schema < 2 && t === 'notes') return rows.map((r) => migrateNoteV1({ ...r }))
  // Jusqu'à la V1.03, les rendez-vous passés étaient un réglage : ils rejoignent leur table
  const meta = (file.tables.meta ?? []) as Array<{ key: string; value: unknown }>
  // Un envoi raté par l'ancien iPhone ne concerne pas celui-ci
  if (t === 'meta') return rows.filter((r) => r.key !== OLD_PAST && r.key !== 'cloudBackupError')
  if (t === 'past') return [...((meta.find((m) => m.key === OLD_PAST)?.value ?? []) as PastEvent[]).map(pastRow), ...rows as unknown as PastEvent[]] as unknown as Record<string, unknown>[]
  return rows
}

/** Fusion par id : la version la plus récente (updatedAt) gagne. Par paquets : une année de journal se restaure en secondes. */
export async function importBackup(file: BackupFile): Promise<number> {
  const db = currentDb()
  let written = 0
  for (const t of [...TABLES, 'attachments'] as TableName[]) {
    const table = db.table(t)
    const keyOf = (r: Record<string, unknown>) => r[table.schema.primKey.keyPath as string] as string
    // La même ligne deux fois : la dernière gagne, comme avant
    const rows = [...new Map(rowsOf(file, t).map((r) => [keyOf(r), r])).values()]
    // Une à une quand une ligne peut en déloger une autre (makeRoom), et pour les photos, lourdes
    const size = ['lists', 'resolutions', 'attachments'].includes(t) ? 1 : 500
    for (let i = 0; i < rows.length; i += size) {
      const page = rows.slice(i, i + size)
      const known = (await table.bulkGet(page.map(keyOf))) as Array<Record<string, unknown> | undefined>
      const fresh: Record<string, unknown>[] = []
      for (const [j, row] of page.entries()) {
        const existing = known[j]
        if (existing && (t === 'meta' || String(existing.updatedAt ?? '') >= String(row.updatedAt ?? ''))) continue
        await makeRoom(t, row)
        fresh.push(t === 'attachments' && typeof row.blob === 'string' ? { ...row, blob: await dataUrlToBlob(row.blob) } : row)
      }
      await table.bulkPut(fresh)
      written += fresh.length
    }
  }
  return written
}
