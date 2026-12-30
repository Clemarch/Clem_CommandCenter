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
  /** Profil utilisé (« Lecture », « Admin »…). */
  profile?: string
  /** Exceptions courtes : « autorise Instagram 2 min ». */
  passes?: Array<{ app: string; until: string }>
  /** « iphone » : lancée depuis l'écran verrouillé (script), sans ouvrir le Cockpit. */
  origin?: 'cockpit' | 'iphone'
  /** Pomodoros enchaînés : `rounds` séances de `minutes`, séparées par `rest` minutes de pause (tout est permis en pause). */
  cycle?: FocusCycle
}

export interface FocusCycle { rest: number; rounds: number }

/** Un réglage de focus prêt à l'emploi : « focus lecture ». */
export interface FocusProfile {
  name: string
  minutes: number
  allow: string[]
  /** Pomodoros : pause entre les séances et nombre de séances. */
  rest?: number
  rounds?: number
}

export const POMODORO: FocusProfile = { name: 'Pomodoro', minutes: 25, allow: ['Musique'], rest: 5, rounds: 4 }

export const DEFAULT_PROFILES: FocusProfile[] = [
  POMODORO,
  { name: 'Travail profond', minutes: 50, allow: ['Musique'] },
  { name: 'Admin', minutes: 25, allow: ['Mail', 'Messages', 'Safari', 'Calendrier', 'Fichiers'] },
  { name: 'Lecture', minutes: 30, allow: ['Livres', 'Kindle', 'Musique'] },
]

export interface FocusResult {
  session: FocusSession
  actualMin: number
  completed: boolean
}

const MIN = 60_000
const clampMin = (n: number, max = 240) => Math.max(1, Math.min(max, Math.round(n)))

/** Durée totale (séances et pauses) d'un focus. */
export function totalMinutes(minutes: number, cycle?: FocusCycle): number {
  const rounds = cycle?.rounds && cycle.rounds > 1 ? cycle.rounds : 1
  return minutes * rounds + (rounds - 1) * (cycle?.rest ?? 0)
}

export interface FocusPhase { phase: 'work' | 'rest' | 'done'; round: number; rounds: number; phaseEnd: Date }

/** Où en est le focus : séance ou pause, laquelle, et quand elle finit (calculé depuis l'heure : rien à « tenir à jour »). */
export function focusPhase(s: Pick<FocusSession, 'start' | 'end' | 'minutes' | 'cycle'>, now: Date = new Date()): FocusPhase {
  const start = new Date(s.start).getTime()
  const end = new Date(s.end).getTime()
  const rounds = s.cycle?.rounds && s.cycle.rounds > 1 ? s.cycle.rounds : 1
  if (now.getTime() >= end) return { phase: 'done', round: rounds, rounds, phaseEnd: new Date(end) }
  if (rounds === 1) return { phase: 'work', round: 1, rounds, phaseEnd: new Date(end) }
  const work = s.minutes * MIN
  const rest = (s.cycle?.rest ?? 0) * MIN
  const t = Math.max(0, now.getTime() - start)
  const i = Math.min(rounds - 1, Math.floor(t / (work + rest)))
  const inRound = t - i * (work + rest)
  if (inRound < work) return { phase: 'work', round: i + 1, rounds, phaseEnd: new Date(start + i * (work + rest) + work) }
  return { phase: 'rest', round: i + 1, rounds, phaseEnd: new Date(start + (i + 1) * (work + rest)) }
}

/** Minutes de travail réellement faites (les pauses ne comptent pas). */
export function workedMinutes(s: Pick<FocusSession, 'start' | 'end' | 'minutes' | 'cycle'>, until: Date): number {
  const start = new Date(s.start).getTime()
  const t = Math.max(0, Math.min(until.getTime(), new Date(s.end).getTime()) - start)
  const rounds = s.cycle?.rounds && s.cycle.rounds > 1 ? s.cycle.rounds : 1
  if (rounds === 1) return Math.round(t / MIN)
  const work = s.minutes * MIN
  const period = work + (s.cycle?.rest ?? 0) * MIN
  const full = Math.floor(t / period)
  return Math.round((full * work + Math.min(work, t - full * period)) / MIN)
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
export function isAllowed(app: string, s: (Pick<FocusSession, 'allow' | 'end'> & Partial<Pick<FocusSession, 'start' | 'minutes' | 'cycle'>>) | null, now: Date = new Date()): boolean {
  if (!s || new Date(s.end) <= now) return true
  // Pause entre deux pomodoros : tout est permis
  if (s.cycle && s.start && s.minutes && focusPhase(s as FocusSession, now).phase === 'rest') return true
  const passes = ('passes' in s ? (s as FocusSession).passes ?? [] : []).filter((p) => new Date(p.until) > now).map((p) => p.app)
  return [...ALWAYS_ALLOWED, ...s.allow, ...passes].some((x) => sameApp(x, app))
}

export async function getAllow(): Promise<string[]> {
  return (await getMeta<string[]>('focusAllow')) ?? DEFAULT_ALLOW
}

export async function getProfiles(): Promise<FocusProfile[]> {
  const saved = await getMeta<FocusProfile[]>('focusProfiles')
  if (!saved) return DEFAULT_PROFILES
  // Profils enregistrés avant la V0.13 : le Pomodoro s'ajoute en tête, tant que tu ne l'as pas supprimé (lecture seule : sûr dans une requête en direct)
  if (!saved.some((p) => key(p.name) === key(POMODORO.name)) && !(await getMeta<boolean>('focusPomodoroRemoved'))) return [POMODORO, ...saved]
  return saved
}

/** Crée ou remplace un profil (même nom, sans tenir compte des accents). */
export async function saveProfile(p: FocusProfile): Promise<FocusProfile[]> {
  const rounds = p.rounds && p.rounds > 1 ? Math.min(8, Math.round(p.rounds)) : undefined
  const clean: FocusProfile = {
    name: p.name.trim().replace(/^./, (c) => c.toUpperCase()), minutes: clampMin(p.minutes), allow: p.allow.map(appName),
    ...(rounds ? { rounds, rest: clampMin(p.rest ?? 5, 30) } : {}),
  }
  const list = (await getProfiles()).filter((x) => key(x.name) !== key(clean.name))
  list.push(clean)
  await setMeta('focusProfiles', list)
  void pushFocus()
  return list
}

export async function deleteProfile(name: string): Promise<FocusProfile[]> {
  if (key(name) === key(POMODORO.name)) await setMeta('focusPomodoroRemoved', true)
  const list = (await getProfiles()).filter((x) => key(x.name) !== key(name))
  await setMeta('focusProfiles', list)
  void pushFocus()
  return list
}

/** « lecture », « le profil admin », « travail » → le profil. */
export function findProfile(query: string, profiles: FocusProfile[]): FocusProfile | undefined {
  const q = key(query.replace(/^(?:le |mon )?profil\s+/i, ''))
  if (!q) return undefined
  return profiles.find((p) => key(p.name) === q) ?? profiles.find((p) => key(p.name).startsWith(q) || (q.length >= 4 && key(p.name).split(' ').includes(q)))
}

export async function currentFocus(): Promise<FocusSession | null> {
  return (await getMeta<FocusSession | null>('focus')) ?? null
}

function announce(kind: 'start' | 'stop' | 'allow', s: FocusSession | null, origin: 'cockpit' | 'iphone' = 'cockpit') {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cockpit:focus', { detail: { kind, session: s, origin } }))
}

export async function startFocus(input: { minutes?: number; taskId?: string; title?: string; profile?: string; rounds?: number; rest?: number; allow?: string[] }, now: Date = new Date()): Promise<FocusSession> {
  const prev = await currentFocus()
  if (prev) await stopFocus(now)
  const profile = input.profile ? findProfile(input.profile, await getProfiles()) : undefined
  const minutes = clampMin(input.minutes ?? profile?.minutes ?? (await getMeta<number>('focusLastMinutes')) ?? 25)
  const rounds = Math.min(8, Math.round(input.rounds ?? profile?.rounds ?? 1))
  const cycle: FocusCycle | undefined = rounds > 1 ? { rounds, rest: clampMin(input.rest ?? profile?.rest ?? 5, 30) } : undefined
  const task = input.taskId ? await currentDb().tasks.get(input.taskId) : undefined
  const s: FocusSession = {
    id: uid(), taskId: task?.id, title: task?.title ?? input.title?.trim() ?? profile?.name ?? 'Focus', minutes,
    start: now.toISOString(), end: new Date(now.getTime() + totalMinutes(minutes, cycle) * MIN).toISOString(), allow: input.allow ?? profile?.allow ?? await getAllow(),
    ...(profile ? { profile: profile.name } : {}), ...(cycle ? { cycle } : {}), origin: 'cockpit',
  }
  await setMeta('focus', s)
  await setMeta('focusLastMinutes', minutes)
  await currentDb().events.add({ id: uid(), at: nowIso(), type: 'focus.started', entityType: 'task', entityId: s.taskId ?? 'none', payload: { minutes, ...(profile ? { profile: profile.name } : {}) } })
  announce('start', s)
  void pushFocus()
  return s
}

/** Termine la session en cours : mesure le temps réel, note une séance si c'est un fil (5 min au moins). */
export async function stopFocus(now: Date = new Date(), opts: { origin?: 'iphone' } = {}): Promise<FocusResult | null> {
  const s = await currentFocus()
  if (!s) return null
  const endAt = Math.min(now.getTime(), new Date(s.end).getTime())
  const actualMin = workedMinutes(s, new Date(endAt))
  const completed = now.getTime() >= new Date(s.end).getTime() - 30_000
  const planned = s.minutes * (s.cycle?.rounds ?? 1)
  await currentDb().events.add({ id: uid(), at: new Date(endAt).toISOString(), type: 'focus.session', entityType: 'task', entityId: s.taskId ?? 'none', payload: { planned, actual: actualMin, completed, title: s.title, ...(s.profile ? { profile: s.profile } : {}), ...(s.cycle ? { rounds: s.cycle.rounds } : {}), ...(s.origin === 'iphone' ? { origin: 'iphone' } : {}) } })
  if (s.taskId && actualMin >= 5) {
    const t = await currentDb().tasks.get(s.taskId)
    if (t?.kind === 'thread' && !t.deletedAt) await logThreadSession(t.id, `Focus ${actualMin} min`, new Date(endAt))
  }
  await setMeta('focus', null)
  announce('stop', null, opts.origin ?? s.origin ?? 'cockpit')
  void pushFocus()
  return { session: s, actualMin, completed }
}

/** « +5 min » : prolonge la séance en cours (et donc la fin). */
export async function extendFocus(minutes = 5, now: Date = new Date()): Promise<FocusSession | null> {
  const s = await currentFocus()
  if (!s || new Date(s.end) <= now) return null
  const add = clampMin(minutes, 120)
  // Pomodoros : on rallonge la dernière séance (le rythme des pauses ne bouge pas)
  const next: FocusSession = { ...s, end: new Date(new Date(s.end).getTime() + add * MIN).toISOString(), ...(s.cycle ? {} : { minutes: s.minutes + add }) }
  await setMeta('focus', next)
  announce('allow', next)
  void pushFocus()
  return next
}

export interface FocusWeek { total: number; sessions: number; completed: number; days: number[]; top: Array<{ title: string; minutes: number }>; streak: number }

/** Bilan des 7 derniers jours : minutes par jour (du plus ancien à aujourd'hui), séances, sujets. */
export async function focusWeek(now: Date = new Date()): Promise<FocusWeek> {
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
  const evs = await currentDb().events.where('type').equals('focus.session').filter((e) => e.at >= day0.toISOString()).toArray()
  const days = [0, 0, 0, 0, 0, 0, 0]
  const by = new Map<string, number>()
  let total = 0
  let completed = 0
  for (const e of evs) {
    const p = (e.payload ?? {}) as { actual?: number; completed?: boolean; title?: string }
    const m = p.actual ?? 0
    total += m
    if (p.completed) completed++
    const at = new Date(e.at)
    const i = Math.floor((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - day0.getTime()) / 86_400_000)
    if (i >= 0 && i < 7) days[i] += m
    const t = p.title || 'Focus'
    by.set(t, (by.get(t) ?? 0) + m)
  }
  let streak = 0
  for (let i = 6; i >= 0 && days[i] > 0; i--) streak++
  const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([title, minutes]) => ({ title, minutes }))
  return { total, sessions: evs.length, completed, days, top, streak }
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

/** Exception courte : l'app passe pendant N minutes (2 par défaut), sans changer la liste. */
export async function allowFor(apps: string[], minutes = 2, now: Date = new Date()): Promise<FocusSession | null> {
  const s = await currentFocus()
  if (!s) return null
  const until = new Date(now.getTime() + Math.max(1, Math.min(60, minutes)) * 60_000).toISOString()
  const passes = [...(s.passes ?? []).filter((p) => new Date(p.until) > now && !apps.some((a) => sameApp(a, p.app))), ...apps.map((a) => ({ app: appName(a), until }))]
  const next = { ...s, passes }
  await setMeta('focus', next)
  announce('allow', next)
  void pushFocus()
  return next
}

/** Autorise des apps jusqu'à la fin du focus en cours seulement (la liste par défaut ne change pas). */
export async function allowInSession(apps: string[]): Promise<FocusSession | null> {
  const s = await currentFocus()
  if (!s) return null
  const names = apps.map(appName).filter(Boolean)
  const allow = [...s.allow, ...names.filter((a) => !s.allow.some((x) => sameApp(x, a)))]
  const next = { ...s, allow, passes: (s.passes ?? []).filter((p) => !names.some((a) => sameApp(a, p.app))) }
  await setMeta('focus', next)
  announce('allow', next)
  void pushFocus()
  return next
}

/** Retire une app du focus en cours (et son exception éventuelle). */
export async function revokeInSession(app: string): Promise<FocusSession | null> {
  const s = await currentFocus()
  if (!s) return null
  const next = { ...s, allow: s.allow.filter((x) => !sameApp(x, app)), passes: (s.passes ?? []).filter((p) => !sameApp(p.app, app)) }
  await setMeta('focus', next)
  announce('allow', next)
  void pushFocus()
  return next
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
    const body = JSON.stringify(await focusState(s))
    const res = await fetchImpl(`${cfg.url}/box/focus?replace=1`, { method: 'POST', cache: 'no-store', body, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'text/plain; charset=utf-8' } })
    return res.ok
  } catch { return false }
}

/** Ce que le Cockpit dépose dans le casier « focus » (lu et réécrit par le script Cockpit Focus). */
export async function focusState(s: FocusSession | null, at: string = nowIso()) {
  return {
    at, origin: 'cockpit', id: s?.id ?? null, start: s?.start ?? null, until: s?.end ?? null, minutes: s?.minutes ?? null,
    title: s?.title ?? '', allow: s?.allow ?? (await getAllow()), passes: s?.passes ?? [], cycle: s?.cycle ?? null,
    defaultAllow: await getAllow(), lastMinutes: (await getMeta<number>('focusLastMinutes')) ?? 25,
    profiles: await getProfiles(),
  }
}

interface BoxState { at: string; origin?: string; id?: string | null; start?: string | null; until?: string | null; minutes?: number | null; title?: string; allow?: string[]; passes?: Array<{ app: string; until: string }>; profile?: string; cycle?: FocusCycle | null }

/**
 * Le bouton de l'écran verrouillé (script Cockpit Focus) lance ou coupe le focus sans ouvrir le Cockpit :
 * il écrit dans le casier « focus ». À la synchro suivante, le Cockpit adopte ce changement
 * (session comptée, séance notée sur le fil…). Renvoie ce qui a changé.
 */
export async function adoptFocus(box: BoxState | null, now: Date = new Date()): Promise<'started' | 'stopped' | null> {
  if (!box || box.origin !== 'iphone' || !box.at) return null
  const seen = await getMeta<string>('focusSeenAt')
  if (seen && box.at <= seen) return null
  await setMeta('focusSeenAt', box.at)
  const local = await currentFocus()
  const active = box.until && new Date(box.until) > now
  if (!active) {
    if (local && local.start <= box.at) { await stopFocus(new Date(Math.min(now.getTime(), new Date(box.at).getTime())), { origin: 'iphone' }); return 'stopped' }
    return null
  }
  if (local && local.id === box.id) return null
  if (local) await stopFocus(new Date(box.at))
  const start = box.start ?? box.at
  const s: FocusSession = {
    id: box.id || uid(), title: box.title || box.profile || 'Focus', start, end: box.until!,
    minutes: box.minutes ?? Math.max(1, Math.round((new Date(box.until!).getTime() - new Date(start).getTime()) / 60_000)),
    allow: box.allow ?? await getAllow(), passes: box.passes ?? [], origin: 'iphone', ...(box.profile ? { profile: box.profile } : {}),
    ...(box.cycle && box.cycle.rounds > 1 ? { cycle: box.cycle } : {}),
  }
  await setMeta('focus', s)
  await currentDb().events.add({ id: uid(), at: start, type: 'focus.started', entityType: 'task', entityId: 'none', payload: { minutes: s.minutes, origin: 'iphone' } })
  announce('start', s, 'iphone')
  return 'started'
}

/** Relève le casier « focus » (à chaque synchro). */
export async function pullFocus(cfg: { url: string; token: string }, fetchImpl: typeof fetch = fetch): Promise<'started' | 'stopped' | null> {
  try {
    const res = await fetchImpl(`${cfg.url}/box/focus?format=json`, { cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
    if (!res.ok) return null
    const { entries } = (await res.json()) as { entries: Array<{ text: string }> }
    const last = entries[entries.length - 1]
    return adoptFocus(last ? JSON.parse(last.text) as BoxState : null)
  } catch { return null }
}
