/**
 * E-mails (V0.31) : le Cockpit pilote tes boîtes à travers la boîte aux lettres (worker/mailcenter.js).
 * - Chaque message relevé est indexé (expéditeur, objet, extrait, famille) : tu le vois, tu décides.
 * - Actions dans la boîte : corbeille, archive, ranger dans un dossier, marquer lu. Rien n'est effacé pour de bon.
 * - Analyse IA : les messages « pour Jarvis » (automatique, réglable) et ceux que tu envoies toi-même.
 * - Tes règles (toujours pour Jarvis, toujours de côté, ignorer) s'appliquent avant toute IA.
 */
import { getMeta, setMeta } from './actions'
import type { Undo } from './actions/undo'
import type { DocDate } from './docRead'
import { nowIso, uid } from '../lib/ids'
import { getSyncConfig } from '../bridge/mailbox'

export const MAIL_PREFIX = 'Jarvis trie cet e-mail\n---\n'

export interface MailRules { important: string[]; aside: string[]; ignore: string[] }
export type RuleKind = keyof MailRules
/** V0.31.1 : ok, auth (de ton côté : mot de passe changé, accès retiré), service (panne du fournisseur ou du réseau), config (réglage manquant). */
export type BoxState = 'ok' | 'auth' | 'service' | 'config' | 'unknown' | 'paused'
/** V0.34.1 : `paused` = mise en pause par toi ; `held` = identifiants refusés, le Cockpit ne réessaie plus seul. */
export interface MailBoxStatus { key: string; box: string; user?: string; /** V0.37.1 : dossiers Spam/Corbeille/Archives choisis pour cette boîte */ mapped?: boolean; google?: boolean; paused?: boolean; held?: boolean; at?: string; read: number; kept: number; aside: number; error?: string; state?: BoxState; okAt?: string; checkedAt?: string; since?: string; /** V0.43 : prochain essai automatique après un refus ou une panne */ retryAt?: string }
/** V0.37 : Google Drive connecté pour le widget Claude (jamais le jeton). */
export interface DriveStatus { user: string; wrote?: string; error?: string }
export interface MailStatus { configured: boolean; google?: boolean; drive?: DriveStatus | null; auto?: boolean; at?: string; read?: number; kept?: number; aside?: number; boxes?: MailBoxStatus[]; error?: string }

export type MailView = 'todo' | 'important' | 'aside' | 'done' | 'later' | 'spam' | 'waiting'
export type MailCat = 'action' | 'personne' | 'newsletter' | 'notification'
export type MailState = 'new' | 'sent' | 'kept' | 'archived' | 'trashed' | 'moved' | 'ignored' | 'spam' | 'snoozed' | 'waiting'
export type MailAction = 'trash' | 'archive' | 'move' | 'seen' | 'analyse' | 'keep' | 'restore' | 'spam' | 'toRead' | 'toInbox' | 'snooze' | 'wait'

export interface MailMsg {
  id: string
  acc: string
  box: string
  at: string
  from: string
  sender: string
  subject: string
  snippet: string
  kind: 'jarvis' | 'aside' | 'drop'
  cat: MailCat
  unsub?: string
  seen: boolean
  state: MailState
  folder?: string
  /** V0.33 : reporté jusqu'à cette date */
  until?: string
  /** V0.32 : pourquoi le tri local l'a rangé là (règle, indice), sans IA */
  why?: string
  /** V0.32 : l'expéditeur accepte le désabonnement en un geste (RFC 8058) */
  oneClick?: boolean
}
export interface MailSender { sender: string; name: string; n: number; unsub?: string; id?: string; oneClick?: boolean }
export interface MailList {
  messages: MailMsg[]
  counts: Record<Exclude<MailView, 'later' | 'spam' | 'waiting'> | 'all', number> & { later?: number; spam?: number; waiting?: number }
  senders: MailSender[]
  /** V0.32 : messages encore ouverts (à traiter, à faire, à lire) par boîte */
  open?: Record<string, number>
  week: { received: number; important: number; analysed: number; trashed: number; archived: number }
}
/** `local` (V0.47.2) : rangés dans le Cockpit seulement (boîte relayée par l'iPhone ou en pause). */
export interface ActResult { done: string[]; failed: Array<{ id: string; error: string }>; local?: string[] }

export const CAT_LABEL: Record<MailCat, string> = { action: 'À faire', personne: 'Personne', newsletter: 'Newsletter', notification: 'Notification' }
export const STATE_LABEL: Record<MailState, string> = { new: 'À traiter', sent: 'Projeté par Jarvis', kept: 'À faire', archived: 'Archivé', trashed: 'Corbeille', moved: 'Rangé', ignored: 'Ignoré', spam: 'Indésirable', snoozed: 'Reporté', waiting: 'En attente de réponse' }

/** « Léa <lea@ex.fr> » → « Léa » ; sans nom, l'adresse. */
export function senderName(from: string): string {
  const name = from.replace(/<[^>]*>/, '').replace(/^["'\s]+|["'\s]+$/g, '')
  return name || from.match(/<([^>]+)>/)?.[1] || from
}

/** « Léa <lea@ex.fr> » → « lea@ex.fr » ; pour un expéditeur automatique (no-reply), son domaine. */
export function senderKey(from: string): string {
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase()
  const [local, domain] = addr.split('@')
  if (!domain) return addr
  return /^(no-?reply|noreply|do-?not-?reply|notifications?|news(letter)?|info|hello|bonjour|marketing|promo|offres?)/.test(local) ? domain.replace(/^(mail|e|email|news|info)\./, '') : addr
}

/** En-tête d'un e-mail arrivé dans l'Inbox (« Jarvis trie cet e-mail --- … »). */
export function mailHead(text: string): { from: string; subject: string; box?: string } | null {
  if (!text.startsWith(MAIL_PREFIX)) return null
  const body = text.slice(MAIL_PREFIX.length)
  const box = body.match(/^E-mail reçu[^\n]*\(([^)]+)\)$/m)?.[1]
  return { from: body.match(/^De : (.*)$/m)?.[1] ?? '', subject: body.match(/^Objet : (.*)$/m)?.[1] ?? '', ...(box ? { box } : {}) }
}

/** Les messages d'une vue regroupés par jour (« Aujourd'hui », « Hier », « mar. 10 déc. »). */
export function groupByDay(messages: MailMsg[], now = new Date()): Array<{ day: string; messages: MailMsg[] }> {
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
  const today = key(now)
  const yesterday = key(new Date(now.getTime() - 864e5))
  const out: Array<{ day: string; messages: MailMsg[] }> = []
  for (const m of messages) {
    const d = new Date(m.at)
    const k = key(d)
    const day = k === today ? 'Aujourd’hui' : k === yesterday ? 'Hier' : d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
    const last = out.at(-1)
    if (last?.day === day) last.messages.push(m)
    else out.push({ day, messages: [m] })
  }
  return out
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getSyncConfig()
  if (!cfg) throw new Error('Boîte aux lettres non configurée (Réglages › Données)')
  const res = await fetch(`${cfg.url}${path}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' } })
  if (!res.ok) {
    const text = res.status === 422 || res.status === 404 ? await res.text().catch(() => '') : ''
    // 404 : soit une boîte que le Worker ne connaît pas (il le dit), soit un Worker d'une version plus ancienne
    const msg = res.status === 422 || text === 'Boîte inconnue' ? text : ''
    throw new Error(msg || (res.status === 404 ? 'Boîte aux lettres pas encore à jour (redéploie le Worker)' : `Erreur ${res.status}`))
  }
  return (await res.json()) as T
}

export const mailStatus = () => call<MailStatus>('/mail/status')
/** Vérifie chaque boîte maintenant (connexion seule, quelques secondes) et renvoie l'état. */
export const probeMail = (force = false) => call<MailStatus>('/mail/probe', { method: 'POST', ...(force ? { body: JSON.stringify({ force: true }) } : {}) })
/** V0.34.1 : plus aucune connexion à cette boîte (ou reprise). */
export const pauseBox = (acc: string, paused: boolean) => call<{ acc: string; paused: boolean }>('/mail/pause', { method: 'POST', body: JSON.stringify({ acc, paused }) })
export const checkMail = () => call<MailStatus>('/mail/check', { method: 'POST' })
export const getRules = () => call<MailRules>('/mail/rules')
export const saveRules = (r: MailRules) => call<MailRules>('/mail/rules', { method: 'POST', body: JSON.stringify(r) })
export const setAutoAnalyse = (auto: boolean) => call<{ auto: boolean }>('/mail/prefs', { method: 'POST', body: JSON.stringify({ auto }) })
export interface MailAttachment { index: number; name: string; type: string; size: number }
export type MailRead = MailMsg & { text: string; html?: string; attachments?: MailAttachment[] }

/**
 * V0.41 : hors ligne sans faille. Les derniers e-mails lus (et les premiers à traiter, lus d'avance) restent
 * lisibles sans réseau ; une action faite hors réseau attend dans l'app et part dès que le réseau revient.
 */
const READ_CACHE = 'mailRead'
const READ_KEEP = 40
const HTML_KEEP = 80_000
export const PREFETCH = 3
type ReadCache = Array<{ id: string; at: string; r: MailRead }>
/** Garde les `READ_KEEP` lectures les plus récentes ; la version d'origine trop lourde n'est pas gardée. */
export function keepRead(cache: ReadCache, r: MailRead, at = new Date().toISOString()): ReadCache {
  const slim = r.html && r.html.length > HTML_KEEP ? { ...r, html: undefined } : r
  return [{ id: r.id, at, r: slim }, ...cache.filter((c) => c.id !== r.id)].slice(0, READ_KEEP)
}
const readCache = async () => (await getMeta<ReadCache>(READ_CACHE).catch(() => undefined)) ?? []
export const cachedRead = async (id: string) => (await readCache()).find((c) => c.id === id)?.r
/** Fetch refusé sans réponse (pas de réseau, serveur injoignable) : pas une erreur du serveur. */
export const isNetworkError = (e: unknown) => e instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)

export async function readMail(id: string, soft = false): Promise<MailRead & { offline?: boolean }> {
  try {
    const r = await call<MailRead>('/mail/read', { method: 'POST', body: JSON.stringify(soft ? { id, soft: true } : { id }) })
    await setMeta(READ_CACHE, keepRead(await readCache(), r)).catch(() => {})
    return r
  } catch (e) {
    const kept = isNetworkError(e) ? await cachedRead(id) : undefined
    if (kept) return { ...kept, offline: true }
    throw isNetworkError(e) ? new Error('Hors ligne : ce message n’a pas encore été lu sur cet iPhone') : e
  }
}

/** Lit d'avance les premiers messages à traiter (une fois chacun), pour les ouvrir sans réseau. */
export async function prefetchMail(list: MailList): Promise<number> {
  const have = new Set((await readCache()).map((c) => c.id))
  const next = list.messages.filter((m) => !have.has(m.id)).slice(0, PREFETCH)
  let n = 0
  for (const m of next) {
    // V0.43.1 : lecture d'avance « douce » : La Poste n'est jamais contactée pour ça (seulement ce que le serveur a déjà)
    try { await readMail(m.id, true); n++ } catch (e) { if (isNetworkError(e)) break }
  }
  return n
}

interface QueuedAct { ids: string[]; action: MailAction; target?: string; at: string }
const ACT_QUEUE = 'mailActQueue'
export const queuedActs = async () => (await getMeta<QueuedAct[]>(ACT_QUEUE).catch(() => undefined)) ?? []
/** Les messages qui attendent une action : la liste connue hors réseau les cache déjà. */
export const queuedIds = async () => new Set((await queuedActs()).flatMap((q) => q.ids))
export const withoutQueued = (list: MailList, ids: Set<string>): MailList => (ids.size ? { ...list, messages: list.messages.filter((m) => !ids.has(m.id)) } : list)
export const googleConnect = (hint?: string, drive = false) => call<{ url: string }>('/mail/google/start', { method: 'POST', body: JSON.stringify({ hint, ...(drive ? { drive: true } : {}) }) })
/** V0.37.1 : dossiers de la boîte et correspondance avec les actions du Cockpit. */
/** V0.38 : `aside` = dossier « À lire » de la boîte (vide : le tri reste dans le Cockpit). */
export type FolderKind = 'junk' | 'trash' | 'archive' | 'aside'
export type FolderMap = Record<FolderKind, string>
export interface BoxFolders { acc: string; box: string; folders: Array<{ name: string; label: string; use?: string }>; map: (Partial<FolderMap> & { at: string; asideError?: string }) | null; guess: Partial<FolderMap> }
export interface SavedFolders { acc: string; map: FolderMap; tidied?: number; tidyError?: string }
export const boxFolders = (acc: string) => call<BoxFolders>('/mail/folders', { method: 'POST', body: JSON.stringify({ acc }) })
/** `createAside` : le Worker crée « À lire » dans la boîte ; ce qui est déjà mis de côté y part tout de suite. */
export const saveBoxFolders = (acc: string, map: FolderMap, createAside = false) => call<SavedFolders>('/mail/folders/save', { method: 'POST', body: JSON.stringify({ acc, map, createAside }) })
/** Une action a échoué faute de dossier : l'app propose l'écran de correspondance. */
export const needsFolderMap = (error: string) => /Dossiers de la boîte/.test(error)
export const driveRemove = () => call<{ ok: boolean }>('/mail/drive/remove', { method: 'POST' })
export const googleRemove = (user: string) => call<{ ok: boolean }>('/mail/google/remove', { method: 'POST', body: JSON.stringify({ user }) })

/** Liste d'une vue (V0.32 : d'une seule boîte si `acc`) ; la dernière réponse est gardée pour l'afficher hors réseau. */
export async function listMail(view: MailView = 'todo', acc = ''): Promise<MailList> {
  const r = await call<MailList>(`/mail/list?view=${view}${acc ? `&acc=${encodeURIComponent(acc)}` : ''}`)
  await setMeta(`mailList:${view}${acc ? `:${acc}` : ''}`, r)
  return r
}
export const cachedMail = (view: MailView = 'todo', acc = '') => getMeta<MailList>(`mailList:${view}${acc ? `:${acc}` : ''}`)

/** V0.34 : les derniers messages d'un expéditeur (fiche expéditeur), toutes vues confondues. */
export const senderMail = (sender: string) => call<MailList>(`/mail/list?sender=${encodeURIComponent(sender)}&limit=30`)

/** V0.34 : consigne envoyée à Jarvis avec l'e-mail pour en tirer une tâche (« payer avant le 20 »). */
export function taskConsigne(hint = ''): string {
  const h = hint.replace(/\s+/g, ' ').trim()
  return h ? `crée une tâche à partir de cet e-mail : ${h}` : 'crée une tâche à partir de cet e-mail (ce que je dois faire, avec la date limite si elle y est)'
}

/** V0.32 : tout est traité, on récupère les messages suivants plus anciens (tri local, sans IA). */
export interface OlderResult { added: number; more: boolean; boxes: Array<{ box: string; added: number; more: boolean; error?: string }> }
export const olderMail = (acc = '') => call<OlderResult>('/mail/older', { method: 'POST', body: JSON.stringify({ acc }) })

/** V0.32 : désabonnement déterministe ; `ok` = fait sans ouvrir de page, sinon `url` à ouvrir. */
export interface UnsubResult { ok: boolean; oneClick: boolean; url?: string; error?: string; sender?: string }
export const unsubscribeMail = (id: string) => call<UnsubResult>('/mail/unsubscribe', { method: 'POST', body: JSON.stringify({ id }) })

/** V0.32 : recherche dans la liste chargée (expéditeur, objet, extrait, boîte), sans accents ni majuscules. */
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
export function matchMail(m: MailMsg, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = fold(`${m.from} ${m.sender} ${m.subject} ${m.snippet} ${m.box}`)
  return words.every((w) => hay.includes(w))
}

/** V0.32 : ce que font les balayages d'une ligne selon l'onglet (gauche, droite). */
/** V0.46.1 : message relayé par l'iPhone (La Poste) : tri grisé, il se fait dans Mail. */
export const isRelayed = (m: Pick<MailMsg, 'acc'>) => String(m.acc ?? '').startsWith('relay:')
export const SORT_ACTIONS: ReadonlySet<MailAction> = new Set<MailAction>(['trash', 'archive', 'move', 'spam'])

export function swipeActions(view: MailView): { left?: MailAction; right?: MailAction } {
  if (view === 'todo') return { left: 'archive', right: 'toRead' }
  if (view === 'aside') return { left: 'archive', right: 'toInbox' }
  if (view === 'important') return { left: 'archive' }
  return {}
}

/** `target` : la date de retour (ISO) pour « snooze », la consigne pour « analyse » (V0.34), le dossier pour « move ». */
const sendAct = (ids: string[], action: MailAction, target?: string) =>
  call<ActResult>('/mail/act', { method: 'POST', body: JSON.stringify({ ids, action, ...(target ? (action === 'snooze' || action === 'wait' ? { until: target } : { folder: target }) : {}) }) })

/** V0.41 : sans réseau, l'action est gardée (`queued`) et rejouée par `flushMailQueue` au retour du réseau. */
export async function actMail(ids: string[], action: MailAction, target?: string): Promise<ActResult & { queued?: boolean }> {
  try { return await sendAct(ids, action, target) } catch (e) {
    if (!isNetworkError(e)) throw e
    await setMeta(ACT_QUEUE, [...(await queuedActs()), { ids, action, ...(target ? { target } : {}), at: new Date().toISOString() }])
    return { done: [], failed: [], queued: true }
  }
}

type Flushed = { sent: number; failed: number; left: number }
let flushing: Promise<Flushed> | null = null
/** Rejoue les actions gardées, dans l'ordre ; s'arrête au premier échec réseau (le reste attend). Un seul envoi à la fois. */
export function flushMailQueue(): Promise<Flushed> {
  flushing ??= replayQueue().finally(() => { flushing = null })
  return flushing
}
async function replayQueue(): Promise<Flushed> {
  const q = await queuedActs()
  let i = 0, failed = 0
  for (; i < q.length; i++) {
    try { failed += (await sendAct(q[i].ids, q[i].action, q[i].target)).failed.length } catch (e) {
      if (isNetworkError(e)) break
      failed += q[i].ids.length
    }
  }
  if (i) await setMeta(ACT_QUEUE, q.slice(i))
  return { sent: i, failed, left: q.length - i }
}

/** V0.33 : choix de report d'un e-mail (GTD : on le revoit quand il redevient utile). */
/** V0.35 : « J'attends une réponse » : sans réponse à cette date, le message revient À traiter (relancer). */
export function waitChoices(now: Date = new Date()): Array<{ label: string; until: string }> {
  const at = (days: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d.toISOString() }
  return [{ label: 'Dans 2 jours', until: at(2) }, { label: 'Dans 4 jours', until: at(4) }, { label: 'Dans une semaine', until: at(7) }, { label: 'Dans 2 semaines', until: at(14) }]
}

export function snoozeChoices(now: Date = new Date()): Array<{ label: string; until: string }> {
  const at = (days: number, hour: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d }
  const out: Array<{ label: string; d: Date }> = []
  if (now.getHours() < 17) out.push({ label: 'Ce soir', d: at(0, 18) })
  out.push({ label: 'Demain matin', d: at(1, 8) })
  const toMonday = ((8 - now.getDay()) % 7) || 7
  if (toMonday > 1) out.push({ label: 'Lundi', d: at(toMonday, 8) })
  if (now.getDay() >= 1 && now.getDay() <= 4) out.push({ label: 'Ce week-end', d: at(6 - now.getDay(), 9) })
  out.push({ label: 'Dans une semaine', d: at(7, 8) })
  return out.map((x) => ({ label: x.label, until: x.d.toISOString() }))
}
export const actSender = (sender: string, action: 'trash' | 'archive' | 'seen' | 'keep' | 'spam', rule?: RuleKind) => call<ActResult & { rule: RuleKind | null }>('/mail/sender', { method: 'POST', body: JSON.stringify({ sender, action, ...(rule ? { rule } : {}) }) })

/** Ajoute un motif à une règle (et le retire des deux autres) ; renvoie les règles enregistrées. */
export async function addRule(kind: RuleKind, pattern: string): Promise<MailRules> {
  const p = pattern.trim()
  const r = await getRules()
  const next: MailRules = { important: r.important.filter((x) => x !== p), aside: r.aside.filter((x) => x !== p), ignore: r.ignore.filter((x) => x !== p) }
  next[kind] = [...next[kind], p]
  return saveRules(next)
}

const hm = (iso: string, now: Date) => {
  const d = new Date(iso)
  const min = Math.round((now.getTime() - d.getTime()) / 60000)
  if (min < 1) return 'à l’instant'
  if (min < 60) return `il y a ${min} min`
  return d.toDateString() === now.toDateString() ? `à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
}

/** V0.43 : une heure à venir : « à 15:00 » aujourd'hui, « le 17 déc. à 15:00 » sinon. */
function whenAt(iso: string, now: Date): string {
  const d = new Date(iso)
  const t = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === now.toDateString() ? `à ${t}` : `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${t}`
}

/** Pastille, libellé court et explication de l'état d'une boîte (V0.31.1). */
export function boxHealth(b: MailBoxStatus, now = new Date()): { dot: string; tone: 'ok' | 'warn' | 'bad' | 'idle'; label: string; detail: string } {
  const state = b.state ?? (b.error ? 'service' : b.at ? 'ok' : 'unknown')
  const since = b.since ? ` depuis ${hm(b.since, now).replace(/^il y a /, '').replace(/^à /, '')}` : ''
  const lastOk = b.okAt ? ` Dernière connexion réussie ${hm(b.okAt, now)}.` : ' Jamais connectée.'
  switch (state) {
    case 'ok': return { dot: '🟢', tone: 'ok', label: `connectée${b.checkedAt ? ` · ${hm(b.checkedAt, now)}` : ''}`, detail: `${b.box} est connectée et répond.${b.checkedAt ? ` Vérifiée ${hm(b.checkedAt, now)}.` : ''}${b.at ? ` Dernière relève ${hm(b.at, now)}.` : ''}` }
    case 'auth': {
      // V0.43 : un refus peut aussi être un blocage temporaire du compte (La Poste) ; chaque essai le prolonge
      const poste = /la poste/i.test(b.box)
      const why = b.google ? 'autorisation Google retirée ou expirée' : poste ? 'compte bloqué temporairement par La Poste pour sécurité, ou mot de passe changé' : "mot de passe changé ou mot de passe d'app révoqué"
      const next = b.retryAt && new Date(b.retryAt) > now ? `Pour ne pas prolonger un blocage, le Cockpit ne réessaie pas seul avant ${whenAt(b.retryAt, now)}. ` : b.held ? 'Le Cockpit ne réessaie plus seul : il repart dès que le secret change, ou avec « Réessayer ». ' : ''
      // V0.44.2 : si Mail sur l'iPhone marche encore, le mot de passe est bon : La Poste refuse les adresses des serveurs
      // (centres de données, comme un VPN), pas ton compte. Le Cockpit ne réessaie plus du tout seul.
      const fix = b.google ? 'Reconnecte le compte dans ⚙︎.' : poste ? 'Si Mail sur l’iPhone reçoit toujours tes e-mails La Poste, ton mot de passe est bon : La Poste refuse les connexions venant des serveurs du Cockpit (comme un VPN). Le Cockpit ne réessaie plus seul ; « Réessayer » est possible une fois par heure. Si La Poste t’affiche « compte temporairement bloqué » : change le mot de passe sur laposte.net, puis mets-le dans le secret Cloudflare de la boîte.' : 'Remplace le secret dans Cloudflare.'
      return { dot: '🔴', tone: 'bad', label: `accès refusé${since}`, detail: `${b.box} refuse la connexion (${why}). ${next}${fix}${lastOk} Détail : ${b.error ?? ''}` }
    }
    case 'paused': return { dot: '⏸️', tone: 'idle', label: 'en pause', detail: `${b.box} est en pause : le Cockpit ne s'y connecte plus du tout (ni relève, ni vérification).${lastOk}` }
    case 'service': return { dot: '🟠', tone: 'warn', label: `service indisponible${since}`, detail: `${b.box} ne répond pas : panne du fournisseur ou du réseau, rien à faire de ton côté. ${b.retryAt && new Date(b.retryAt) > now ? `Nouvel essai automatique ${whenAt(b.retryAt, now)} (les essais s'espacent pour ménager la boîte).` : 'Nouvel essai à la prochaine relève.'}${lastOk} Détail : ${b.error ?? ''}` }
    case 'config': return { dot: '⚪️', tone: 'bad', label: 'réglage manquant', detail: `${b.box} : ${b.error ?? 'réglage manquant'}` }
    default: return { dot: '⚪️', tone: 'idle', label: 'pas encore vérifiée', detail: `${b.box} n'a pas encore été vérifiée : touche Vérifier.` }
  }
}

/**
 * V0.31.1 : range une pièce jointe d'e-mail (billet, facture, confirmation) dans le Cockpit.
 * V0.64 : il devient un document (nom clair, projet, et l'e-mail d'origine sur sa fiche), jamais une note d'une phrase ;
 * V0.65 : une image aussi. `made` : le titre de l'événement ou de la tâche que Jarvis en a tiré ; `about` : son horaire.
 */
export async function fileMailAttachment(msg: Pick<MailMsg, 'id' | 'subject' | 'from' | 'at'>, att: MailAttachment, projectId?: string, opts: { publish?: boolean; made?: string; about?: DocDate } = {}): Promise<{ noteId: string; attachmentId?: string; url?: string; /** Rangé dans Documents (sinon : une note porte le fichier). */ doc?: boolean; project?: { id: string; name: string }; undo?: Undo }> {
  const r = await call<{ name: string; type: string; data: string; url?: string }>('/mail/attachment', { method: 'POST', body: JSON.stringify({ id: msg.id, index: att.index, ...(opts.publish ? { publish: true } : {}) }) })
  const bin = atob(r.data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const { importDocPdf, isImageFile } = await import('./docPdf')
  const pdf = /pdf/i.test(r.type) || /\.pdf$/i.test(r.name)
  const image = !pdf && isImageFile({ type: r.type }, r.name)
  if (!pdf && !image) {
    // Un autre fichier (tableur, texte) ne se lit pas dans l'app : une note le porte
    const { currentDb, saveNote } = await import('./actions')
    const id = uid()
    await currentDb().attachments.add({ id, blob: new Blob([bytes], { type: r.type || 'application/octet-stream' }), mime: r.type || 'application/octet-stream', bytes: bytes.length, name: r.name, createdAt: nowIso() })
    const day = new Date(msg.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
    const note = await saveNote({ title: `📎 ${msg.subject || r.name}`.slice(0, 120), body: `Pièce jointe « ${r.name} » de l’e-mail de ${senderName(msg.from)} du ${day}.`, attachmentIds: [id], ...(projectId ? { projectId } : {}) })
    return { noteId: note.id, attachmentId: id, ...(r.url ? { url: r.url } : {}) }
  }
  const blob = new Blob([bytes], { type: image ? (r.type || 'image/jpeg') : 'application/pdf' })
  // Son texte entre dans la recherche et dans ce que Jarvis sait (au mieux : un PDF illisible reste joint)
  const text = image ? undefined : await import('../lib/pdf').then((m) => m.pdfToText(blob)).catch(() => '')
  const { isForward } = await import('./docFiling')
  // Transféré par toi : l'expéditeur est toi, il ne dit rien
  const from = isForward(msg.subject) ? '' : senderName(msg.from)
  const d = await importDocPdf(blob, r.name, text, { ...(projectId ? { projectId } : {}), ...(opts.about ? { about: opts.about } : {}), mail: { subject: msg.subject || r.name, at: msg.at, ...(from ? { from } : {}), ...(opts.made ? { made: opts.made } : {}) } })
  return { noteId: d.noteId!, attachmentId: d.docId!, doc: true, ...(d.project ? { project: d.project } : {}), ...(d.undo ? { undo: d.undo } : {}), ...(r.url ? { url: r.url } : {}) }
}

// ─── V0.31.2 : apprendre à Jarvis, règles suggérées ─────────────────────────

export interface MailLesson { from: string; sender: string; subject: string; verdict: 'toRead' | 'toInbox' | 'spam' | 'nothing' }
export interface MailGuide { text: string; lessons: MailLesson[] }
export interface RuleSuggestion { sender: string; name: string; kind: RuleKind; n: number }
/** Une boîte plus ancienne (sans ces routes) répond sans les champs : on garde des listes vides. */
const asGuide = (g: Partial<MailGuide>): MailGuide => ({ text: g.text ?? '', lessons: g.lessons ?? [] })
export const getMailGuide = async () => asGuide(await call<Partial<MailGuide>>('/mail/guide'))
export const saveMailGuide = async (text: string, forget = false) =>
  asGuide(await call<Partial<MailGuide>>('/mail/guide', { method: 'POST', body: JSON.stringify({ text, ...(forget ? { forget: true } : {}) }) }))
export const ruleSuggestions = async (): Promise<RuleSuggestion[]> => (await call<{ suggestions?: RuleSuggestion[] }>('/mail/suggest')).suggestions ?? []
