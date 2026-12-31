/**
 * V0.79 : le « dossier de travail » que l'app laisse sur ton serveur pour que Jarvis avance app fermée, et ce qu'il en rapporte.
 *
 * Dedans : tâches en cours, agenda de 14 jours, projets actifs, préparation des jours de voyage, et le modèle de demande
 * qui sert à comprendre un partage. Jamais : documents verrouillés, santé, banque, papiers, fiche « Mon contexte », mémoire,
 * notes, texte des e-mails. Le serveur l'efface après 7 jours sans nouvelles ; l'interrupteur l'efface tout de suite.
 * Rien ne revient tout seul dans tes données : une proposition attend ton oui, dans la page Jarvis.
 */
import { addDays, format } from 'date-fns'
import { nowIso } from '../../lib/ids'
import { stripAccents } from '../../lib/text'
import { currentDb, getMeta, setMeta } from '../actions'
import { agendaEvents } from '../calendar'
import { isOutdoor, placeQuery } from '../life/weather'
import { tripOn } from '../program'
import type { CalEvent } from '../rules/dashboard'
import { getTrips } from '../tripImport'
import { buildMessages, localIso, parseAiReply, sanitizePlan, type AiPlan, type Refs } from './ai'
import { addJournal, getJournal } from './journal'
import type { Command, Ctx } from './parse'
import { prepDay, type Prep } from './tomorrow'

interface Cfg { url: string; token: string }

/** Santé, banque, papiers : rien de tout ça ne part. Mieux vaut écarter un titre de trop. */
const PRIVATE = /\b(?:banque|bancaire|bank|credit|virement|rib|iban|releves? de compte|impots?|fiscal|urssaf|caf|ameli|cpam|assurance|mutuelle|sante|medic\w*|medecin|docteur|dr|doctolib|dentiste|dentaire|kine\w*|psy\w*|gyneco\w*|dermato\w*|ophtalmo\w*|osteo\w*|hopital|clinique|laboratoire|prise de sang|irm|radio(?:graphie)?|echographie|vaccins?|ordonnance|pharmacie|traitement|passeport|carte d'identite|prefecture|visa|consulat|ambassade|mot de passe|code pin)\b/
export const isPrivate = (...texts: Array<string | undefined>): boolean => PRIVATE.test(stripAccents(texts.filter(Boolean).join(' ').toLowerCase()).replace(/[’]/g, "'"))

export interface WorkFile {
  v: 1
  tz: string
  tasks: Array<{ id: string; title: string; due?: string; timed?: true; deadline?: string; min?: number; level?: number; project?: string }>
  events: Array<{ id: string; title: string; start: string; end: string; allDay?: true; location?: string; out?: true; city?: string }>
  projects: Array<{ id: string; name: string; end?: string }>
  preps: Array<{ date: string; place?: string; title: string; lines: Array<{ kind: string; text: string }> }>
  prefs: { digest: boolean; /** « Utiliser l'IA » coupé : les règles seules. */ ai: boolean }
  share?: { id: string; messages: Array<{ role: string; content: string }> }
}

const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }

export const workOn = async (): Promise<boolean> => (await getMeta<boolean>('workOff')) !== true

/** Ce qui part d'une préparation : jamais un document verrouillé, ni une ligne privée. */
const openPrep = (p: Prep): WorkFile['preps'][number] => ({
  date: p.date, title: p.title, ...(p.place ? { place: p.place } : {}),
  lines: p.lines.filter((l) => !l.locked && !isPrivate(l.text)).map((l) => ({ kind: l.kind, text: l.text })),
})

/** Un lien Instagram dans le modèle : ses règles partent aussi, quel que soit le partage. */
const HOLE = 'https://www.instagram.com/ §CONTENU§'

export async function buildWorkFile(now: Date = new Date()): Promise<{ file: WorkFile; refs: Refs }> {
  const db = currentDb()
  const until = addDays(now, 14)
  const [tasks, projects, events, trips0, push, ai] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray(), db.projects.filter((p) => !p.deletedAt && p.status === 'active').toArray(),
    agendaEvents(), getTrips(), getMeta<{ on?: boolean; digest?: boolean }>('pushPrefs'), getMeta<boolean>('aiEnabled'),
  ])
  const trips = Object.values(trips0)
  const okProjects = projects.filter((p) => !isPrivate(p.name))
  const names = new Map(okProjects.map((p) => [p.id, p.name]))
  const hidden = new Set(projects.filter((p) => !names.has(p.id)).map((p) => p.id))
  const okTasks = tasks.filter((t) => !isPrivate(t.title, t.details, ...(t.tags ?? [])) && !hidden.has(t.projectId ?? ''))
  const order = (t: (typeof tasks)[number]) => t.hardDeadline ?? t.dueAt ?? '9999'
  const near = events.filter((e: CalEvent) => new Date(e.end) > now && new Date(e.start) < until && !/^(?:deep|cctask):/.test(e.id)).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 150)
  const preps = (await Promise.all(Array.from({ length: 8 }, (_, n) => prepDay(ymd(addDays(now, n)), now)))).filter((p): p is Prep => p !== null)

  const file: WorkFile = {
    v: 1, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    tasks: okTasks.filter((t) => t.kind === 'task').sort((a, b) => order(a).localeCompare(order(b))).slice(0, 120).map((t) => ({
      id: t.id, title: t.title.slice(0, 140), ...(t.dueAt ? { due: t.dueAt } : {}), ...(t.timed ? { timed: true as const } : {}), ...(t.hardDeadline ? { deadline: t.hardDeadline } : {}),
      ...(t.durationMin ? { min: t.durationMin } : {}), level: t.importance, ...(names.has(t.projectId ?? '') ? { project: names.get(t.projectId!) } : {}),
    })),
    // Un rendez-vous privé garde sa place dans la journée, sans son nom
    events: near.map((e) => {
      if (isPrivate(e.title, e.location)) return { id: `prive:${hash(e.id + e.start)}`, title: 'Rendez-vous', start: e.start, end: e.end, ...(e.allDay ? { allDay: true as const } : {}) }
      const out = isOutdoor(e)
      const city = e.location ? placeQuery(e.location) : tripOn(trips, ymd(new Date(e.start)))?.days?.find((d) => d.date === ymd(new Date(e.start)))?.place
      return { id: e.id, title: e.title.slice(0, 140), start: e.start, end: e.end, ...(e.allDay ? { allDay: true as const } : {}), ...(e.location ? { location: e.location.slice(0, 160) } : {}), ...(out ? { out: true as const, ...(city ? { city } : {}) } : {}) }
    }),
    projects: okProjects.slice(0, 40).map((p) => ({ id: p.id, name: p.name, ...(p.targetDate ? { end: p.targetDate } : {}) })),
    preps: preps.map(openPrep),
    prefs: { digest: push?.digest !== false, ai: ai !== false },
  }
  if (!file.prefs.ai) return { file, refs: { L: [], I: [], R: [], P: [], T: [], N: [], E: [] } }

  // Le modèle de demande d'un partage : le vrai, avec un contexte réduit à ce qui est déjà dans le dossier et aux noms des listes
  const { buildCtx } = await import('./run')
  const full = await buildCtx(now)
  const open = new Set(okTasks.map((t) => t.id))
  const ctx: Ctx = {
    lists: full.lists.filter((l) => !isPrivate(l.name)), listItems: [], resolutions: full.resolutions.filter((r) => !isPrivate(r.name, r.description)),
    projects: full.projects.filter((p) => !isPrivate(p.name)), tasks: full.tasks.filter((t) => open.has(t.id)).map(({ waitingFor: _w, ...t }) => t),
    ...(full.events ? { events: full.events.filter((e) => !isPrivate(e.title)) } : {}), ...(full.calendars ? { calendars: full.calendars.filter((c) => !isPrivate(c.title)) } : {}),
    ...(full.pendingNew ? { pendingNew: full.pendingNew.filter((x) => !isPrivate(x.name, x.newProject)) } : {}),
    ...(full.wordRules ? { wordRules: full.wordRules } : {}), ...(full.choiceRules ? { choiceRules: full.choiceRules.filter((r) => !isPrivate(r)) } : {}),
  }
  const { messages, refs } = buildMessages('§CONSIGNE§', ctx, now, HOLE, false, true)
  const steps = trips.flatMap((t) => t.days ?? []).filter((d) => d.place && d.date >= ymd(now) && d.date <= ymd(until)).map((d) => `${d.date} ${d.place}`)
  const trip = steps.length ? `\nÉtapes du voyage en cours : ${[...new Set(steps)].join(' ; ')}` : ''
  const filled = messages.map((m) => ({ role: m.role, content: m.content.replace(`Maintenant : ${localIso(now)}`, 'Maintenant : §MAINTENANT§').replaceAll(HOLE, '§CONTENU§').replace('\n\nPhrase :', () => `${trip}\n\nPhrase :`) }))
  if (filled.at(-1)?.content.includes('§CONTENU§')) file.share = { id: hash(JSON.stringify(filled)), messages: filled }
  return { file, refs }
}

const SENT = 'workSent'
const TEMPLATES = 'workRefs'
/** Une nouvelle au moins toutes les 12 h : sans elle, le serveur croirait l'app abandonnée au bout de 7 jours. */
const ALIVE = 12 * 3600_000

const post = (cfg: Cfg, path: string, body: unknown, fetchImpl: typeof fetch) => fetchImpl(`${cfg.url}${path}`, {
  method: 'POST', signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

/** Met le dossier à jour s'il a changé. false : coupé, ou rien à envoyer. */
export async function sendWorkFile(cfg: Cfg, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!(await workOn())) return false
  const { file, refs } = await buildWorkFile(now)
  const key = hash(JSON.stringify(file))
  const last = await getMeta<{ key: string; at: string }>(SENT)
  if (last?.key === key && now.getTime() - Date.parse(last.at) < ALIVE) return false
  // Les repères d'abord : une fiche préparée ne doit jamais arriver sans eux
  if (file.share) await setMeta(TEMPLATES, [{ id: file.share.id, refs }, ...((await getMeta<Array<{ id: string; refs: Refs }>>(TEMPLATES)) ?? []).filter((t) => t.id !== file.share!.id)].slice(0, 6))
  const res = await post(cfg, '/work/file', { file }, fetchImpl)
  if (!res.ok) throw new Error(`Dossier de travail : erreur ${res.status}`)
  if (!(await workOn())) { await post(cfg, '/work/off', {}, fetchImpl); return false }
  await setMeta(SENT, { key, at: now.toISOString() })
  return true
}

/** L'interrupteur. Coupé : le serveur efface tout ; s'il est injoignable, l'effacement est refait à la synchro suivante. */
export async function setWork(on: boolean, cfg: Cfg | null, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  await setMeta('workOff', !on)
  await setMeta(SENT, null)
  if (on) {
    await setMeta('workErase', false)
    if (cfg) await sendWorkFile(cfg, new Date(), fetchImpl).catch(() => null)
    return { ok: true, message: 'Jarvis travaille aussi app fermée' }
  }
  await setMeta('workErase', true)
  await setMeta(LOG, null)
  const ok = await eraseIfAsked(cfg, fetchImpl)
  return { ok, message: ok ? 'Coupé, et le dossier est effacé du serveur' : 'Coupé. Le dossier sera effacé du serveur dès que le réseau revient' }
}
async function eraseIfAsked(cfg: Cfg | null, fetchImpl: typeof fetch): Promise<boolean> {
  if (!(await getMeta<boolean>('workErase'))) return true
  const r = cfg ? await post(cfg, '/work/off', {}, fetchImpl).catch(() => null) : null
  if (r?.ok) await setMeta('workErase', false)
  return Boolean(r?.ok)
}

// ─── Ce qu'il rapporte ───────────────────────────────────────────────────────

export type WorkDecision = { type: 'slot'; taskId: string; title: string; at: string; min?: number; text: string; why?: string } | { type: 'task'; title: string; at: string; text: string; why?: string }
export interface WorkEntry { id: string; at: string; kind: 'morning' | 'evening' | 'mail' | 'reply' | 'weather' | 'share'; title: string; text: string; why: string; facts?: string[]; usd: number; sent: boolean; useful: boolean | null; decision?: WorkDecision }
export interface WorkLog { savedAt: string | null; lastAt: string | null; muted: string[]; log: WorkEntry[]; pulledAt?: string }

const LOG = 'workLog'
const TAKEN = 'workTaken'
export const getWorkLog = async (): Promise<WorkLog | null> => (await getMeta<WorkLog>(LOG)) ?? null

/** Une proposition du serveur, vérifiée : la tâche existe encore, l'heure est à venir. */
async function commandOf(d: WorkDecision, now: Date): Promise<Command | null> {
  const at = new Date(d.at)
  if (!(at > now)) return null
  if (d.type === 'task') return typeof d.title === 'string' && d.title.trim() ? { kind: 'task', title: d.title.trim().slice(0, 140), dueAt: at.toISOString(), tags: [] } : null
  const t = await currentDb().tasks.get(d.taskId)
  if (!t || t.deletedAt || t.status !== 'active' || t.dueAt === at.toISOString()) return null
  return { kind: 'edit', taskId: t.id, patch: { dueAt: at.toISOString(), ...(d.min && !t.durationMin ? { durationMin: d.min } : {}) } }
}

/** Relève le compte rendu ; une décision proposée app fermée attend ta réponse dans la page Jarvis, une seule fois. */
export async function pullWork(cfg: Cfg, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!(await workOn())) { await eraseIfAsked(cfg, fetchImpl); return 0 }
  const res = await fetchImpl(`${cfg.url}/work/log`, { cache: 'no-store', signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${cfg.token}` } })
  if (!res.ok) return 0
  const j = (await res.json()) as WorkLog
  if (!Array.isArray(j.log)) return 0
  await setMeta(LOG, { ...j, pulledAt: now.toISOString() })
  const taken = new Set((await getMeta<string[]>(TAKEN)) ?? [])
  const { OPT_YES, OPT_NO } = await import('./run')
  let n = 0
  for (const e of [...j.log].reverse()) {
    if (!e.decision || taken.has(e.id)) continue
    taken.add(e.id)
    // Plus de deux jours : la proposition n'a plus de sens
    const cmd = now.getTime() - Date.parse(e.at) < 2 * 864e5 ? await commandOf(e.decision, now) : null
    if (!cmd || (await getJournal()).some((x) => x.id === `work-${e.id}`)) continue
    await addJournal({ id: `work-${e.id}`, at: nowIso(), said: 'App fermée', kind: 'command', ok: true, source: 'server', reply: `${e.decision.text}${e.decision.why ? `\n${e.decision.why}` : ''}`, clarify: { question: e.decision.text, options: [OPT_YES, OPT_NO] }, pending: [{ summary: e.decision.text, commands: [cmd] }] })
    n++
  }
  await setMeta(TAKEN, [...taken].slice(-80))
  return n
}

/** « Utile » ou « Pas utile » ; toucher le même bouton retire ton avis. */
export async function rateWork(id: string, useful: boolean | null, cfg: Cfg | null, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const r = cfg ? await post(cfg, '/work/useful', { id, useful }, fetchImpl).catch(() => null) : null
  if (!r?.ok) return false
  const j = (await r.json()) as { muted?: string[] }
  const log = await getWorkLog()
  if (log) await setMeta(LOG, { ...log, muted: j.muted ?? log.muted, log: log.log.map((e) => (e.id === id ? { ...e, useful } : e)) })
  return true
}
export async function unmuteWork(kind: string, cfg: Cfg | null, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const r = cfg ? await post(cfg, '/work/unmute', { kind }, fetchImpl).catch(() => null) : null
  const log = await getWorkLog()
  if (r?.ok && log) await setMeta(LOG, { ...log, muted: log.muted.filter((k) => k !== kind) })
  return Boolean(r?.ok)
}

// ─── La fiche d'un partage, prête à l'ouverture ──────────────────────────────

const AHEAD = 'workAhead'
type Ahead = Record<string, { tpl: string; content: string }>
export async function keepAhead(itemId: string, a: { tpl: string; content: string }): Promise<void> {
  await setMeta(AHEAD, Object.fromEntries([...Object.entries((await getMeta<Ahead>(AHEAD)) ?? {}), [itemId, a]].slice(-20)))
}

/** La réponse que l'IA a déjà donnée app fermée. null : pas de réponse, ou pas assez sûre : l'app redemande avec tout ce qu'elle sait. */
export async function takeAheadPlan(itemId: string, consigne: string, contenu: string, ctx: Ctx, now: Date = new Date()): Promise<AiPlan | null> {
  const all = (await getMeta<Ahead>(AHEAD)) ?? {}
  const a = all[itemId]
  if (!a) return null
  const { [itemId]: _taken, ...rest } = all
  await setMeta(AHEAD, rest)
  const refs = ((await getMeta<Array<{ id: string; refs: Refs }>>(TEMPLATES)) ?? []).find((t) => t.id === a.tpl)?.refs
  if (!refs) return null
  const plan = sanitizePlan(parseAiReply(a.content, refs, now, ctx, `${consigne}\n${contenu}`), consigne, ctx)
  return plan.commands.length && !plan.dropped && plan.confidence >= 0.6 ? plan : null
}
