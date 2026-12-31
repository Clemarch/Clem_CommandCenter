/**
 * Notifications iPhone (V0.23). L'app installée sur l'écran d'accueil s'abonne au Web Push du Worker,
 * puis lui dépose, à chaque passage, les notifications des 36 prochaines heures :
 * briefing 1 h avant un rendez-vous, digest du matin (7h30) et du soir (19h), chevauchements (30 min avant),
 * V0.36 : fin d'un projet daté (3 jours avant, 9h) et son bilan (le lendemain de la fin, 10h).
 * Le Worker les envoie à l'heure dite, même app fermée. Rien ne part sans ton accord (permission iOS).
 */
import { addDays, addMinutes, setHours, setMinutes, startOfDay } from 'date-fns'
import { getMeta, setMeta, currentDb } from './actions'
import { entriesHere } from './entries'
import type { CalEvent } from './rules/dashboard'
import { differenceInCalendarDays } from 'date-fns'
import type { Project, Task } from '../db/types'
import type { BarkKind } from './bark'
import { debriefPrefix, isMeetingLike } from './debrief'

export interface PushItem { id: string; at: string; title: string; body: string; url?: string; /** V0.66 : genre de relance, confiée à Bark */ bark?: BarkKind; /** V0.70 : volume d'une critique, 0 à 10 */ vol?: number }
export interface PushPrefs { on: boolean; briefing: boolean; digest: boolean; conflicts: boolean; projects: boolean; /** V0.49 : compte rendu 5 min après une réunion */ debrief: boolean }
export const PUSH_DEFAULT: PushPrefs = { on: false, briefing: true, digest: true, conflicts: true, projects: true, debrief: true }
/** Fin de projet : prévenir 3 jours avant (9h), puis le bilan le lendemain de la fin (10h). */
export const PROJECT_WARN_DAYS = 3
const HORIZON_H = 36
export const MORNING = { h: 7, m: 30 }
export const EVENING = { h: 19, m: 0 }

export async function getPushPrefs(): Promise<PushPrefs> { return { ...PUSH_DEFAULT, ...((await getMeta<Partial<PushPrefs>>('pushPrefs')) ?? {}) } }
export async function setPushPrefs(p: Partial<PushPrefs>): Promise<void> { await setMeta('pushPrefs', { ...(await getPushPrefs()), ...p }); await setMeta('pushHash', '') }

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}
/** Sur iPhone, les notifications ne marchent que dans l'app ajoutée à l'écran d'accueil. */
export function isInstalled(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
}

const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`
const isMeeting = (e: CalEvent) => !e.allDay && !e.id.startsWith('deep:') && !e.id.startsWith('cctask:') && !/^🎯/.test(e.title)

/** Les notifications à venir, calculées sur l'appareil (fonction pure, testée). */
export function planPushes(input: { events: CalEvent[]; tasks: Task[]; projects?: Project[]; briefing: (ev: CalEvent, at: Date) => string; digest: (kind: 'morning' | 'evening', at: Date) => string; conflicts: (at: Date) => Array<{ taskId: string; title: string; from: Date; why: string }> }, prefs: PushPrefs, now: Date): PushItem[] {
  const until = addMinutes(now, HORIZON_H * 60)
  const out: PushItem[] = []
  if (prefs.briefing) {
    for (const ev of input.events.filter(isMeeting).sort((a, b) => a.start.localeCompare(b.start))) {
      const start = new Date(ev.start)
      const at = addMinutes(start, -60)
      if (at <= now || at > until) continue
      out.push({ id: `brief:${ev.id}@${ev.start}`, at: at.toISOString(), title: `Dans 1 h : ${ev.title}`, body: input.briefing(ev, at).slice(0, 500), url: '?jarvis=1' })
      if (out.length >= 10) break
    }
  }
  if (prefs.digest) {
    for (let d = 0; d < 2; d++) {
      const day = startOfDay(addDays(now, d))
      for (const [kind, t] of [['morning', MORNING], ['evening', EVENING]] as const) {
        const at = setMinutes(setHours(day, t.h), t.m)
        if (at <= now || at > until) continue
        out.push({ id: `digest:${kind}:${day.toDateString()}`, at: at.toISOString(), title: kind === 'morning' ? 'Ta journée' : 'Bilan du jour', body: input.digest(kind, at).slice(0, 500), url: '?jarvis=1' })
      }
    }
  }
  if (prefs.conflicts) {
    for (const c of input.conflicts(now).filter((x) => x.why !== 'passé').slice(0, 5)) {
      const at = addMinutes(c.from, -30) > now ? addMinutes(c.from, -30) : addMinutes(now, 1)
      out.push({ id: `clash:${c.taskId}@${c.from.toISOString()}`, at: at.toISOString(), title: 'Imprévu', body: `« ${c.title} » (${hm(c.from)}) tombe sur un rendez-vous. Ouvre Jarvis pour la décaler.`, url: '?jarvis=1' })
    }
  }
  if (prefs.projects) out.push(...projectPushes(input.projects ?? [], input.tasks, now, until))
  // V0.49 : 5 min après la fin d'une réunion, « dicte le compte rendu » ouvre Jarvis avec la phrase commencée
  if (prefs.debrief) {
    for (const ev of input.events.filter(isMeetingLike).sort((a, b) => a.end.localeCompare(b.end))) {
      const at = addMinutes(new Date(ev.end), 5)
      if (at <= now || at > until) continue
      out.push({ id: `cr:${ev.id}@${ev.start}`, at: at.toISOString(), title: `Compte rendu : ${ev.title}`, body: 'Dicte en vrac ce qui s’est dit : je range décisions, tâches et relances.', url: `?jarvis=1&dire=${encodeURIComponent(debriefPrefix(ev))}` })
      if (out.filter((p) => p.id.startsWith('cr:')).length >= 6) break
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

/** Alertes proactives d'un projet daté (V0.36) : la fin approche, puis le bilan. */
export function projectPushes(projects: Project[], tasks: Task[], now: Date, until: Date): PushItem[] {
  const out: PushItem[] = []
  for (const p of projects) {
    if (p.deletedAt || p.status !== 'active' || !p.targetDate) continue
    const end = startOfDay(new Date(p.targetDate))
    const own = tasks.filter((t) => t.projectId === p.id && !t.deletedAt)
    const open = own.filter((t) => t.status === 'active')
    const done = own.filter((t) => t.status === 'done').length
    const name = `${p.emoji ? `${p.emoji} ` : ''}${p.name}`
    const url = `?go=project&id=${encodeURIComponent(p.id)}`
    const list = open.slice(0, 3).map((t) => t.title).join(', ')
    const warnAt = setMinutes(setHours(addDays(end, -PROJECT_WARN_DAYS), 9), 0)
    if (warnAt > now && warnAt <= until) {
      out.push({ id: `prjEnd:${p.id}@${p.targetDate}`, at: warnAt.toISOString(), title: `${name} : fin dans ${PROJECT_WARN_DAYS} jours`, url,
        body: open.length ? `${open.length} tâche${open.length > 1 ? 's' : ''} encore ouverte${open.length > 1 ? 's' : ''} : ${list}${open.length > 3 ? '…' : ''}` : 'Tout est fait : rien à boucler.' })
    }
    const reviewAt = setMinutes(setHours(addDays(end, 1), 10), 0)
    if (reviewAt > now && reviewAt <= until && differenceInCalendarDays(reviewAt, end) === 1) {
      out.push({ id: `prjReview:${p.id}@${p.targetDate}`, at: reviewAt.toISOString(), title: `${name} est terminé : le bilan`, url,
        body: `${done} tâche${done > 1 ? 's' : ''} faite${done > 1 ? 's' : ''}${open.length ? `, ${open.length} ouverte${open.length > 1 ? 's' : ''} (${list}${open.length > 3 ? '…' : ''})` : ''}. Clos le projet ou repousse la fin.` })
    }
  }
  return out
}

let queue: Promise<unknown> = Promise.resolve()
/** Calcule et dépose les notifications au Worker si elles ont changé. Sans effet si elles sont coupées. Un dépôt à la fois : le plus récent gagne. */
export function schedulePushes(cfg: { url: string; token: string }, now?: Date, fetchImpl: typeof fetch = fetch, keepalive = false): Promise<number | null> {
  const run = queue.then(() => depositPushes(cfg, now ?? new Date(), fetchImpl, keepalive))
  queue = run.catch(() => null)
  return run
}

/** V0.67 : tâche créée, datée ou faite → le serveur le sait tout de suite. Avant, il l'apprenait à la synchro suivante, trop tard pour une relance proche. */
export async function schedulePushesNow(keepalive = false): Promise<void> {
  const { getSyncConfig } = await import('../bridge/mailbox')
  const cfg = await getSyncConfig()
  if (cfg && navigator.onLine) await schedulePushes(cfg, undefined, fetch, keepalive).catch(() => null)
}

async function depositPushes(cfg: { url: string; token: string }, now: Date, fetchImpl: typeof fetch, keepalive: boolean): Promise<number | null> {
  const prefs = await getPushPrefs()
  const B0 = await import('./bark')
  const bark = await B0.getBarkPrefs()
  const clear = await B0.barkToClear()
  if (!prefs.on && !bark.on && !clear) return null
  // V0.66 : ce qui vient de tomber reste dans l'envoi 10 min. Sinon, une synchro entre l'heure dite et le passage du
  // serveur effaçait la notification avant son départ. Le serveur ignore celles déjà parties.
  const from = addMinutes(now, -10)
  const db = currentDb()
  const { knownEvents } = await import('./calendar')
  const B = await import('./jarvis/briefing')
  const D = await import('./jarvis/digest')
  const { replanConflicts } = await import('./rules/plan')
  const { loadGraph } = await import('./network')
  const [events, tasks, notes, resolutions, entries, g, projects] = await Promise.all([knownEvents(), db.tasks.toArray(), db.notes.toArray(), db.resolutions.toArray(), entriesHere(), loadGraph(now), db.projects.toArray()])
  const web = !prefs.on ? [] : planPushes({
    events, tasks, projects,
    briefing: (ev, at) => B.buildBriefing(ev, g, { tasks, notes }, at).text,
    digest: (kind, at) => (kind === 'morning' ? D.morningDigest({ tasks, events, resolutions, entries }, at) : D.eveningDigest({ tasks, events, resolutions, entries }, at)).text.replace(/^(Bonjour|Bilan du jour)\.\s*/, ''),
    conflicts: (at) => replanConflicts(tasks, events.filter((e) => !e.id.startsWith('deep:')), at).map((m) => ({ taskId: m.taskId, title: m.title, from: m.from, why: m.why })),
  }, prefs, from)
  const items = [...web, ...(bark.on ? B0.planBark(tasks, projects, from, bark.crit) : [])]
  const hash = JSON.stringify(items)
  if (!clear && hash === (await getMeta<string>('pushHash'))) return items.length
  const body = JSON.stringify({ items, ...(bark.on || clear ? {} : { keepBark: true }) })
  // `keepalive` (app qui se ferme) : 64 Ko au plus pour tous les envois, partagés avec le paquet de Rappels
  const res = await fetchImpl(`${cfg.url}/push/schedule`, { method: 'POST', keepalive: keepalive && body.length < 30_000, signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body })
  if (!res.ok) throw new Error(`Notifications : erreur ${res.status}`)
  // Clé Bark retirée de Cloudflare : Rappels se remet à sonner
  const ack = (await res.json().catch(() => null)) as { bark?: boolean } | null
  if (bark.on && ack?.bark === false) { await B0.setBarkPrefs({ on: false }); return items.length }
  if (clear) await setMeta('barkCleared', true)
  await setMeta('pushHash', hash)
  return items.length
}

/** Demande la permission iOS, abonne l'iPhone, envoie une notification d'essai. */
export async function enablePush(cfg: { url: string; token: string }): Promise<{ ok: boolean; message: string }> {
  if (!pushSupported()) return { ok: false, message: 'Notifications indisponibles ici. Sur iPhone : ouvre le Cockpit depuis l’écran d’accueil (Partager › Sur l’écran d’accueil), iOS 16.4 ou plus.' }
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return { ok: false, message: 'Permission refusée. Réglages iOS › Notifications › Cockpit pour l’autoriser.' }
  const head = { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }
  const keyRes = await fetch(`${cfg.url}/push/key`, { headers: head })
  if (!keyRes.ok) return { ok: false, message: keyRes.status === 404 ? 'Worker trop ancien : redéploie-le (V0.23)' : `Worker : erreur ${keyRes.status}` }
  const { key } = (await keyRes.json()) as { key: string }
  const reg = await navigator.serviceWorker.ready
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4)), (c) => c.charCodeAt(0))
  const old = await reg.pushManager.getSubscription()
  const sub = old ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw })
  const r = await fetch(`${cfg.url}/push/subscribe`, { method: 'POST', headers: head, body: JSON.stringify({ subscription: sub.toJSON(), origin: location.origin + location.pathname.replace(/[^/]*$/, '') }) })
  if (!r.ok) return { ok: false, message: `Abonnement refusé (${r.status})` }
  await setPushPrefs({ on: true })
  await fetch(`${cfg.url}/push/test`, { method: 'POST', headers: head, body: '{}' }).catch(() => null)
  const n = await schedulePushes(cfg).catch(() => null)
  return { ok: true, message: `Notifications activées${n ? ` · ${n} prévue(s) dans les 36 h` : ''}` }
}

export async function disablePush(cfg: { url: string; token: string } | null): Promise<void> {
  await setPushPrefs({ on: false })
  if (!cfg || !pushSupported()) return
  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.getSubscription()
  if (sub) {
    await fetch(`${cfg.url}/push/subscribe`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), remove: true }) }).catch(() => null)
    await sub.unsubscribe().catch(() => false)
  }
  await fetch(`${cfg.url}/push/schedule`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [] }) }).catch(() => null)
  await schedulePushes(cfg).catch(() => null) // les relances de Bark restent
}
