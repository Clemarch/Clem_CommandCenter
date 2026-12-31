/**
 * V0.31 : sauvegarde automatique hors de l'iPhone, dans la boîte aux lettres.
 * Safari interdit à une app web d'écrire seule dans iCloud Drive : la copie (sans médias, compressée)
 * part donc vers le Worker. Restaurable depuis Réglages › Données.
 *
 * V1.04 : une copie par jour au lieu d'une par semaine, en morceaux au-delà de 1,4 Mo. Le Worker garde 7 jours, 4 semaines,
 * 3 mois, puis une copie par trimestre. Un échec n'est plus silencieux : voir `CopyFailure` et `backupStatus`.
 */
import { currentDb, getMeta, setMeta } from '../domain/actions'
import { OLD_PAST } from '../db/migrations'
import { nowIso } from '../lib/ids'
import { exportBackup, parseBackup, type BackupFile } from '../lib/backup'
import { getSyncConfig, type SyncConfig } from './mailbox'

const WEEK = 7 * 864e5
/** Un morceau : la taille déjà éprouvée avec les photos (la base du Worker refuse une ligne de plus de 2 Mo). */
const PART = 1_400_000
/** Après un échec, la copie attend un peu : elle relit toute la base, et le réseau d'un voyage est lent. */
const RETRY = 30 * 60_000

/** La copie du jour n'est pas partie : dernier essai, premier raté, et pourquoi. `cut` : l'app s'est fermée pendant l'envoi. */
export interface CopyFailure { at: string; since: string; why: string; cut?: true }
/** Une copie gardée par le Worker. `parts` est absent d'un Worker d'avant la V1.04. */
export interface CloudCopy { at: string; size: number; parts?: number }

async function pipe(blob: Blob, stream: CompressionStream | DecompressionStream): Promise<Blob> {
  return new Response(blob.stream().pipeThrough(stream)).blob()
}

async function config(): Promise<SyncConfig> {
  const cfg = await getSyncConfig()
  if (!cfg) throw new Error('Boîte aux lettres non configurée')
  return cfg
}

const SILENT = 'La boîte aux lettres ne répond pas'

async function call(cfg: SyncConfig, path: string, body?: Blob): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`${cfg.url}${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, ...(body ? { 'Content-Type': 'application/gzip' } : {}) }, body })
  } catch { throw new Error(SILENT) }
  if (!res.ok) {
    throw new Error(res.status === 413 ? 'Trop de données pour la copie automatique : sauvegarde dans Fichiers' : res.status === 401 ? 'Clé de synchro refusée'
      : res.status === 405 ? 'Boîte aux lettres pas encore à jour' : `Boîte aux lettres : erreur ${res.status}`)
  }
  return res
}

/** Un morceau est renvoyé deux fois avant d'abandonner : une coupure de réseau n'oblige pas à tout refaire. */
async function sendPart(cfg: SyncConfig, path: string, body: Blob): Promise<{ at: string; size?: number }> {
  for (let tries = 1; ; tries++) {
    try { return (await (await call(cfg, path, body)).json()) as { at: string; size?: number } }
    catch (e) {
      if (tries === 3 || (e as Error).message !== SILENT) throw e
      await new Promise((r) => setTimeout(r, 1000 * tries))
    }
  }
}

/** Due si la boîte aux lettres est branchée et qu'aucune copie n'est partie aujourd'hui. */
export async function cloudBackupDue(now = Date.now()): Promise<boolean> {
  if (typeof CompressionStream === 'undefined' || !(await getSyncConfig())) return false
  const [last, failed] = await Promise.all([getMeta<string>('cloudBackupAt'), getMeta<CopyFailure>('cloudBackupError')])
  if (failed && !failed.cut && now - Date.parse(failed.at) < RETRY) return false
  return !last || new Date(last).toDateString() !== new Date(now).toDateString()
}

let running: Promise<string> | null = null

/** Envoie une copie maintenant. Renvoie la date de la copie. Deux demandes en même temps n'en font qu'une. */
export function cloudBackupNow(): Promise<string> {
  running ??= send().finally(() => { running = null })
  return running
}

async function noteFailure(e: unknown, cut?: true): Promise<void> {
  const [before, at] = [await getMeta<CopyFailure>('cloudBackupError'), nowIso()]
  await setMeta('cloudBackupError', { at, since: before?.since ?? at, why: e instanceof Error ? e.message : String(e), ...(cut ? { cut } : {}) } satisfies CopyFailure)
}

async function send(): Promise<string> {
  try {
    const cfg = await config()
    const gz = await pipe(await exportBackup(false), new CompressionStream('gzip'))
    // Noté avant l'envoi, effacé après : une app fermée au milieu laisse aussi une trace
    await noteFailure('L’envoi a été interrompu', true)
    const parts = Math.ceil(gz.size / PART)
    let sent = await sendPart(cfg, parts > 1 ? `/backup/part?part=0&parts=${parts}` : '/backup', gz.slice(0, PART))
    for (let p = 1; p < parts; p++) sent = await sendPart(cfg, `/backup/part?at=${encodeURIComponent(sent.at)}&part=${p}&parts=${parts}`, gz.slice(p * PART, (p + 1) * PART))
    if (sent.size !== undefined && sent.size !== gz.size) throw new Error('La copie est arrivée incomplète')
    await setMeta('cloudBackupAt', sent.at)
    await currentDb().meta.delete('cloudBackupError')
    await dropOldPast()
    return sent.at
  } catch (e) { await noteFailure(e); throw e }
}

/** Une copie avec la table des rendez-vous passés vient de partir : l'ancien réglage, gardé jusque-là par sécurité, s'en va. */
async function dropOldPast(): Promise<void> {
  const old = await getMeta<unknown[]>(OLD_PAST)
  if (old && (await currentDb().past.count()) >= old.length) await currentDb().meta.delete(OLD_PAST)
}

/**
 * V0.58 : une app neuve, pas encore restaurée, envoyait sa copie vide, qui devenait « la plus récente » juste avant
 * la restauration. Tant qu'elle a moins d'une semaine et que d'autres copies existent, elle attend.
 */
async function wouldHideBackup(now = Date.now()): Promise<boolean> {
  if (await getMeta<string>('cloudBackupAt')) return false
  const born = await getMeta<string>('installedAt')
  if (born && now - Date.parse(born) >= WEEK) return false
  return (await listCloudBackups()).length > 0
}

/** Lancée à l'ouverture et toutes les cinq minutes : une copie par jour. Un échec est noté, puis repris plus tard. */
export async function cloudBackupIfDue(): Promise<void> {
  if (running || navigator.onLine === false || !(await cloudBackupDue())) return
  const wait = await wouldHideBackup().catch(async (e) => { await noteFailure(e); return true })
  // Un raté se voit dans Réglages › Données, et sur l'accueil au bout de trois jours sans copie
  if (!wait) await cloudBackupNow().catch(() => {})
}

/** Les copies gardées, de la plus récente à la plus ancienne. */
export async function listCloudBackups(): Promise<CloudCopy[]> {
  return (await (await call(await config(), '/backup')).json()) as CloudCopy[]
}

/** Une copie prête pour l'écran de restauration : la plus récente, ou celle de la date choisie. */
export async function fetchCloudBackup(at?: string): Promise<BackupFile> {
  const cfg = await config()
  const copies = await listCloudBackups()
  const copy = at ? copies.find((c) => c.at === at) : copies[0]
  if (!copy) throw new Error('Aucune copie automatique pour l’instant')
  const pieces: Blob[] = []
  if (copy.parts === undefined) pieces.push(await (await call(cfg, '/backup/latest')).blob())
  else for (let p = 0; p < copy.parts; p++) pieces.push(await (await call(cfg, `/backup/part?at=${encodeURIComponent(copy.at)}&part=${p}`)).blob())
  return parseBackup(await (await pipe(new Blob(pieces), new DecompressionStream('gzip'))).text())
}
