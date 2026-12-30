/**
 * V0.31 : sauvegarde automatique hors de l'iPhone, chaque semaine, dans la boîte aux lettres.
 * Safari interdit à une app web d'écrire seule dans iCloud Drive : la copie (sans médias, compressée)
 * part donc vers le Worker, qui en garde 4. Restaurable depuis Réglages › Données.
 */
import { getMeta, setMeta } from '../domain/actions'
import { exportBackup, parseBackup, type BackupFile } from '../lib/backup'
import { getSyncConfig } from './mailbox'

const WEEK = 7 * 864e5

async function pipe(blob: Blob, stream: CompressionStream | DecompressionStream): Promise<Blob> {
  return new Response(blob.stream().pipeThrough(stream)).blob()
}

/** Due si la boîte aux lettres est branchée et la dernière copie a plus de 7 jours. */
export async function cloudBackupDue(now = Date.now()): Promise<boolean> {
  if (typeof CompressionStream === 'undefined' || !(await getSyncConfig())) return false
  const last = await getMeta<string>('cloudBackupAt')
  return !last || now - Date.parse(last) >= WEEK
}

/** Envoie une copie maintenant. Renvoie la date de la copie. */
export async function cloudBackupNow(): Promise<string> {
  const cfg = await getSyncConfig()
  if (!cfg) throw new Error('Boîte aux lettres non configurée')
  const gz = await pipe(await exportBackup(false), new CompressionStream('gzip'))
  const res = await fetch(`${cfg.url}/backup`, { method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/gzip' }, body: gz })
  if (!res.ok) throw new Error(res.status === 413 ? 'Trop de données pour la copie automatique : sauvegarde dans Fichiers' : `Sauvegarde automatique : erreur ${res.status}`)
  const { at } = (await res.json()) as { at: string }
  await setMeta('cloudBackupAt', at)
  return at
}

/**
 * V0.58 : une app neuve, pas encore restaurée, envoyait sa copie vide, qui devenait « la plus récente » juste avant
 * la restauration. Tant qu'elle a moins d'une semaine et que d'autres copies existent, elle attend.
 */
async function wouldHideBackup(now = Date.now()): Promise<boolean> {
  if (await getMeta<string>('cloudBackupAt')) return false
  const born = await getMeta<string>('installedAt')
  if (born && now - Date.parse(born) >= WEEK) return false
  const cfg = await getSyncConfig()
  if (!cfg) return false
  const res = await fetch(`${cfg.url}/backup`, { cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
  if (!res.ok) throw new Error(`Copies : erreur ${res.status}`)
  return ((await res.json()) as unknown[]).length > 0
}

/** Lancée à l'ouverture : silencieuse, une fois par semaine. */
export async function cloudBackupIfDue(): Promise<void> {
  if (!(await cloudBackupDue())) return
  try {
    if (await wouldHideBackup()) return
    await cloudBackupNow()
  } catch { /* réessayée à la prochaine ouverture */ }
}

/** La copie la plus récente, prête pour l'écran de restauration. */
export async function fetchCloudBackup(): Promise<BackupFile> {
  const cfg = await getSyncConfig()
  if (!cfg) throw new Error('Boîte aux lettres non configurée')
  const res = await fetch(`${cfg.url}/backup/latest`, { cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
  if (res.status === 404) throw new Error('Aucune copie automatique pour l’instant')
  if (!res.ok) throw new Error(`Boîte aux lettres : erreur ${res.status}`)
  return parseBackup(await (await pipe(await res.blob(), new DecompressionStream('gzip'))).text())
}
