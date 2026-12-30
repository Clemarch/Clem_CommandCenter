/**
 * V0.44 : la relecture de « Mon contexte », à l'ouverture de l'app.
 * - Chaque jour (sans IA) : anniversaires et échéances de vie → un événement au Calendrier (journée entière)
 *   et, quand l'avance est atteinte, une tâche de rappel datée (« Renouveler le passeport », « Préparer
 *   l'anniversaire de Maman », avec les idées de la liste Cadeaux). Jamais deux fois la même occurrence.
 * - Toutes les 3 heures (gratuit, Open-Meteo) : la météo des sorties en extérieur des 7 prochains jours.
 * - Chaque semaine (Haiku, moins d'un centime) : jusqu'à 3 points d'attention tirés de la fiche.
 */
import { giftPerson } from '../rules/people'
import { addDays, format, startOfDay } from 'date-fns'
import { fr } from 'date-fns/locale'
import { createTask, currentDb, getMeta, setMeta } from '../actions'
import { actionFor, dueLifeDates, eventTitleFor, homeCity, parseLifeDates, type LifeDate } from './context'
import { getLife, getLifeSettings } from './store'
import { cityOf, forecast, geocode, isOutdoor, judge, placeQuery, type GeoPoint, type Hourly, type WeatherAlert } from './weather'
import type { CalEvent } from '../rules/dashboard'
import type { JarvisResult } from '../jarvis/run'

type Synced = Record<string, { eventId?: string; taskId?: string; at: string }>

/** Horizon de pose au Calendrier : un anniversaire 45 jours avant, une échéance dès qu'elle est à moins d'un an. */
const HORIZON: Record<LifeDate['kind'], number> = { birthday: 45, feast: 30, deadline: 365 }

const s0 = (x: string) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Idées de cadeaux déjà notées pour cette personne (liste « Cadeaux… », élément qui la nomme). */
async function giftIdeas(name: string): Promise<string[]> {
  const db = currentDb()
  const first = s0(name).split(/\s+/)[0]
  if (!first || first.length < 3) return []
  const gifts = await db.lists.filter((l) => !l.deletedAt && /cadeau/i.test(l.name)).toArray()
  const lists = gifts.map((l) => l.id)
  if (!lists.length) return []
  // Sa propre liste (« Cadeaux Camille ») compte en entier ; ailleurs, l'élément doit la nommer
  const hers = new Set(gifts.filter((l) => s0(giftPerson(l.name) ?? '') === first).map((l) => l.id))
  const items = await db.listItems.filter((i) => !i.deletedAt && !i.done && lists.includes(i.listId)).toArray()
  const own = items.filter((i) => hers.has(i.listId) || s0(`${i.text} ${i.summary ?? ''}`).includes(first))
  return own.slice(0, 5).map((i) => i.text)
}

export interface LifeSyncResult { events: string[]; tasks: string[] }

/** Anniversaires et échéances : événements et rappels, une seule fois par occurrence. */
export async function syncLifeDates(text: string, now: Date = new Date(), opts: { calendar: boolean } = { calendar: true }): Promise<LifeSyncResult> {
  const out: LifeSyncResult = { events: [], tasks: [] }
  const dates = parseLifeDates(text, now)
  if (!dates.length) return out
  const synced = (await getMeta<Synced>('lifeSynced')) ?? {}
  const today = startOfDay(now)
  if (opts.calendar) {
    const { addEvent } = await import('../calendar')
    for (const d of dates) {
      if (synced[d.key]?.eventId || d.on > addDays(today, HORIZON[d.kind])) continue
      const r = await addEvent({ title: eventTitleFor(d), start: d.on.toISOString(), allDay: true, noAutoTasks: true, notes: `Depuis « Mon contexte » : ${d.line}` }, now)
      synced[d.key] = { ...synced[d.key], eventId: r.draft.id, at: now.toISOString() }
      out.events.push(eventTitleFor(d))
    }
  }
  for (const d of dueLifeDates(dates, now)) {
    if (synced[d.key]?.taskId) continue
    const start = addDays(d.on, -d.leadDays)
    const due = new Date(Math.max(start.getTime(), today.getTime()))
    due.setHours(9, 0, 0, 0)
    const deadline = new Date(d.on)
    deadline.setHours(d.kind === 'deadline' ? 18 : 9, 0, 0, 0)
    const ideas = d.kind === 'birthday' ? await giftIdeas(d.label) : []
    const when = format(d.on, 'EEEE d MMMM', { locale: fr })
    const details = [
      d.kind === 'birthday' ? `Anniversaire le ${when}${d.age ? ` (${d.age} ans)` : ''}.` : `Échéance : ${when}.`,
      ideas.length ? `Idées déjà notées : ${ideas.join(', ')}.` : d.kind === 'birthday' ? 'Pas encore d’idée de cadeau notée : liste Cadeaux.' : '',
      `Depuis « Mon contexte » : ${d.line}`,
    ].filter(Boolean).join('\n')
    const title = actionFor(d)
    const id = await createTask({ title, dueAt: due.toISOString(), hardDeadline: deadline.toISOString(), importance: d.kind === 'deadline' ? 2 : 1, tags: ['vie'], details })
    synced[d.key] = { ...synced[d.key], taskId: id, at: now.toISOString() }
    out.tasks.push(title)
  }
  // On oublie les occurrences traitées il y a plus d'un an (la mémoire reste petite)
  for (const [k, v] of Object.entries(synced)) if (new Date(v.at) < addDays(today, -400)) delete synced[k]
  await setMeta('lifeSynced', synced)
  return out
}

// ─── Météo des sorties ──────────────────────────────────────────────────────

const forecasts = new Map<string, { at: number; h: Hourly }>()

async function placeOf(q: string, fetchImpl: typeof fetch): Promise<GeoPoint | null> {
  const cache = (await getMeta<Record<string, GeoPoint | null>>('geoCache')) ?? {}
  const key = s0(q).trim()
  if (key in cache) return cache[key]
  // Une panne réseau lève une erreur : rien n'est gardé, on réessaiera au prochain passage
  let p = await geocode(q, fetchImpl)
  if (!p && cityOf(q) !== q) p = await geocode(cityOf(q), fetchImpl)
  cache[key] = p
  const keys = Object.keys(cache)
  if (keys.length > 80) delete cache[keys[0]]
  await setMeta('geoCache', cache)
  return p
}

/** Alertes météo des sorties en extérieur des 7 prochains jours. */
export async function weatherAlerts(events: CalEvent[], home: string | undefined, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<WeatherAlert[]> {
  const end = addDays(now, 7).getTime()
  const out: WeatherAlert[] = []
  const outdoor = events.filter((e) => new Date(e.end).getTime() > now.getTime() && new Date(e.start).getTime() < end && isOutdoor(e)).slice(0, 12)
  for (const e of outdoor) {
    const q = e.location?.trim() ? placeQuery(e.location) : home
    if (!q) continue
    const p = await placeOf(q, fetchImpl).catch(() => null)
    if (!p) continue
    const k = `${p.lat},${p.lon}`
    let f = forecasts.get(k)
    if (!f || now.getTime() - f.at > 3 * 3600_000) {
      const h = await forecast(p, fetchImpl).catch(() => null)
      if (!h) continue
      f = { at: now.getTime(), h }
      forecasts.set(k, f)
    }
    const j = judge(e, f.h)
    if (j) out.push({ eventId: e.id, title: e.title, start: e.start, ...j })
  }
  return out
}

// ─── Veille de la semaine (Haiku) ───────────────────────────────────────────

export interface WatchPoint { text: string; task?: string; due?: string }

const WATCH_SYSTEM = `Tu es Jarvis. Tu relis la fiche personnelle de l'utilisateur (sa vie, ses proches, ses papiers, sa santé, son logement) avec son agenda et ses tâches des 30 prochains jours.
Repère au plus 3 choses importantes qu'il risque d'oublier et que l'app ne couvre PAS déjà (aucune tâche ni aucun événement ne les traite) : une échéance proche, un proche à appeler, un papier à renouveler, une incohérence.
Réponds en JSON seul : {"points":[{"text":"une phrase courte, en le tutoyant","task":"titre de tâche à l'infinitif, sans « Tâche : »"?,"due":"AAAA-MM-JJ"?}]}. Rien d'utile : {"points":[]}. N'invente rien qui ne soit pas dans la fiche.`

export async function weeklyWatch(text: string, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<WatchPoint[] | null> {
  const { aiEndpoint } = await import('../jarvis/run')
  const ep = await aiEndpoint()
  if (!ep) return null
  const db = currentDb()
  const { lifeForAi } = await import('./context')
  const { knownEvents } = await import('../calendar')
  const horizon = addDays(now, 30).getTime()
  const tasks = (await db.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()).slice(0, 60).map((t) => `- ${t.title}${t.dueAt ? ` (${t.dueAt.slice(0, 10)})` : ''}`)
  const events = (await knownEvents()).filter((e) => new Date(e.start).getTime() < horizon && new Date(e.end).getTime() > now.getTime()).slice(0, 40).map((e) => `- ${e.start.slice(0, 10)} ${e.title}`)
  const user = `Aujourd'hui : ${format(now, 'yyyy-MM-dd (EEEE)', { locale: fr })}\n\nFiche :\n${lifeForAi(text, 3000)}\n\nÉvénements (30 jours) :\n${events.join('\n') || '(aucun)'}\n\nTâches ouvertes :\n${tasks.join('\n') || '(aucune)'}`
  const { aiText } = await import('../jarvis/notesAi')
  const raw = await aiText(ep, WATCH_SYSTEM, user, { json: true, maxTokens: 600, tier: 'fast', feature: 'veille', fetchImpl })
  let j: { points?: unknown } = {}
  try { j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { points?: unknown } } catch { return [] }
  const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)
  return (Array.isArray(j.points) ? j.points : []).slice(0, 3).flatMap((p) => {
    const o = (p ?? {}) as Record<string, unknown>
    const t = str(o.text, 200)
    if (!t) return []
    const due = str(o.due, 10)
    return [{ text: t, ...(str(o.task, 100) ? { task: str(o.task, 100) } : {}), ...(due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? { due } : {}) }]
  })
}

// ─── Passage quotidien ──────────────────────────────────────────────────────

const WEEK = 7 * 86_400_000

export async function runLifeDaily(now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<JarvisResult | null> {
  const [text, set] = await Promise.all([getLife(), getLifeSettings()])
  const parts: string[] = []
  const day = format(now, 'yyyy-MM-dd')
  if (text.trim() && (await getMeta<string>('lifeDailyDay')) !== day) {
    await setMeta('lifeDailyDay', day)
    const r = await syncLifeDates(text, now, { calendar: set.calendar })
    if (r.tasks.length) parts.push(`${r.tasks.length === 1 ? 'un rappel' : `${r.tasks.length} rappels`} (${r.tasks.map((t) => `« ${t} »`).join(', ')})`)
    if (r.events.length) parts.push(`${r.events.length === 1 ? 'une date' : `${r.events.length} dates`} au Calendrier`)
  }
  if (set.weather && typeof navigator !== 'undefined' && navigator.onLine !== false) {
    const last = await getMeta<{ at: string; alerts: WeatherAlert[] }>('weatherAlerts')
    if (!last || now.getTime() - new Date(last.at).getTime() > 3 * 3600_000) {
      const { knownEvents } = await import('../calendar')
      const alerts = await weatherAlerts(await knownEvents(), homeCity(text), now, fetchImpl).catch(() => null)
      if (alerts) {
        await setMeta('weatherAlerts', { at: now.toISOString(), alerts })
        const seen = new Set((await getMeta<string[]>('weatherSeen')) ?? [])
        const fresh = alerts.filter((a) => !seen.has(`${a.eventId}|${a.what.split(' (')[0]}`))
        for (const a of fresh) parts.push(`${a.icon} ${a.what} ${format(new Date(a.start), 'EEEE', { locale: fr })} pour « ${a.title} » : ${a.tip.charAt(0).toLowerCase()}${a.tip.slice(1)}`)
        await setMeta('weatherSeen', [...seen, ...fresh.map((a) => `${a.eventId}|${a.what.split(' (')[0]}`)].slice(-60))
      }
    }
  }
  if (text.trim().length > 40) {
    const w = await getMeta<{ at: string; points: WatchPoint[] }>('lifeWatch')
    if (!w || now.getTime() - new Date(w.at).getTime() > WEEK) {
      const points = await weeklyWatch(text, now, fetchImpl).catch(() => null)
      if (points) {
        await setMeta('lifeWatch', { at: now.toISOString(), points })
        if (points.length) parts.push(`à ne pas oublier : ${points.map((p) => p.text).join(' ')}`)
      }
    }
  }
  if (!parts.length) return null
  return { ok: true, message: `Mon contexte : ${parts.join(' · ')}` }
}
