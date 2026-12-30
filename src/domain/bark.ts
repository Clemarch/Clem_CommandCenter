/**
 * Relances par Bark (V0.66) : l'app gratuite Bark sait sonner en silencieux et traverser les modes Concentration,
 * ce qu'une app web ne peut pas faire. Le Cockpit calcule les relances, le Worker les confie à Bark à l'heure dite.
 * Rappels garde la liste ; depuis la V0.70, seules les alarmes y sonnent encore (elles servent aussi à l'app Horloge).
 * V0.83 : un choix, pas une obligation. Bark coupé, Rappels fait tout sonner, même sans réseau (`REMINDER_HOURS`).
 */
import { relDay } from '../lib/format'
import { limitAlertsAhead } from './rules/limit'
import { addDays, addMinutes, startOfDay } from 'date-fns'
import type { Project, Task } from '../db/types'
import { selectForExport } from '../bridge/remindersBridge'
import { getMeta, setMeta } from './actions'
import { isCritical, isImportant, isUrgent } from './rules/matrix'
import type { PushItem } from './push'

/** Mêmes noms que dans worker/bark.js et public/notif/. */
export type BarkKind = 'critique' | 'alarme' | 'urgente' | 'importante' | 'attente' | 'rappel' | 'fil'
export const BARK_LABELS: Record<BarkKind, { label: string; hint: string }> = {
  critique: { label: 'Critique', hint: 'sonne même en silencieux' },
  alarme: { label: 'Alarme', hint: 'sonne même en silencieux' },
  urgente: { label: 'Urgente', hint: 'traverse les modes Concentration, son appuyé' },
  importante: { label: 'Importante', hint: 'traverse les modes Concentration' },
  attente: { label: 'En attente', hint: 'quelqu’un à relancer' },
  rappel: { label: 'Rappel', hint: 'tâche datée, sans enjeu' },
  fil: { label: 'Fil continu', hint: 'un fil à reprendre' },
}

/** V0.70 : volume de ce qui sonne en silencieux (critiques, et alarmes depuis la V0.83). « Coupé » : elle s'affiche partout, même en Ne pas déranger, mais sans son. */
export type CritSound = 'fort' | 'doux' | 'coupe'
export const CRIT_VOLUME: Record<CritSound, number> = { fort: 4, doux: 2, coupe: 0 }
/** `mute` : Rappels ne sonne plus pour ce que Bark annonce déjà (sauf alarmes). */
export interface BarkPrefs { on: boolean; mute: boolean; crit: CritSound; /** Son choisi depuis la V0.83 */ v?: 83; /** V0.85 : rien ne sonne (sauf alarmes). V0.88 : Cockpit Sync épingle les plus urgentes en cartes Rappels */ quiet?: boolean }
export const BARK_DEFAULT: BarkPrefs = { on: false, mute: true, crit: 'doux' }
export async function getBarkPrefs(): Promise<BarkPrefs> { return readBarkPrefs(await getMeta<Partial<BarkPrefs>>('barkPrefs')) }
/** V0.83 : « Fort » était le réglage d'origine, enregistré sans choix : il redevient « Doux », sauf s'il a été choisi depuis (`v`). */
export function readBarkPrefs(p?: Partial<BarkPrefs>): BarkPrefs { return { ...BARK_DEFAULT, ...p, ...(p?.crit === 'fort' && !p.v ? { crit: 'doux' as const } : {}) } }
export async function setBarkPrefs(p: Partial<BarkPrefs>): Promise<void> { await setMeta('barkPrefs', { ...(await getBarkPrefs()), ...p, ...(p.crit ? { v: 83 } : {}) }); if (p.on !== undefined) await setMeta('barkCleared', false); await setMeta('pushHash', '') }
/** V0.92 : Bark est coupé ici, mais le serveur garde peut-être encore ses relances (jusqu'à 30 jours, avec les anciennes dates). Faux si cet appareil n'a jamais réglé Bark : un autre s'en sert peut-être. */
export async function barkToClear(): Promise<boolean> { const p = await getMeta<Partial<BarkPrefs>>('barkPrefs'); return Boolean(p) && !p!.on && !(await getMeta<boolean>('barkCleared')) }

export function barkKind(t: Task): BarkKind {
  if (t.kind === 'thread') return 'fil'
  if (t.alarm) return 'alarme'
  if (isCritical(t)) return 'critique'
  if (isUrgent(t)) return 'urgente'
  if (t.waitingOn) return 'attente'
  return isImportant(t) ? 'importante' : 'rappel'
}

const LOUD: BarkKind[] = ['critique', 'alarme']
/** Ce que Rappels garde sans sonner ; rien si c'est Rappels qui fait sonner. */
export async function silentInReminders(): Promise<((t: Task) => boolean) | undefined> {
  const p = await getBarkPrefs()
  return (p.on ? p.mute : p.quiet) ? (t) => barkKind(t) !== 'alarme' : undefined
}

/** V0.88 : les tâches les plus urgentes sont montrées en cartes sur l'écran verrouillé. */
export async function cardsOn(): Promise<boolean> { const p = await getBarkPrefs(); return !p.on && Boolean(p.quiet) }

const HORIZON_D = 30
/** V0.67 : heure passée, ou critique/urgente sans date. La tâche resonne à ces heures jusqu'à ce qu'elle soit faite. */
const LATE_HOURS = { critique: [9, 14, 19], autre: [9] }
const LATE_DAYS = 3
const MAX = 60
/** Trois relances calmes ou plus à la même minute (les tâches importantes de 9 h) n'en font qu'une. */
const BUNDLE: Partial<Record<BarkKind, string>> = { urgente: 'tâches urgentes en attente', importante: 'tâches importantes', rappel: 'rappels', attente: 'personnes à relancer', fil: 'fils à reprendre' }

/** iOS impose la taille du titre et le coupe à une ligne, vers 33 caractères. */
const TITLE_MAX = 30
const DANGLING = /\s+(?:à|au|aux|avec|chez|dans|de|des|du|en|et|la|le|les|ou|par|pour|sur|un|une)$/i
/** V0.70 : un titre long passe à la ligne au lieu d'être coupé : le début en gras, la suite en tête du texte. */
export function splitTitle(title: string): [string, string] {
  if (title.length <= TITLE_MAX) return [title, '']
  const at = title.lastIndexOf(' ', TITLE_MAX)
  if (at < 12) return [title, '']
  const start = title.slice(0, at).replace(DANGLING, '')
  return [`${start}…`, `…${title.slice(start.length).trim()}`]
}

/** Les relances à venir, aux mêmes heures que dans Rappels (fonction pure, testée). */
export function planBark(tasks: Task[], projects: Project[], now: Date, crit: CritSound = 'doux'): PushItem[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const names = new Map(projects.map((p) => [p.id, `${p.emoji ? `${p.emoji} ` : ''}${p.name}`]))
  const until = addDays(now, HORIZON_D)
  const all: Array<{ id: string; at: Date; kind: BarkKind; title: string; body: string; late?: boolean }> = []
  for (const r of selectForExport({ tasks, lists: [], listItems: [] }, now)) {
    const t = byId.get(r.ccid.replace(/\.s\d+$/, ''))
    if (r.done || !t) continue
    const kind = barkKind(t)
    // L'icône dit déjà le genre : le texte garde ce qu'elle ne dit pas
    // « Limite demain » se compte depuis le jour où la relance sonne, pas depuis celui où elle est préparée
    const bodyAt = (at: Date) => [t.waitingOn ? `En attente de ${t.waitingOn.who}` : '', t.hardDeadline ? `Limite ${relDay(t.hardDeadline, at)}` : '', t.projectId ? names.get(t.projectId) ?? '' : ''].filter(Boolean).join(' · ')
    const add = (at: Date, note = '') => {
      const id = `task:${r.ccid}@${at.toISOString()}`
      if (at > now && at <= until && !all.some((x) => x.id === id || x.id === id.replace('task:', 'late:'))) all.push({ id, at, kind, title: r.title, body: [note, bodyAt(at)].filter(Boolean).join(' · ') })
    }
    if (kind !== 'fil' && (!r.dueAt || new Date(r.dueAt) <= now)) {
      // Seule l'heure prévue sonne en silencieux : les rappels d'une tâche en retard restent « time sensitive »
      const loud = LOUD.includes(kind)
      for (let d = 0; d <= LATE_DAYS; d++) for (const h of loud ? LATE_HOURS.critique : LATE_HOURS.autre) {
        const day = addDays(startOfDay(now), d)
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h)
        if (at > now) all.push({ id: `late:${r.ccid}@${at.toISOString()}`, at, kind: loud ? 'urgente' : kind, title: r.title, body: [r.dueAt && t.dueAt ? 'En retard' : 'Toujours à faire', bodyAt(at)].filter(Boolean).join(' · '), late: true })
      }
      // La relance « x min après » d'une heure à peine passée reste due
      if (r.dueAt && t.followUpMin && t.followUpMin > 0) add(addMinutes(new Date(r.dueAt), Math.round(t.followUpMin)), 'Relance')
      for (const d of limitAlertsAhead(t, now)) add(d)
      continue
    }
    if (!r.dueAt) continue
    const at = new Date(r.dueAt)
    add(at)
    if (t.followUpMin && t.followUpMin > 0) add(addMinutes(at, Math.round(t.followUpMin)), 'Relance')
    // Fils et tâches importantes sans heure : la relance revient les deux jours suivants, même sans ouvrir le Cockpit
    if (kind === 'fil' || (!t.dueAt && isImportant(t) && !isUrgent(t))) for (const d of [1, 2]) add(addDays(at, d))
    // V0.69 : une date limite sonne aussi avant l'heure, même sans rouvrir le Cockpit
    if (kind !== 'fil') for (const d of limitAlertsAhead(t, now)) add(d)
  }
  const groups = new Map<string, typeof all>()
  for (const a of all) {
    const key = BUNDLE[a.kind] && (a.late || a.kind !== 'urgente') ? `${a.kind}@${a.at.toISOString()}` : a.id
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  const out: PushItem[] = []
  for (const [key, g] of groups) {
    if (g.length < 3) out.push(...g.map((a) => {
      const [title, rest] = splitTitle(a.title)
      return { id: a.id, at: a.at.toISOString(), title, body: [rest, a.body].filter(Boolean).join('\n'), bark: a.kind, ...(LOUD.includes(a.kind) ? { vol: CRIT_VOLUME[crit] } : {}) }
    }))
    else out.push({ id: `tasks:${key}`, at: g[0].at.toISOString(), title: `${g.length} ${BUNDLE[g[0].kind]}`, body: `${g.slice(0, 5).map((a) => `• ${a.title}`).join('\n')}${g.length > 5 ? `\n… et ${g.length - 5} de plus` : ''}`, bark: g[0].kind })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, MAX)
}

type Cfg = { url: string; token: string }
const head = (cfg: Cfg) => ({ Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' })

/** `ready` : BARK_KEY est posé ; `cipher` : état de BARK_SECRET. `null` : Worker pas encore à jour. */
export interface BarkState { ready: boolean; cipher: 'ok' | 'absent' | 'invalide'; /** V0.67 */ waiting?: number; next?: string | null; last?: { at: string; kind: BarkKind; ok: boolean } | null; cronAt?: string | null }
export async function barkStatus(cfg: Cfg): Promise<BarkState | null> {
  const r = await fetch(`${cfg.url}/push/bark`, { headers: head(cfg) })
  if (r.status === 404 || r.status === 405) return null
  if (!r.ok) throw new Error(`Worker : erreur ${r.status}`)
  return (await r.json()) as BarkState
}

/** `later` : l'essai attend une minute dans la file du serveur, comme une vraie relance. */
export async function testBark(cfg: Cfg, kind: BarkKind, later = false, crit: CritSound = 'doux'): Promise<boolean> {
  const r = await fetch(`${cfg.url}/push/bark`, { method: 'POST', headers: head(cfg), body: JSON.stringify({ kind, later, ...(LOUD.includes(kind) ? { vol: CRIT_VOLUME[crit] } : {}) }) })
  return r.ok && ((await r.json()) as { ok: boolean }).ok
}

/** Clé de chiffrement à coller dans Cloudflare ET dans Bark. Elle n'est pas gardée ici. */
export function newBarkSecret(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  let s = ''
  while (s.length < 32) for (const b of crypto.getRandomValues(new Uint8Array(48))) if (b < abc.length * 4 && s.length < 32) s += abc[b % abc.length]
  return s
}
