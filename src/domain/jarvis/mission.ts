/**
 * V0.80 : confier une mission à Jarvis. Le plan, les étapes et le résultat vivent sur ton serveur (worker/mission.js) ;
 * l'app envoie la demande, montre l'avancement, et n'ajoute une suite que si tu la touches.
 *
 * Ce qui part avec la demande : ton voyage, ton agenda de 14 jours et tes projets, triés comme le dossier de travail
 * (ni santé, ni banque, ni papiers). Celui qui cherche sur le web, lui, ne reçoit que le texte de son étape.
 */
import { stripAccents } from '../../lib/text'
import { currentDb, getMeta, setMeta } from '../actions'
import { getTrips } from '../tripImport'
import type { Command, RichItem } from './parse'
import type { JarvisResult } from './run'
import { buildWorkFile, isPrivate } from './workfile'

interface Cfg { url: string; token: string }
export type MissionAction = { type: 'task'; title: string; at?: string } | { type: 'event'; title: string; start: string; end?: string; location?: string } | { type: 'place'; name: string; list: string; address?: string; url?: string }
export interface MissionResult { pick: string; why: string; table?: { cols: string[]; rows: Array<{ name: string; cells: string[]; url?: string }> }; plan: string[]; unverified: string[]; actions: MissionAction[] }
export interface Mission {
  id: string; at: string; ask: string; title: string; state: 'plan' | 'running' | 'stopped' | 'done' | 'failed'
  steps: Array<{ text: string; search?: string; state: 'todo' | 'doing' | 'done' | 'failed'; note?: string }>
  usd: number; searches: number; estimate?: number; question?: string; answer?: string; reason?: string; short?: string; startedAt?: string; endedAt?: string
  result?: MissionResult; sources?: string[]
}
export interface MissionList { missions: Mission[]; month: { usd: number; cap: number; all: number; allCap: number } }

const CACHE = 'missions'
const TAKEN = 'missionTaken'
export const MISSION_EXAMPLES = ['Trouve 3 hôtels à moins de 40 € et compare-les', 'Prépare mon retour', 'Quel appareil photo étanche pour moins de 300 € ?']

async function call<T>(cfg: Cfg, path: string, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  let r: Response
  try {
    r = await fetchImpl(`${cfg.url}/mission/${path}`, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: AbortSignal.timeout(130_000),
      headers: { Authorization: `Bearer ${cfg.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch { throw new Error('Pas de réponse du serveur : réessaie avec du réseau') }
  if (!r.ok) throw new Error(r.status === 404 && path === 'list' ? 'Le serveur n’a pas encore reçu la mise à jour' : (await r.text()).slice(0, 200) || `Erreur ${r.status}`)
  return (await r.json()) as T
}

export async function pullMissions(cfg: Cfg, fetchImpl: typeof fetch = fetch): Promise<MissionList> {
  const l = await call<MissionList>(cfg, 'list', undefined, fetchImpl)
  // Une réponse d'une autre forme (serveur en cours de mise à jour) ne remplace pas ce qu'on sait
  if (!Array.isArray(l?.missions) || !l.month) throw new Error('Réponse inattendue du serveur')
  await setMeta(CACHE, l)
  return l
}
const keep = async (m: Mission): Promise<Mission> => {
  const l = await getMeta<MissionList>(CACHE)
  const old = l?.missions ?? []
  await setMeta(CACHE, { month: l?.month ?? { usd: 0, cap: 4, all: 0, allCap: 10 }, missions: old.some((x) => x.id === m.id) ? old.map((x) => (x.id === m.id ? m : x)) : [m, ...old] })
  return m
}

/** Ce que Jarvis doit savoir pour bien préparer le plan. */
export async function missionContext(now: Date = new Date()): Promise<string> {
  const { file } = await buildWorkFile(now)
  const today = now.toISOString().slice(0, 10)
  const days = Object.values(await getTrips()).flatMap((t) => t.days ?? []).filter((d) => d.place && d.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 60)
  const local = (iso: string) => { const d = new Date(iso); return `${d.toLocaleDateString('fr-CA')} ${d.toTimeString().slice(0, 5)}` }
  return [
    `Fuseau : ${file.tz}`,
    days.length ? `Voyage : ${days.map((d) => `${d.date} ${d.place}${d.sleep && !isPrivate(d.sleep) ? ` (nuit : ${d.sleep.slice(0, 60)})` : ''}`).join(' ; ')}` : '',
    file.events.length ? `Agenda : ${file.events.slice(0, 40).map((e) => `${local(e.start)} ${e.title}${e.location ? ` (${e.location.slice(0, 60)})` : ''}`).join(' ; ')}` : '',
    file.projects.length ? `Projets : ${file.projects.map((p) => `${p.name}${p.end ? ` (jusqu’au ${p.end.slice(0, 10)})` : ''}`).join(' ; ')}` : '',
    file.tasks.length ? `Tâches : ${file.tasks.slice(0, 30).map((t) => t.title).join(' ; ')}` : '',
  ].filter(Boolean).join('\n').slice(0, 6000)
}

export async function newMission(ask: string, cfg: Cfg | null, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<Mission> {
  if ((await getMeta<boolean>('aiEnabled')) === false) throw new Error('L’IA est coupée dans Réglages › Jarvis')
  if (!cfg) throw new Error('Il faut la synchro : Réglages › Synchro')
  return keep(await call<Mission>(cfg, 'new', { ask, context: await missionContext(now), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, fetchImpl))
}
export async function actMission(cfg: Cfg, act: 'start' | 'stop' | 'revise' | 'answer', id: string, more: { change?: string; answer?: string } = {}, fetchImpl: typeof fetch = fetch): Promise<Mission> {
  return keep(await call<Mission>(cfg, act, { id, ...more }, fetchImpl))
}
export async function deleteMission(cfg: Cfg, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(cfg, 'delete', { id }, fetchImpl)
  const l = await getMeta<MissionList>(CACHE)
  if (l) await setMeta(CACHE, { ...l, missions: l.missions.filter((m) => m.id !== id) })
}

/** « Mission : trouve… », « nouvelle mission… », « je te confie une mission… ». */
export function missionAsk(text: string): string | null {
  const m = text.trim().match(/^(?:mission\s*:|(?:nouvelle mission|je te confie (?:une|cette|la) mission)\s*[:,]?)\s*(.{8,})$/is)
  return m ? m[1].trim() : null
}

const plain = (s: string) => stripAccents(s.toLowerCase()).trim()
const LINK = /^https?:\/\//
/** La suite proposée, en commandes ordinaires : mêmes règles et même Annuler que le reste. */
async function commandsOf(a: MissionAction): Promise<Command[]> {
  const iso = (s: string) => { const d = new Date(s); return Number.isNaN(d.getTime()) ? undefined : d.toISOString() }
  if (a.type === 'task') { const at = a.at ? iso(a.at) : undefined; return [{ kind: 'task', title: a.title, tags: [], ...(at ? { dueAt: at } : {}) }] }
  if (a.type === 'event') {
    const start = iso(a.start), end = a.end ? iso(a.end) : undefined
    return start ? [{ kind: 'event', title: a.title, start, ...(end && end > start ? { end } : {}), ...(a.location ? { location: a.location } : {}), confirmed: true }] : []
  }
  const url = a.url && LINK.test(a.url) ? a.url : undefined
  const rich: RichItem[] = [{ kind: 'place', ...(url ? { url } : {}), ...(a.address ? { info: { address: a.address } } : {}) }]
  const list = (await currentDb().lists.toArray()).find((l) => !l.deletedAt && plain(l.name) === plain(a.list))
  return list ? [{ kind: 'listAdd', listId: list.id, items: [a.name], rich }] : [{ kind: 'list', name: a.list }, { kind: 'listAdd', listId: '', newList: true, items: [a.name], rich }]
}

/** Tu as touché « Ajouter » : fait une fois, et retrouvable dans « Fait » avec Annuler. */
export async function takeMissionAction(m: Mission, i: number): Promise<JarvisResult> {
  const key = `${m.id}:${m.endedAt ?? ''}:${i}`
  const a = m.result?.actions[i]
  if (!a) return { ok: false, message: 'Suite introuvable' }
  if (((await getMeta<string[]>(TAKEN)) ?? []).includes(key)) return { ok: true, message: 'Déjà ajouté' }
  const { executePlan, journaled } = await import('./run')
  const commands = await commandsOf(a)
  const r = await journaled(`Mission « ${m.title} »`, {}, () => executePlan({ commands }))
  if (!r.ok) return r
  await setMeta(TAKEN, [...((await getMeta<string[]>(TAKEN)) ?? []), key].slice(-200))
  const undo = r.undo
  return { ...r, ...(undo ? { undo: async () => { await undo(); await setMeta(TAKEN, ((await getMeta<string[]>(TAKEN)) ?? []).filter((k) => k !== key)) } } : {}) }
}
export const isTaken = (taken: string[] | undefined, m: Mission, i: number): boolean => (taken ?? []).includes(`${m.id}:${m.endedAt ?? ''}:${i}`)
