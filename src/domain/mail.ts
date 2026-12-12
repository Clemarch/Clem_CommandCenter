/**
 * Courrier (V0.29) : les e-mails relevés par la boîte aux lettres.
 * - « Pour Jarvis » : arrivés dans l'Inbox comme un partage, compris par l'IA ;
 * - « De côté » : newsletters, notifications, pubs gardées sans IA (en-tête + extrait), à analyser à la demande ;
 * - tes règles (toujours important, toujours de côté, ignorer) appliquées par la boîte aux lettres avant toute IA.
 */
import { captureInbox, getMeta, setMeta } from './actions'
import { getSyncConfig } from '../bridge/mailbox'

export const ASIDE_HEADER = 'COCKPIT-MAIL/1'
export const MAIL_PREFIX = 'Jarvis trie cet e-mail\n---\n'
const ASIDE_MAX = 300

export interface AsideMail { id: string; box?: string; from: string; subject: string; date?: string; snippet: string; at: string }
export interface MailRules { important: string[]; aside: string[]; ignore: string[] }
export type RuleKind = keyof MailRules
export interface MailBoxStatus { box: string; user?: string; at?: string; read: number; kept: number; aside: number; error?: string }
export interface MailStatus { configured: boolean; at?: string; read?: number; kept?: number; aside?: number; boxes?: MailBoxStatus[]; error?: string }

/** Lit un dépôt « de côté » de la boîte aux lettres. */
export function parseAside(text: string, at = new Date().toISOString()): AsideMail | null {
  try {
    const o = JSON.parse(text.slice(text.indexOf('\n') + 1)) as Record<string, unknown>
    const s = (v: unknown, n: number) => String(v ?? '').slice(0, n)
    if (!o.subject && !o.from) return null
    return { id: s(o.id, 80) || `${s(o.from, 40)}|${s(o.subject, 40)}|${s(o.date, 40)}`, ...(o.box ? { box: s(o.box, 30) } : {}), from: s(o.from, 200), subject: s(o.subject, 200), ...(o.date ? { date: s(o.date, 60) } : {}), snippet: s(o.snippet, 400), at }
  } catch { return null }
}

export async function getAside(): Promise<AsideMail[]> {
  return (await getMeta<AsideMail[]>('mailAside')) ?? []
}

/** Ajoute les messages mis de côté (sans doublon, les plus récents d'abord, 300 au plus). */
export async function addAside(mails: AsideMail[]): Promise<number> {
  if (!mails.length) return 0
  const all = await getAside()
  const known = new Set(all.map((m) => m.id))
  const fresh = mails.filter((m) => !known.has(m.id))
  await setMeta('mailAside', [...fresh.reverse(), ...all].slice(0, ASIDE_MAX))
  return fresh.length
}

export async function removeAside(id: string): Promise<AsideMail | undefined> {
  const all = await getAside()
  const m = all.find((x) => x.id === id)
  await setMeta('mailAside', all.filter((x) => x.id !== id))
  return m
}

/** « Analyser quand même » : le message part vers Jarvis comme un e-mail important (une seule fois). */
export async function analyseAside(id: string): Promise<string | null> {
  const m = await removeAside(id)
  if (!m) return null
  const head = [`E-mail reçu${m.date ? ` le ${m.date}` : ''}${m.box ? ` (${m.box})` : ''}`, `De : ${m.from}`, `Objet : ${m.subject}`].join('\n')
  return captureInbox({ kind: 'text', text: `${MAIL_PREFIX}${head}\n\n${m.snippet}`, source: 'reminders', externalId: `mail:${m.id}` })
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
  return {
    from: body.match(/^De : (.*)$/m)?.[1] ?? '',
    subject: body.match(/^Objet : (.*)$/m)?.[1] ?? '',
    ...(body.match(/^E-mail reçu[^\n]*\(([^)]+)\)$/m) ? { box: body.match(/^E-mail reçu[^\n]*\(([^)]+)\)$/m)![1] } : {}),
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getSyncConfig()
  if (!cfg) throw new Error('Boîte aux lettres non configurée (Réglages › Synchro)')
  const res = await fetch(`${cfg.url}${path}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' } })
  if (!res.ok) throw new Error(res.status === 404 ? 'Boîte aux lettres pas encore à jour (redéploie le Worker)' : `Erreur ${res.status}`)
  return (await res.json()) as T
}

export const mailStatus = () => call<MailStatus>('/mail/status')
export const checkMail = () => call<MailStatus>('/mail/check', { method: 'POST' })
export const getRules = () => call<MailRules>('/mail/rules')
export const saveRules = (r: MailRules) => call<MailRules>('/mail/rules', { method: 'POST', body: JSON.stringify(r) })

/** Ajoute un motif à une règle (et le retire des deux autres) ; renvoie les règles enregistrées. */
export async function addRule(kind: RuleKind, pattern: string): Promise<MailRules> {
  const p = pattern.trim()
  const r = await getRules()
  const next: MailRules = { important: r.important.filter((x) => x !== p), aside: r.aside.filter((x) => x !== p), ignore: r.ignore.filter((x) => x !== p) }
  next[kind] = [...next[kind], p]
  return saveRules(next)
}
