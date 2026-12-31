/**
 * V0.58 : photos, PDF et vocaux copiés hors de l'iPhone, à la suite de la copie quotidienne des textes.
 *
 * Chaque fichier part une seule fois vers la boîte aux lettres, en morceaux, les PDF d'abord. Au plus 40 Mo par jour :
 * en voyage ou en 4G, le premier envoi s'étale au lieu de vider le forfait. Ce qui est envoyé est relu dans la liste
 * du Worker, jamais supposé.
 */
import { currentDb, getMeta, setMeta } from '../domain/actions'
import type { Attachment } from '../db/types'
import type { BackupFile } from '../lib/backup'
import type { CopyFailure } from './backup'
import { getSyncConfig } from './mailbox'

const PART = 1_400_000
export const DAILY_BYTES = 40_000_000
const WEEK = 7 * 864e5

export interface MediaState {
  /** Fichiers présents et complets dans la boîte aux lettres. */
  ids: string[]
  /** Dernière vérification avec le Worker. */
  at: string
  day: string
  sentToday: number
  error?: string
}

type Config = NonNullable<Awaited<ReturnType<typeof getSyncConfig>>>

async function call(cfg: Config, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${cfg.url}${path}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, ...(init.body ? { 'Content-Type': 'application/octet-stream' } : {}) } })
  if (!res.ok) {
    throw new Error(res.status === 404 ? 'Boîte aux lettres pas encore à jour' : res.status === 507 ? 'Plus de place dans la boîte aux lettres' : res.status === 413 ? 'Fichier trop lourd pour la copie automatique' : `Copie des photos : erreur ${res.status}`)
  }
  return res
}

/** Un fichier et sa fiche (nom, type, texte lu) dans un seul bloc : [longueur sur 4 octets][fiche JSON][contenu]. */
export async function packMedia(a: Attachment): Promise<Uint8Array<ArrayBuffer>> {
  const { blob, ...info } = a
  const head = new TextEncoder().encode(JSON.stringify(info))
  const body = new Uint8Array(await new Response(blob).arrayBuffer())
  const out = new Uint8Array(4 + head.length + body.length)
  new DataView(out.buffer).setUint32(0, head.length)
  out.set(head, 4)
  out.set(body, 4 + head.length)
  return out
}

export function unpackMedia(data: Uint8Array<ArrayBuffer>): Attachment {
  const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0)
  const info = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + n))) as Omit<Attachment, 'blob'>
  return { ...info, blob: new Blob([data.slice(4 + n)], { type: info.mime }) }
}

async function remoteIds(cfg: Config): Promise<string[]> {
  return ((await (await call(cfg, '/backup/media')).json()) as Array<{ id: string }>).map((x) => x.id)
}

let running: Promise<number> | null = null

/** Envoie ce qui manque (dans la limite du jour, sauf `all`). Renvoie le nombre de fichiers envoyés. */
export function sendMedia(opts: { all?: boolean; now?: Date } = {}): Promise<number> {
  // Un envoi demandé à la main attend la fin de celui du jour, puis reprend le reste sans limite
  if (running) return opts.all ? running.catch(() => 0).then(() => sendMedia(opts)) : running
  running = send(opts).finally(() => { running = null })
  return running
}

async function send({ all = false, now = new Date() }: { all?: boolean; now?: Date }): Promise<number> {
  const cfg = await getSyncConfig()
  if (!cfg) return 0
  const db = currentDb()
  const local = (await db.attachments.toCollection().primaryKeys()) as string[]
  const prev = await getMeta<MediaState>('cloudMedia')
  const day = now.toDateString()
  const state: MediaState = { ids: prev?.ids ?? [], at: prev?.at ?? '', day, sentToday: prev?.day === day ? prev.sentToday : 0 }
  const known = new Set(state.ids)
  const missing = local.filter((id) => !known.has(id))
  const fresh = state.at && now.getTime() - Date.parse(state.at) < WEEK
  if (!missing.length && fresh) return 0
  if (missing.length && !all && state.sentToday >= DAILY_BYTES) return 0

  let sent = 0
  let failed = ''
  try {
    const remote = new Set(await remoteIds(cfg))
    state.ids = local.filter((id) => remote.has(id))
    state.at = now.toISOString()
    // Les fiches sans leur contenu : on ne garde pas toutes les photos en mémoire
    const todo: Array<{ id: string; bytes: number; pdf: boolean; at: string }> = []
    await db.attachments.where('id').anyOf(local.filter((id) => !remote.has(id))).each((a) => { todo.push({ id: a.id, bytes: a.blob.size, pdf: a.mime === 'application/pdf', at: a.createdAt }) })
    todo.sort((a, b) => Number(b.pdf) - Number(a.pdf) || b.at.localeCompare(a.at))
    for (const t of todo) {
      if (!all && state.sentToday > 0 && state.sentToday + t.bytes > DAILY_BYTES) continue
      const a = await db.attachments.get(t.id)
      if (!a) continue
      try {
        const data = await packMedia(a)
        const parts = Math.ceil(data.length / PART)
        for (let p = 0; p < parts; p++) await call(cfg, `/backup/media?id=${encodeURIComponent(a.id)}&part=${p}&parts=${parts}`, { method: 'POST', body: data.slice(p * PART, (p + 1) * PART) })
        state.ids.push(a.id)
        state.sentToday += data.length
        sent++
        // Noté fichier par fichier : l'app peut être fermée en plein envoi
        await setMeta('cloudMedia', state)
      } catch (e) {
        failed = e instanceof Error ? e.message : 'Copie des photos interrompue'
        // Un fichier trop lourd n'empêche pas les autres ; une panne ou un manque de place arrête tout
        if (!/trop lourd/.test(failed)) break
      }
    }
    if (local.length) await call(cfg, '/backup/media/keep', { method: 'POST', body: JSON.stringify({ ids: local }) })
  } catch (e) {
    failed ||= e instanceof Error ? e.message : 'Boîte aux lettres injoignable'
  }
  await setMeta('cloudMedia', { ...state, ...(failed ? { error: failed } : {}) })
  if (failed && all) throw new Error(failed)
  return sent
}

/** Après une restauration : reprend les fichiers cités par la copie et absents de cet iPhone. */
export async function restoreMedia(file: BackupFile, onProgress?: (done: number, total: number) => void): Promise<{ restored: number; failed: number }> {
  const cfg = await getSyncConfig()
  if (!cfg) return { restored: 0, failed: 0 }
  const db = currentDb()
  const here = new Set((await db.attachments.toCollection().primaryKeys()) as string[])
  // « cloudMedia » liste tous les fichiers envoyés : seul ce que les notes, listes et captures citent compte (le journal, long, n'en cite pas)
  const tables = { ...file.tables, events: [], past: [], meta: (file.tables.meta as Array<{ key: string }> | undefined)?.filter((m) => m.key !== 'cloudMedia') }
  const cited = JSON.stringify(tables)
  const ids = (await remoteIds(cfg)).filter((id) => !here.has(id) && cited.includes(id))
  let restored = 0
  let failed = 0
  for (const [i, id] of ids.entries()) {
    try {
      const chunks: Uint8Array<ArrayBuffer>[] = []
      for (let p = 0, parts = 1; p < parts; p++) {
        const res = await call(cfg, `/backup/media?id=${encodeURIComponent(id)}&part=${p}`)
        parts = Number(res.headers.get('X-Parts') ?? 1)
        chunks.push(new Uint8Array(await res.arrayBuffer()))
      }
      await db.attachments.put(unpackMedia(new Uint8Array(await new Blob(chunks).arrayBuffer())))
      restored++
    } catch { failed++ }
    onProgress?.(i + 1, ids.length)
  }
  return { restored, failed }
}

const RECENT = 14 * 864e5
/** Au-delà, une copie quotidienne qui rate se voit sur l'accueil. */
const LATE_DAYS = 3
/** Un envoi commencé depuis moins longtemps est peut-être encore en cours. */
const SENDING = 10 * 60_000

export interface BackupStatus {
  /** Tout est copié quelque part hors de l'iPhone, depuis moins de 14 jours. */
  safe: boolean
  /** Photos, PDF et vocaux qui n'existent que sur l'iPhone. */
  missing: number
  total: number
  /** La copie automatique est branchée. */
  auto: boolean
  error?: string
  /** Rien n'a encore été sauvegardé, mais l'app est installée depuis moins de 14 jours. */
  young: boolean
  /** V1.04 : la copie quotidienne ne part plus : pourquoi, et depuis combien de jours il n'y en a pas. */
  failing?: { why: string; days: number }
  /** V1.04 : elle ne part plus depuis trois jours ou plus. */
  late: boolean
}

export async function backupStatus(now = Date.now()): Promise<BackupStatus> {
  const db = currentDb()
  const [full, text, media, installed, failure, cfg, ids] = await Promise.all([
    getMeta<string>('fullBackupAt'), getMeta<string>('cloudBackupAt'), getMeta<MediaState>('cloudMedia'), getMeta<string>('installedAt'), getMeta<CopyFailure>('cloudBackupError'),
    getSyncConfig(), db.attachments.toCollection().primaryKeys() as Promise<string[]>,
  ])
  const recent = (at?: string) => Boolean(at) && now - Date.parse(at!) < RECENT
  const known = new Set(media?.ids ?? [])
  const missing = ids.filter((id) => !known.has(id)).length
  const failing = cfg && failure && !(failure.cut && now - Date.parse(failure.at) < SENDING)
    ? { why: failure.why, days: Math.floor((now - Date.parse(text ?? failure.since)) / 864e5) } : undefined
  return {
    safe: recent(full) || (Boolean(cfg) && recent(text) && !missing), missing, total: ids.length, auto: Boolean(cfg),
    ...(media?.error ? { error: media.error } : {}), young: recent(installed) || !installed,
    ...(failing ? { failing } : {}), late: (failing?.days ?? 0) >= LATE_DAYS,
  }
}

