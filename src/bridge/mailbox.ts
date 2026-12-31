/**
 * Synchro automatique via la « boîte aux lettres » (Worker Cloudflare, voir worker/mailbox.js).
 *
 * - À l'ouverture et toutes les 5 min : le Cockpit relève le casier « to-cockpit »
 *   (captures, cochages, ajouts déposés par les Raccourcis), importe, puis acquitte.
 * - Puis il dépose son paquet « to-reminders » (remplace le précédent) s'il a changé.
 * - En passant en arrière-plan : dernier dépôt.
 * Hors réseau, rien n'est marqué : tout repart au prochain essai.
 */
import { startOfDay } from 'date-fns'
import { currentDb, captureInbox, getMeta, setMeta } from '../domain/actions'
import { nowIso } from '../lib/ids'
import { commitExport, importFromReminders, prepareExport } from './bridgeService'
import { BRIDGE_HEADER, shortHash } from './remindersBridge'
import type { CalEvent } from '../domain/rules/dashboard'

/** Retour du script après création des événements (voir domain/calendar). */
const CALS_HEADER = 'COCKPIT-CALS/1'
/** Ancien dépôt « e-mail mis de côté » (V0.29) : depuis la V0.31, l'index des e-mails reste sur le Worker. */
const ASIDE_HEADER = 'COCKPIT-MAIL/1'

export interface SyncConfig { url: string; token: string }
export interface MailboxEntry { seq: number; at?: string; text: string; /** V0.79 : la fiche déjà préparée app fermée. */ ahead?: { tpl: string; content: string } }
export interface SyncSummary { received: number; captured: number; added: number; checked: number; pushed: boolean; movedFromCalendar?: string[] }

export function normalizeUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, '')
  if (u && !/^https?:\/\//i.test(u)) u = `https://${u}`
  return u
}

export async function getSyncConfig(): Promise<SyncConfig | null> {
  const [url, token] = await Promise.all([getMeta<string>('syncUrl'), getMeta<string>('syncToken')])
  return url && token ? { url, token } : null
}

/** Enregistre (ou efface, avec null) l'adresse et la clé. Une nouvelle adresse repart de zéro. */
export async function setMetaSync(cfg: SyncConfig | null): Promise<void> {
  await setMeta('syncUrl', cfg ? normalizeUrl(cfg.url) : '')
  await setMeta('syncToken', cfg ? cfg.token.trim() : '')
  await setMeta('mailboxPushHash', '')
  await setMeta('lastSyncError', '')
}

export const CAL_HEADER = 'COCKPIT-CAL/1'

/** Lit un dépôt d'agenda (script Cockpit Sync) : en-tête, puis le JSON des événements. */
export function parseCalendar(text: string): CalEvent[] | null {
  try {
    const rows = JSON.parse(text.slice(text.indexOf('\n') + 1)) as Array<Record<string, unknown>>
    if (!Array.isArray(rows)) return null
    return rows.filter((r) => typeof r.s === 'string' && typeof r.e === 'string' && !isNaN(Date.parse(r.s as string))).slice(0, 400).map((r) => ({
      id: String(r.id ?? `${r.t}-${r.s}`), title: String(r.t ?? 'Événement').slice(0, 120), start: new Date(r.s as string).toISOString(), end: new Date(r.e as string).toISOString(),
      ...(r.a ? { allDay: true } : {}), ...(r.c ? { calendar: String(r.c).slice(0, 60) } : {}), ...(r.l ? { location: String(r.l).slice(0, 80) } : {}), ...(r.n ? { notes: String(r.n).slice(0, 400) } : {}),
    }))
  } catch { return null }
}

/** Sépare les dépôts : paquets COCKPIT/1 (fusionnés en un seul), copies de l'agenda (de la plus ancienne à la plus récente) et captures en texte libre (une par dépôt). */
export function splitEntries(entries: MailboxEntry[], now: Date = new Date()): { packet?: string; plain: Array<{ externalId: string; text: string; at?: string }>; calendars: Array<{ text: string; at?: string }>; calBack: string[] } {
  const lines: string[] = []
  const plain: Array<{ externalId: string; text: string; at?: string }> = []
  const calBack: string[] = []
  const calendars: Array<{ text: string; at?: string }> = []
  for (const e of entries) {
    const t = e.text.trim()
    if (!t) continue
    // V1.04 : l'heure du dépôt suit ce qu'il porte. Une case cochée ou une phrase dite hier soir compte pour hier soir
    const at = e.at && Date.parse(e.at) < now.getTime() ? { at: new Date(e.at).toISOString() } : {}
    if (t.startsWith(CAL_HEADER)) calendars.push({ text: t, ...at })
    else if (t.startsWith(CALS_HEADER)) calBack.push(t)
    else if (t.startsWith(ASIDE_HEADER)) continue
    else if (t.startsWith(BRIDGE_HEADER)) lines.push(...(at.at || lines.some((l) => l.startsWith('#at ')) ? [`#at ${at.at ?? ''}`] : []), ...t.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith(BRIDGE_HEADER)))
    else plain.push({ externalId: `ccin:mb${e.seq}`, text: t, ...at })
  }
  return { packet: lines.length ? [`${BRIDGE_HEADER} TO_COCKPIT`, ...lines].join('\n') : undefined, plain, calendars, calBack }
}

/** Empreinte d'un paquet sans sa ligne d'en-tête horodatée. */
export function packetFingerprint(text: string): string {
  return shortHash(text.split('\n').slice(1).join('\n'))
}

async function call(cfg: SyncConfig, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(cfg.url + path, {
    ...init,
    cache: 'no-store',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'text/plain; charset=utf-8' },
  })
  if (!res.ok) throw new Error(res.status === 401 ? 'Clé refusée par la boîte aux lettres' : `Boîte aux lettres : erreur ${res.status}`)
  return res
}

/** Vérifie l'adresse et la clé (utilisé par Réglages › Synchro). */
export async function testSync(cfg: SyncConfig): Promise<void> {
  const health = await fetch(`${cfg.url}/health`, { cache: 'no-store' }).catch(() => null)
  if (!health?.ok) throw new Error('Adresse injoignable')
  await call(cfg, '/box/to-cockpit?format=json')
}

export async function pullInbox(cfg: SyncConfig): Promise<Omit<SyncSummary, 'pushed'>> {
  const res = await call(cfg, '/box/to-cockpit?format=json')
  const { cursor, entries } = (await res.json()) as { cursor: number; entries?: MailboxEntry[] }
  // V0.36 : une réponse d'une autre forme (Worker ancien, proxy) donne un message clair, pas une erreur JavaScript
  if (!Array.isArray(entries)) throw new Error('Réponse inattendue de la boîte aux lettres : redéploie le Worker')
  const out: Omit<SyncSummary, 'pushed'> = { received: entries.length, captured: 0, added: 0, checked: 0 }
  if (!entries.length) return out
  const { packet, plain, calendars, calBack } = splitEntries(entries)
  // Retour du script (V0.13) : calendriers modifiables, événements créés ou en erreur
  if (calBack.length) {
    const { applyCalendarBack } = await import('../domain/calendar')
    for (const t of calBack) await applyCalendarBack(t)
  }
  const copies = calendars.flatMap((c) => { const events = parseCalendar(c.text); return events ? [{ events, morning: startOfDay(c.at ? new Date(c.at) : new Date()) }] : [] })
  const latest = copies.at(-1)?.events
  if (latest) {
    const { getDrafts, taskEventIds, pullTaskMoves } = await import('../domain/calendar')
    // V0.21 : un créneau de tâche déplacé dans le Calendrier déplace la tâche
    const moved = await pullTaskMoves(latest).catch(() => [] as string[])
    if (moved.length) out.movedFromCalendar = moved
    // V0.73 : une visite déplacée dans le calendrier « Voyage » : le programme suit
    await import('../domain/tripMirror').then((m) => m.pullMomentMoves(latest)).catch(() => [])
    // Les créneaux des tâches (V0.15) ne comptent pas comme des événements : la tâche est déjà là
    const mine = taskEventIds(await getDrafts())
    // V0.50 : les rendez-vous finis sont gardés (journal de vie, « quand suis-je allé chez… »), sans limite depuis la V1.04.
    // Chaque copie part du matin où elle a été faite : ce qui était fini avant n'y est plus, ce qui a disparu après a été annulé.
    // Celles du milieu comptent aussi : un rendez-vous ajouté puis passé entre deux ouvertures de l'app n'est que là
    let events = ((await currentDb().meta.get('calendar'))?.value as { events?: CalEvent[] } | undefined)?.events ?? []
    const over: CalEvent[] = []
    for (const c of copies) {
      over.push(...events.filter((e) => new Date(e.end) <= c.morning))
      events = c.events.filter((e) => !mine.has(e.id))
    }
    const { keepPast } = await import('../domain/life/pastStore')
    await keepPast([...over, ...events])
    await setMeta('calendar', { at: nowIso(), events })
  }
  if (packet) {
    const r = await importFromReminders(packet)
    out.captured += r.captured
    out.added += r.added
    out.checked += r.completeTasks.length + r.sessions.length + r.checkItems.length
  }
  if (plain.length) {
    const known = new Set((await currentDb().inbox.toArray()).map((i) => i.externalId).filter(Boolean))
    for (const p of plain) {
      if (known.has(p.externalId)) continue
      const id = await captureInbox({ kind: 'text', text: p.text, source: 'reminders', externalId: p.externalId, ...(p.at ? { createdAt: p.at } : {}) })
      const ahead = entries.find((e) => `ccin:mb${e.seq}` === p.externalId)?.ahead
      if (ahead?.content) await import('../domain/jarvis/workfile').then((w) => w.keepAhead(id, ahead)).catch(() => null)
      out.captured++
    }
  }
  await call(cfg, `/box/to-cockpit/ack?upto=${cursor}`, { method: 'POST' })
  return out
}

export async function pushOutbox(cfg: SyncConfig, opts: { keepalive?: boolean } = {}): Promise<boolean> {
  const prep = await prepareExport()
  const fp = packetFingerprint(prep.text)
  if (fp === (await getMeta<string>('mailboxPushHash'))) return false
  await call(cfg, '/box/to-reminders?replace=1', { method: 'POST', body: prep.text, keepalive: opts.keepalive })
  await commitExport(prep)
  await setMeta('mailboxPushHash', fp)
  return true
}

let running: Promise<SyncSummary | null> | null = null

/** V0.79 : relève le compte rendu du travail app fermée, puis dépose le dossier à jour. */
export async function syncWork(cfg: SyncConfig): Promise<void> {
  const [W, T] = await Promise.all([import('../domain/jarvis/workfile'), import('../domain/jarvis/tomorrow')])
  await W.pullWork(cfg).catch(() => null)
  await T.refreshPrepWeather().catch(() => null)
  await W.sendWorkFile(cfg).catch(() => null)
}

/** Relève puis dépose. Ne lance jamais deux synchros en même temps ; n'échoue jamais bruyamment. */
export function syncNow(): Promise<SyncSummary | null> {
  if (running) return running
  running = (async () => {
    const cfg = await getSyncConfig()
    if (!cfg || !navigator.onLine) return null
    try {
      const pulled = await pullInbox(cfg)
      await import('../domain/focus').then((f) => f.pullFocus(cfg)).catch(() => null)
      const pushed = await pushOutbox(cfg)
      await import('../domain/calendar').then((c) => c.pushCalendarOut(cfg)).catch(() => false)
      await import('./widget').then((w) => w.pushWidget(cfg)).catch(() => false)
      // V0.23 : notifications iPhone des 36 prochaines heures (si activées)
      await import('../domain/push').then((p) => p.schedulePushes(cfg)).catch(() => null)
      // V0.79 : ce que Jarvis a fait app fermée, puis son dossier de travail remis à jour
      await syncWork(cfg)
      const summary = { ...pulled, pushed }
      await setMeta('lastSyncAt', nowIso())
      await setMeta('lastSyncError', '')
      if (pulled.received || pushed) await setMeta('lastSyncSummary', describe(summary))
      return summary
    } catch (e) {
      await setMeta('lastSyncError', e instanceof Error ? e.message : String(e))
      return null
    }
  })().finally(() => { running = null })
  return running
}

/** Dernier dépôt quand l'app passe en arrière-plan. */
export async function flushOnHide(): Promise<void> {
  const cfg = await getSyncConfig()
  if (!cfg || !navigator.onLine) return
  // V0.67 : les relances partent aussi. Sinon Rappels recevait la tâche muette, et Bark ne la connaissait pas encore.
  await Promise.all([
    import('../domain/push').then((p) => p.schedulePushesNow(true)).catch(() => undefined),
    running ? undefined : pushOutbox(cfg, { keepalive: true }).catch(() => undefined),
    // V0.91 : le widget aussi. Sinon une tâche cochée juste avant de quitter l'app y restait jusqu'à la prochaine ouverture.
    import('./widget').then((w) => w.pushWidget(cfg, undefined, true)).catch(() => undefined),
  ])
}

export function describe(s: SyncSummary): string {
  const parts: string[] = []
  if (s.captured) parts.push(`${s.captured} capture${s.captured > 1 ? 's' : ''}`)
  if (s.added) parts.push(`${s.added} élément${s.added > 1 ? 's' : ''} ajouté${s.added > 1 ? 's' : ''}`)
  if (s.checked) parts.push(`${s.checked} coché${s.checked > 1 ? 's' : ''}`)
  if (s.received && !parts.length) parts.push('rien de nouveau reçu')
  if (s.pushed) parts.push('Rappels mis à jour')
  return parts.join(' · ') || 'à jour'
}
