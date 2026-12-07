/**
 * Mode focus (V0.9) : une session de travail liée (ou non) à une tâche, avec minuteur.
 *
 * - La session vit dans meta « focus » ; chaque session terminée laisse un événement « focus.session »
 *   (minutes prévues et réelles) : la base des durées réelles (V0.11).
 * - Liste blanche : pendant le focus, seules les apps autorisées (meta « focusAllow ») restent ouvrables.
 *   Le Cockpit dépose { until, title, allow } dans le casier « focus » de la boîte aux lettres ; le script
 *   Scriptable « Cockpit Focus », appelé par une automatisation Raccourcis à l'ouverture d'une app, renvoie
 *   « bloquer » pour une app hors liste. Une app web ne peut rien bloquer elle-même : c'est ce montage qui le fait.
 */
import { currentDb, getMeta, logThreadSession, setMeta } from './actions'
import { nowIso, uid } from '../lib/ids'
import { stripAccents } from '../lib/text'

export interface FocusSession {
  id: string
  taskId?: string
  title: string
  start: string
  /** Fin prévue. */
  end: string
  minutes: number
  allow: string[]
}

export interface FocusResult {
  session: FocusSession
  actualMin: number
  completed: boolean
}

/** Apps autorisées par défaut (le script laisse toujours passer Réglages, Raccourcis, Scriptable, Téléphone, Horloge). */
export const DEFAULT_ALLOW = ['Messages', 'Plans', 'Musique']

const KNOWN: Record<string, string> = {
  whatsapp: 'WhatsApp', youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', insta: 'Instagram', spotify: 'Spotify',
  messages: 'Messages', message: 'Messages', sms: 'Messages', imessage: 'Messages', telephone: 'Téléphone', phone: 'Téléphone',
  plans: 'Plans', maps: 'Plans', 'google maps': 'Google Maps', mail: 'Mail', gmail: 'Gmail', safari: 'Safari', chrome: 'Chrome',
  musique: 'Musique', 'apple music': 'Musique', podcasts: 'Podcasts', x: 'X', twitter: 'X', facebook: 'Facebook', messenger: 'Messenger',
  netflix: 'Netflix', linkedin: 'LinkedIn', reddit: 'Reddit', snapchat: 'Snapchat', snap: 'Snapchat', telegram: 'Telegram', slack: 'Slack',
  notion: 'Notion', teams: 'Teams', zoom: 'Zoom', calendrier: 'Calendrier', rappels: 'Rappels', notes: 'Notes', photos: 'Photos',
  appareil: 'Appareil photo', 'appareil photo': 'Appareil photo', camera: 'Appareil photo', meteo: 'Météo', banque: 'Banque',
  threads: 'Threads', pinterest: 'Pinterest', twitch: 'Twitch', discord: 'Discord', 'prime video': 'Prime Video', 'disney+': 'Disney+',
  uber: 'Uber', grab: 'Grab', waze: 'Waze', kindle: 'Kindle', duolingo: 'Duolingo', chatgpt: 'ChatGPT', claude: 'Claude', fichiers: 'Fichiers',
}

const key = (s: string) => stripAccents(s.toLowerCase()).replace(/[’']/g, '').replace(/^(?:l'?app(?:li(?:cation)?)?\s+|les? |la )/, '').replace(/\s+/g, ' ').trim()

/** « whatsapp » → « WhatsApp » ; un nom inconnu garde sa forme, avec une majuscule. */
export function appName(raw: string): string {
  const k = key(raw)
  if (KNOWN[k]) return KNOWN[k]
  const t = raw.trim().replace(/^(?:l'?app(?:li(?:cation)?)?\s+|les? |la )/i, '')
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

/** Même app ? (insensible à la casse, aux accents et aux noms connus : « Phone » = « Téléphone »). */
export function sameApp(a: string, b: string): boolean {
  return key(appName(a)) === key(appName(b))
}

export function splitApps(s: string): string[] {
  return s.split(/\s*,\s*|\s+et\s+|\s+ou\s+|\s*\+\s*/i).map((x) => appName(x.replace(/[.!?]+$/, ''))).filter(Boolean)
}

/** Nouvelle liste après « autorise X », « interdis Y », « n'autorise que Z ». */
export function nextAllow(current: string[], change: { add?: string[]; remove?: string[]; only?: boolean }): string[] {
  let list = change.only ? [] : [...current]
  for (const a of change.add ?? []) if (!list.some((x) => sameApp(x, a))) list.push(appName(a))
  list = list.filter((x) => !(change.remove ?? []).some((r) => sameApp(x, r)))
  return list
}

/** L'app a-t-elle le droit de s'ouvrir ? (même règle que le script Scriptable). */
export const ALWAYS_ALLOWED = ['Réglages', 'Settings', 'Raccourcis', 'Shortcuts', 'Scriptable', 'Téléphone', 'Horloge', 'Clock', 'Cockpit']
export function isAllowed(app: string, s: Pick<FocusSession, 'allow' | 'end'> | null, now: Date = new Date()): boolean {
  if (!s || new Date(s.end) <= now) return true
  return [...ALWAYS_ALLOWED, ...s.allow].some((x) => sameApp(x, app))
}

export async function getAllow(): Promise<string[]> {
  return (await getMeta<string[]>('focusAllow')) ?? DEFAULT_ALLOW
}

export async function currentFocus(): Promise<FocusSession | null> {
  return (await getMeta<FocusSession | null>('focus')) ?? null
}

function announce(kind: 'start' | 'stop' | 'allow', s: FocusSession | null) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cockpit:focus', { detail: { kind, session: s } }))
}

export async function startFocus(input: { minutes: number; taskId?: string; title?: string }, now: Date = new Date()): Promise<FocusSession> {
  const prev = await currentFocus()
  if (prev) await stopFocus(now)
  const minutes = Math.max(1, Math.min(240, Math.round(input.minutes)))
  const task = input.taskId ? await currentDb().tasks.get(input.taskId) : undefined
  const s: FocusSession = {
    id: uid(), taskId: task?.id, title: task?.title ?? input.title?.trim() ?? 'Focus', minutes,
    start: now.toISOString(), end: new Date(now.getTime() + minutes * 60_000).toISOString(), allow: await getAllow(),
  }
  await setMeta('focus', s)
  await currentDb().events.add({ id: uid(), at: nowIso(), type: 'focus.started', entityType: 'task', entityId: s.taskId ?? 'none', payload: { minutes } })
  announce('start', s)
  void pushFocus()
  return s
}

/** Termine la session en cours : mesure le temps réel, note une séance si c'est un fil (5 min au moins). */
export async function stopFocus(now: Date = new Date()): Promise<FocusResult | null> {
  const s = await currentFocus()
  if (!s) return null
  const endAt = Math.min(now.getTime(), new Date(s.end).getTime())
  const actualMin = Math.max(0, Math.round((endAt - new Date(s.start).getTime()) / 60_000))
  const completed = now.getTime() >= new Date(s.end).getTime() - 30_000
  await currentDb().events.add({ id: uid(), at: new Date(endAt).toISOString(), type: 'focus.session', entityType: 'task', entityId: s.taskId ?? 'none', payload: { planned: s.minutes, actual: actualMin, completed, title: s.title } })
  if (s.taskId && actualMin >= 5) {
    const t = await currentDb().tasks.get(s.taskId)
    if (t?.kind === 'thread' && !t.deletedAt) await logThreadSession(t.id, `Focus ${actualMin} min`, new Date(endAt))
  }
  await setMeta('focus', null)
  announce('stop', null)
  void pushFocus()
  return { session: s, actualMin, completed }
}

/** Change la liste blanche (et la session en cours). */
export async function changeAllow(change: { add?: string[]; remove?: string[]; only?: boolean }): Promise<string[]> {
  const list = nextAllow(await getAllow(), change)
  await setMeta('focusAllow', list)
  const s = await currentFocus()
  if (s) await setMeta('focus', { ...s, allow: list })
  announce('allow', s ? { ...s, allow: list } : null)
  void pushFocus()
  return list
}

/** Minutes de focus par tâche (et au total) sur une période : pour les durées réelles. */
export async function focusMinutes(since: Date): Promise<{ total: number; byTask: Map<string, number> }> {
  const evs = await currentDb().events.where('type').equals('focus.session').filter((e) => e.at >= since.toISOString()).toArray()
  const byTask = new Map<string, number>()
  let total = 0
  for (const e of evs) {
    const m = (e.payload as { actual?: number } | undefined)?.actual ?? 0
    total += m
    if (e.entityId !== 'none') byTask.set(e.entityId, (byTask.get(e.entityId) ?? 0) + m)
  }
  return { total, byTask }
}

/** Dépose l'état du focus pour le script Scriptable (silencieux si la synchro n'est pas configurée). */
export async function pushFocus(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const { getSyncConfig } = await import('../bridge/mailbox')
    const cfg = await getSyncConfig()
    if (!cfg) return false
    const s = await currentFocus()
    const body = JSON.stringify({ at: nowIso(), until: s?.end ?? null, title: s?.title ?? '', allow: s?.allow ?? (await getAllow()) })
    const res = await fetchImpl(`${cfg.url}/box/focus?replace=1`, { method: 'POST', cache: 'no-store', body, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'text/plain; charset=utf-8' } })
    return res.ok
  } catch { return false }
}
