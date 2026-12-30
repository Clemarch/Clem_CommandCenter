/**
 * Le dossier « Cockpit » de l'app Fichiers (V0.74) : tes documents, rangés par genre dans iCloud Drive, lisibles sans
 * réseau et sans alourdir l'app. Une app web n'a pas accès à Fichiers : c'est le script « Cockpit Sync » qui le tient, à
 * partir de la copie automatique (mediaBackup.ts). L'app dit seulement ce qui va où. Voir worker/folder.js.
 */
import { getMeta, setMeta } from '../domain/actions'
import { scriptVersion } from '../domain/calendar'
import { docType } from '../domain/docRead'
import { listDocs, type DocEntry } from '../domain/docs'
import { mimeOf } from '../lib/fileText'
import { currentDb } from '../domain/actions'
import { getSyncConfig } from './mailbox'

/** Le script qui sait tenir le dossier. */
export const FOLDER_SCRIPT = 25
const WEEK = 7 * 864e5
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' }
export interface FolderFile { id: string; path: string }

const safe = (s: string) => s.replace(/→/g, '-').replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 90).trim() || 'Document'

/** « Billets/2026-12-27 Bus Vanha Porvoo.pdf ». La date d'un billet passe devant : le dossier se lit dans l'ordre. */
function pathOf(d: DocEntry, mime: string, name = ''): string {
  const ext = /\.([a-z][a-z0-9]{1,7})$/i.exec(name)?.[1]?.toLowerCase()
  const real = EXT[mime] ?? ext ?? 'pdf'
  const day = d.type === 'ticket' || d.type === 'booking' ? d.dates[0]?.day : undefined
  return `${safe(docType(d.type).many)}/${day ? `${day} ` : ''}${safe(d.title)}.${real}`
}

/** Ce que le dossier doit contenir. Le plus ancien garde son nom : un nouveau document homonyme devient « (2) ». */
export async function folderFiles(): Promise<FolderFile[]> {
  const docs = (await listDocs()).sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id))
  const taken = new Set<string>()
  const out: FolderFile[] = []
  for (const d of docs) {
    const a = await currentDb().attachments.get(d.id)
    if (!a) continue
    const path = pathOf(d, mimeOf(a.mime, a.name ?? ''), a.name)
    let free = path
    for (let i = 2; taken.has(free.toLowerCase()); i++) free = path.replace(/(\.[a-z0-9]+)$/i, ` (${i})$1`)
    taken.add(free.toLowerCase())
    out.push({ id: d.id, path: free })
  }
  return out
}

/** Dit au script ce qui va où, seulement quand ça change (et une fois par semaine, au cas où). */
export async function sendFolder(now: Date = new Date()): Promise<boolean> {
  const cfg = await getSyncConfig()
  if (!cfg) return false
  const files = await folderFiles()
  const list = JSON.stringify(files)
  const prev = await getMeta<{ list: string; at: string }>('folderSent')
  if (prev?.list === list && now.getTime() - Date.parse(prev.at) < WEEK) return false
  const res = await fetch(`${cfg.url}/folder`, { method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` }, body: JSON.stringify({ files }) })
  if (!res.ok) return false
  await setMeta('folderSent', { list, at: now.toISOString() })
  return true
}

/** Pour Réglages › Données. */
export async function folderStatus(): Promise<{ on: boolean; count: number }> {
  const sent = await getMeta<{ list: string }>('folderSent')
  return { on: (await scriptVersion()) >= FOLDER_SCRIPT, count: sent ? (JSON.parse(sent.list) as unknown[]).length : 0 }
}
