/**
 * E-mails (V0.31) : le Cockpit pilote tes boîtes à travers la boîte aux lettres (worker/mailcenter.js).
 * - Chaque message relevé est indexé (expéditeur, objet, extrait, famille) : tu le vois, tu décides.
 * - Actions dans la boîte : corbeille, archive, ranger dans un dossier, marquer lu. Rien n'est effacé pour de bon.
 * - Analyse IA : les messages « pour Jarvis » (automatique, réglable) et ceux que tu envoies toi-même.
 * - Tes règles (toujours pour Jarvis, toujours de côté, ignorer) s'appliquent avant toute IA.
 */
import { getMeta, setMeta } from './actions'
import { getSyncConfig } from '../bridge/mailbox'

export const MAIL_PREFIX = 'Jarvis trie cet e-mail\n---\n'

export interface MailRules { important: string[]; aside: string[]; ignore: string[] }
export type RuleKind = keyof MailRules
export interface MailBoxStatus { key: string; box: string; user?: string; google?: boolean; at?: string; read: number; kept: number; aside: number; error?: string }
export interface MailStatus { configured: boolean; google?: boolean; auto?: boolean; at?: string; read?: number; kept?: number; aside?: number; boxes?: MailBoxStatus[]; error?: string }

export type MailView = 'todo' | 'important' | 'aside' | 'done'
export type MailCat = 'action' | 'personne' | 'newsletter' | 'notification'
export type MailState = 'new' | 'sent' | 'kept' | 'archived' | 'trashed' | 'moved' | 'ignored'
export type MailAction = 'trash' | 'archive' | 'move' | 'seen' | 'analyse' | 'keep' | 'restore'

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
}
export interface MailSender { sender: string; name: string; n: number; unsub?: string }
export interface MailList {
  messages: MailMsg[]
  counts: Record<MailView | 'all', number>
  senders: MailSender[]
  week: { received: number; important: number; analysed: number; trashed: number; archived: number }
}
export interface MailFolder { name: string; label: string }
export interface ActResult { done: string[]; failed: Array<{ id: string; error: string }> }

export const CAT_LABEL: Record<MailCat, string> = { action: 'À faire', personne: 'Personne', newsletter: 'Newsletter', notification: 'Notification' }
export const STATE_LABEL: Record<MailState, string> = { new: 'À décider', sent: 'Envoyé à Jarvis', kept: 'Gardé', archived: 'Archivé', trashed: 'Corbeille', moved: 'Rangé', ignored: 'Ignoré' }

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
  if (!cfg) throw new Error('Boîte aux lettres non configurée (Réglages › Synchro)')
  const res = await fetch(`${cfg.url}${path}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' } })
  if (!res.ok) {
    const msg = res.status === 422 ? await res.text().catch(() => '') : ''
    throw new Error(msg || (res.status === 404 ? 'Boîte aux lettres pas encore à jour (redéploie le Worker)' : `Erreur ${res.status}`))
  }
  return (await res.json()) as T
}

export const mailStatus = () => call<MailStatus>('/mail/status')
export const checkMail = () => call<MailStatus>('/mail/check', { method: 'POST' })
export const getRules = () => call<MailRules>('/mail/rules')
export const saveRules = (r: MailRules) => call<MailRules>('/mail/rules', { method: 'POST', body: JSON.stringify(r) })
export const setAutoAnalyse = (auto: boolean) => call<{ auto: boolean }>('/mail/prefs', { method: 'POST', body: JSON.stringify({ auto }) })
export const readMail = (id: string) => call<MailMsg & { text: string }>('/mail/read', { method: 'POST', body: JSON.stringify({ id }) })
export const mailFolders = (acc: string) => call<{ folders: MailFolder[] }>(`/mail/folders?acc=${encodeURIComponent(acc)}`)
export const googleConnect = (hint?: string) => call<{ url: string }>('/mail/google/start', { method: 'POST', body: JSON.stringify({ hint }) })
export const googleRemove = (user: string) => call<{ ok: boolean }>('/mail/google/remove', { method: 'POST', body: JSON.stringify({ user }) })

/** Liste d'une vue ; la dernière réponse est gardée pour l'afficher hors réseau. */
export async function listMail(view: MailView = 'todo'): Promise<MailList> {
  const r = await call<MailList>(`/mail/list?view=${view}`)
  await setMeta(`mailList:${view}`, r)
  return r
}
export const cachedMail = (view: MailView = 'todo') => getMeta<MailList>(`mailList:${view}`)

export const actMail = (ids: string[], action: MailAction, folder?: string) => call<ActResult>('/mail/act', { method: 'POST', body: JSON.stringify({ ids, action, ...(folder ? { folder } : {}) }) })
export const actSender = (sender: string, action: 'trash' | 'archive' | 'seen' | 'keep', rule?: RuleKind) => call<ActResult & { rule: RuleKind | null }>('/mail/sender', { method: 'POST', body: JSON.stringify({ sender, action, ...(rule ? { rule } : {}) }) })

/** Ajoute un motif à une règle (et le retire des deux autres) ; renvoie les règles enregistrées. */
export async function addRule(kind: RuleKind, pattern: string): Promise<MailRules> {
  const p = pattern.trim()
  const r = await getRules()
  const next: MailRules = { important: r.important.filter((x) => x !== p), aside: r.aside.filter((x) => x !== p), ignore: r.ignore.filter((x) => x !== p) }
  next[kind] = [...next[kind], p]
  return saveRules(next)
}
