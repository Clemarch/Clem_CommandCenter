/**
 * V0.81 : des titres de tâche lisibles, sans rien demander. Jarvis repasse sur chaque tâche une fois : un titre qui ne dit
 * pas quoi faire, ou trop long (« Application ONX Ticket, gare, ou bureau de la vieille ville »), est réécrit d'après ses
 * détails. Ce qui est clair ne part pas à l'IA. Un titre que tu as changé toi-même, ou remis avec Annuler, n'est plus touché.
 *
 * V0.86 : les tâches d'un carnet sont relues avec le carnet lui-même (sa première page et ses jours) : « Réserver le billet
 * ONX Ticket » ne disait ni quel train, ni d'où, ni quand. Et deux actions dans une tâche deviennent deux tâches.
 *
 * V0.99 : un verbe et des mots-clés, pas une phrase. Les titres trop longs, même déjà relus, le sont une fois de plus.
 */
import type { Task } from '../../db/types'
import { createTask, currentDb, getMeta, setMeta } from '../actions'
import { UndoLog } from '../actions/undo'
import { aiBlocked } from '../docLock'
import { dayLabel } from '../trip'
import { getTrips, type TripRecord } from '../tripImport'
import type { AiEndpoint } from './aiNet'
import type { JarvisResult } from './run'

export const MAX_TITLE = 45
const MAX_WORDS = 7
/** Tentatives sur un titre avant de le laisser tel quel. */
const TRIES = 3
const BATCH = 20
/** Titres déjà vus : ceux d'avant et d'après, pour ne jamais revenir sur ton choix. */
const SEEN = 'titlesSeen'
type Seen = Record<string, { titles: string[]; tries?: number; /** 2 : relue avec son carnet (V0.86). */ v?: 2; /** Relue avec la règle des mots-clés (V0.99). */ k?: 1 }>

const VERB = /^(?:ne pas |(?:se |s['’])?)\p{L}+(?:er|ir|re|oir)(?![\p{L}])/iu
const PHONE = /\d(?:[\s.-]?\d){7,}/

const DOING = '(?:appeler|acheter|r[ée]server|envoyer|demander|v[ée]rifier|payer|prendre|imprimer|confirmer|retirer|[ée]crire|commander|pr[ée]parer|r[ée]pondre|changer|t[ée]l[ée]charger|contacter|remplir|d[ée]poser|r[ée]cup[ée]rer|annuler|relancer|ranger|r[ée]parer)'
const TWO = new RegExp(`(?:^|\\s)${DOING}\\s.+(?:,|\\set|\\spuis)\\s+${DOING}(?![\\p{L}])`, 'iu')
/** « Appeler la banque et envoyer le dossier » : deux actions, donc deux tâches. */
export const twoActions = (title: string): boolean => TWO.test(title)

/** Une phrase, pas des mots-clés. Le lieu et le jour ajoutés au bout (« — Ait Baha, sam. 2 janv. ») ne comptent pas. */
const tooLong = (title: string): boolean => { const t = title.split(/\s—\s/)[0]; return t.length > MAX_TITLE || t.split(/\s+/).length > MAX_WORDS }

/** Le titre se comprend-il d'un coup d'œil ? Sinon, il part à l'IA. */
export function unclearTitle(title: string): boolean {
  const t = title.trim()
  if (tooLong(t) || PHONE.test(t) || /https?:\/\/|[,:;…]$/.test(t)) return true
  // Deux phrases dans un titre (« … dans un petit village. Les adresses »)
  if (/\p{Ll}{3,}[.!?]\s+\p{Lu}|;\s/u.test(t)) return true
  return !VERB.test(t) && t.split(/\s+/).length > 4
}

const SYSTEM = `Tu rends lisibles des titres de tâches dans une app de tâches en français, sur iPhone. Beaucoup viennent d'un PDF de voyage : le titre a pris un bout de phrase (où réserver, qui appeler) au lieu de l'action, qui se trouve dans "details".
Réponds en JSON seul : {"titles":[{"n":1,"title":"…","also":["…"]}]}, une entrée par tâche dont le titre doit changer. Un titre déjà clair n'est pas renvoyé.
"also" : seulement quand la tâche contient deux actions qui se font séparément (« Appeler la banque et envoyer le dossier ») : "title" garde la première, "also" donne un titre pour chacune des autres. Une seule course ou un seul appel ne se sépare pas.
Un bon titre :
- est un verbe à l'infinitif suivi de mots-clés, jamais une phrase : les petits mots inutiles sautent (« Réserver train Ait Baha », « Rappeler garage devis ») ;
- se comprend seul, sans ouvrir la tâche ; 2 à 6 mots, ${MAX_TITLE} signes au plus ;
- garde ce qui distingue la tâche : le lieu, la personne, ou le jour de la chose réservée (« du 31 »). Une seule action par titre ;
- ne contient ni téléphone, ni adresse, ni « où » ou « comment » faire, ni la date limite, ni le nom du projet : tout ça est déjà sur la carte ou dans les détails ;
- n'invente rien : chaque nom et chaque nombre vient du titre ou des détails. Si tu ne comprends pas de quoi il s'agit, ne renvoie pas la tâche.`

const TRIP_SYSTEM = `Tu rends utilisables les tâches d'un voyage dans une app de tâches en français. Elles ont été tirées d'un carnet, souvent avec un bout de phrase pour titre : on ne sait ni quoi, ni où, ni pour quand. Le carnet est donné : retrouve dans sa première page et dans ses jours de quoi parle chaque tâche.
Réponds en JSON seul : {"tasks":[{"n":1,"into":[{"title":"…","place":"…","on":"AAAA-MM-JJ","by":"AAAA-MM-JJ"}]}]}, une entrée par tâche « À revoir ».
"into" : une entrée par action. « Réserver le dîner du 31 et la randonnée du 29 » = deux entrées. « Demander aussi les nuits du 2 et du 3 » auprès du même hôtel, dans le même message = une seule.
 - "title" : verbe à l'infinitif, puis la chose exacte, comprise sans ouvrir la tâche ni le carnet. Des mots-clés, pas une phrase : ${MAX_TITLE} signes au plus. Un transport dit d'où et vers où (« Réserver train Beni Mellal → Ait Baha »). Un hôtel dit son nom et les nuits. Une activité dit laquelle. Jamais le moyen de réserver (application, téléphone, agence) à la place de la chose : « Réserver le billet ONX Ticket » est mauvais, ONX Ticket est l'application.
 - "place" : la ville ou l'étape où la chose a lieu (le départ, pour un transport).
 - "on" : le jour où la chose a lieu (le train, la nuit, le dîner), lu dans le carnet.
 - "by" : la date avant laquelle il faut agir, seulement si le carnet la dit.
 - Une action déjà couverte par une autre tâche de la liste : {"same":<numéro de cette tâche>} à la place.
N'invente rien : chaque nom, nombre et date vient du carnet. Un champ inconnu est absent. Une tâche que le carnet n'explique pas : "into":[].`

const numbers = (s: string): string[] => (s.match(/\d+/g) ?? []).map((n) => String(Number(n)))
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** Le titre proposé, s'il tient ses promesses : court, une action, aucun nombre inventé. */
export function checkedTitle(raw: unknown, task: Pick<Task, 'title' | 'details'>): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.replace(/\s+/g, ' ').replace(/^["«\s]+|["»\s.;,]+$/g, '').trim()
  if (t.length < 6 || !VERB.test(t) || unclearTitle(t)) return null
  const known = new Set(numbers(`${task.title} ${task.details ?? ''}`))
  if (numbers(t).some((n) => !known.has(n))) return null
  return t[0].toLocaleUpperCase('fr') + t.slice(1)
}

/** La place d'une tâche dans son carnet : la version suivante du PDF devra reconnaître le nouveau titre. */
function tripKeys(trips: Record<string, TripRecord>): Map<string, { trip: string; todo: string }> {
  return new Map(Object.entries(trips).flatMap(([trip, r]) => Object.entries(r.tasks ?? {}).map(([todo, id]) => [id, { trip, todo }] as const)))
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const at20 = (day: string, back = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d - back, 20) }

/** Ce que l'IA relit : la première page (le PDF, sinon la note « L'essentiel »), puis les jours qui restent. */
async function tripText(rec: TripRecord, now: Date): Promise<string> {
  const pdf = rec.pdfId ? await import('./noteText').then((m) => m.attachmentText(rec.pdfId!)).catch(() => null) : null
  const first = pdf?.text ?? (rec.notes.essentiel ? (await currentDb().notes.get(rec.notes.essentiel))?.body : '') ?? ''
  const today = ymd(now)
  const days = (rec.days ?? []).filter((d) => d.date >= today)
    .map((d) => `${d.date} (${d.label}), ${d.place ?? '?'} : ${d.title}\n${(d.body ?? '').slice(0, 1200)}`).join('\n\n')
  return `Carnet « ${rec.title} »${rec.start ? `, du ${rec.start} au ${rec.end}` : ''}\n\nPREMIÈRE PAGE\n${first.slice(0, 8000)}\n\nJOUR PAR JOUR\n${days.slice(0, 18_000)}`
}

interface Part { title: string; deadline?: string }

/** Une action lue dans le carnet, vérifiée : rien d'inventé, et le titre dit la ville et le jour. */
export function tripPart(raw: unknown, source: string, trip: Pick<TripRecord, 'start' | 'end'>, now: Date): Part | null {
  const o = (raw ?? {}) as Record<string, unknown>
  if (typeof o.title !== 'string') return null
  const title = o.title.replace(/\s+/g, ' ').replace(/^["«\s]+|["»\s.;,]+$/g, '').trim()
  if (title.length < 6 || title.length > 80 || !VERB.test(title) || PHONE.test(title) || twoActions(title)) return null
  const text = ` ${norm(source)} `
  const known = new Set(numbers(source))
  if (numbers(title).some((n) => !known.has(n))) return null
  // Un nom propre absent du carnet est une invention
  if ((title.slice(1).match(/\p{Lu}[\p{L}'’-]{2,}/gu) ?? []).some((w) => !text.includes(norm(w)))) return null
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && known.has(String(+v.slice(8))) ? v : undefined)
  const on = ((d) => (d && (!trip.start || d >= trip.start) && (!trip.end || d <= trip.end) ? d : undefined))(day(o.on))
  const by = ((d) => (d && (!trip.end || d <= trip.end) && (!on || d <= on) ? d : undefined))(day(o.by))
  const place = typeof o.place === 'string' && norm(o.place) && text.includes(` ${norm(o.place)} `) && !` ${norm(title)} `.includes(` ${norm(o.place)} `) ? o.place.trim().slice(0, 40) : ''
  const when = on && !numbers(title).includes(String(+on.slice(8))) ? dayLabel(on) : ''
  const tail = [place, when].filter(Boolean).join(', ')
  const today = ymd(now)
  // Sans date dite par le carnet : la veille au soir, au plus tôt ce soir
  const limit = by && by >= today ? at20(by) : on && on >= today ? new Date(Math.max(at20(on, 1).getTime(), at20(today).getTime())) : undefined
  return { title: `${title[0].toLocaleUpperCase('fr')}${title.slice(1)}${tail ? ` — ${tail}` : ''}`, ...(limit ? { deadline: limit.toISOString() } : {}) }
}

let running: Promise<JarvisResult | null> | null = null
let restUntil = 0

/** Un seul passage à la fois. null : tout est déjà clair, ou l'IA n'est pas là (ce sera pour la prochaine ouverture). */
export function clearTitles(deps: { now?: Date; ep?: AiEndpoint | null; fetchImpl?: typeof fetch } = {}): Promise<JarvisResult | null> {
  running ??= pass(deps).finally(() => { running = null })
  return running
}

interface Change { task: Task; parts: Part[] }

async function pass(deps: { now?: Date; ep?: AiEndpoint | null; fetchImpl?: typeof fetch }): Promise<JarvisResult | null> {
  const now = deps.now ?? new Date()
  if (deps.ep === undefined && (Date.now() < restUntil || (typeof navigator !== 'undefined' && navigator.onLine === false))) return null
  const db = currentDb()
  const seen = (await getMeta<Seen>(SEEN)) ?? {}
  const trips = await getTrips()
  const where = tripKeys(trips)
  const { files, trips: lockedTrips } = await aiBlocked()
  const open = (await db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).toArray())
  // Une tâche rangée dans le projet d'un voyage sans venir de son carnet : il aide aussi à la comprendre
  const near = (t: Task): string | undefined => (where.get(t.id) || !t.projectId ? undefined
    : Object.values(trips).filter((r) => r.projectId === t.projectId && !lockedTrips.has(r.key) && (!r.end || r.end >= ymd(now))).sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0]?.key)
  const about = (t: Task) => where.get(t.id)?.trip ?? near(t)
  const again = (s: Seen[string]) => (s.tries ?? 0) > 0 && s.tries! < TRIES
  const todo = open.filter((t) => {
    const at = where.get(t.id)
    if ((at && lockedTrips.has(at.trip)) || t.attachmentIds?.some((id) => files.has(id))) return false
    const s = seen[t.id]
    if (at) {
      // Renommée par toi, ou remise avec Annuler : elle reste. Sinon chaque tâche du carnet est relue une fois avec lui
      if ((trips[at.trip].taskTitles?.[at.todo] ?? t.title) !== t.title) return false
      if (!s?.titles.includes(t.title)) return true
      return s.titles.at(-1) === t.title && (s.v !== 2 || (!s.k && tooLong(t.title)) || again(s))
    }
    // Un titre que Jarvis avait réécrit sans le carnet
    if (s && s.v !== 2 && s.titles.length > 1 && s.titles.at(-1) === t.title && near(t)) return true
    if (!unclearTitle(t.title) && !twoActions(t.title)) return false
    // Un autre titre : tapé par toi, il reste
    return !s || (s.titles.at(-1) === t.title && !s.k) || (s.titles.includes(t.title) && again(s))
  })
  if (!todo.length) return null
  const R = await import('./run')
  const ep = deps.ep === undefined ? await R.aiEndpoint() : deps.ep
  if (!ep) return null

  const { aiText } = await import('./notesAi')
  const ask = async (system: string, user: string, key: 'titles' | 'tasks', trip: boolean): Promise<Array<Record<string, unknown>>> => {
    // Retrouver de quel train on parle demande de croiser deux pages : le modèle fort, une fois par version du carnet
    const raw = await aiText(ep, system, user, { json: true, maxTokens: trip ? 5000 : 1500, tier: trip ? 'heavy' : 'fast', feature: 'hygiene', fetchImpl: deps.fetchImpl })
    const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Record<string, unknown>
    if (!Array.isArray(j[key])) throw new Error('réponse illisible')
    await R.bumpAiCount()
    return (j[key] as unknown[]).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
  }
  const taken = new Set(open.map((t) => norm(t.title)))
  const changes: Change[] = []
  /** Garde ce qui a été vu. `ok` : les actions retenues ; [] : doublon ; null : rien de bon. */
  const settle = (t: Task, ok: Part[] | null, refused: boolean, trip: boolean) => {
    const before = seen[t.id]
    const fresh = !before?.k || (trip && before.v !== 2)
    seen[t.id] = { titles: [...new Set([...(before?.titles ?? []).filter((x) => x !== t.title), t.title, ...(ok?.[0] ? [ok[0].title] : [])])].slice(-6), k: 1, ...(trip ? { v: 2 as const } : {}), ...(refused ? { tries: (fresh ? 0 : before?.tries ?? 0) + 1 } : {}) }
    if (ok && !(ok.length === 1 && ok[0].title === t.title && !ok[0].deadline)) changes.push({ task: t, parts: ok })
  }
  const line = (t: Task, n: number, max: number) => [`${n}. titre : ${t.title.slice(0, 400)}`, t.details ? `   details : ${t.details.replace(/\s+/g, ' ').slice(0, max)}` : ''].filter(Boolean).join('\n')

  try {
    const byTrip = new Map<string, Task[]>()
    for (const t of todo) { const key = about(t); if (key) byTrip.set(key, [...(byTrip.get(key) ?? []), t]) }
    for (const [key, all] of byTrip) {
      const mine = all.slice(0, BATCH)
      const others = open.filter((t) => about(t) === key && !mine.includes(t)).slice(0, BATCH)
      const list = [...mine, ...others]
      const text = await tripText(trips[key], now)
      const got = await ask(TRIP_SYSTEM, `${text}\n\nÀ REVOIR (aujourd'hui : ${ymd(now)})\n${mine.map((t, i) => line(t, i + 1, 700)).join('\n')}${others.length ? `\n\nDÉJÀ REVUES (pour repérer les doublons)\n${others.map((t, i) => line(t, mine.length + i + 1, 0)).join('\n')}` : ''}`, 'tasks', true)
      const removed = new Set<Task>()
      for (const [i, t] of mine.entries()) {
        const answer = got.find((x) => Number(x.n) === i + 1)
        const into = Array.isArray(answer?.into) ? (answer.into as unknown[]).slice(0, 4) : []
        // Déjà couverte par une autre tâche, qui reste
        const same = into.map((x) => list[Number((x as { same?: unknown } | null)?.same) - 1]).filter((x) => x && x !== t && !removed.has(x))
        const parts = into.map((x) => tripPart(x, `${text}\n${t.title}\n${t.details ?? ''}`, trips[key], now)).filter((x): x is Part => Boolean(x))
        const good = parts.filter((p, n) => norm(p.title) === norm(t.title) || (!taken.has(norm(p.title)) && parts.findIndex((q) => norm(q.title) === norm(p.title)) === n))
        // Une action perdue (refusée) : on ne sépare pas à moitié
        const whole = into.length > 0 && good.length + same.length === into.length
        if (whole && !good.length) removed.add(t)
        for (const p of whole ? good : []) taken.add(norm(p.title))
        settle(t, whole ? good : null, into.length > 0 && !whole, true)
      }
    }
    const loose = todo.filter((t) => !about(t)).slice(0, BATCH)
    if (loose.length) {
      const projects = new Map((await db.projects.toArray()).map((p) => [p.id, p.name]))
      const got = await ask(SYSTEM, loose.map((t, i) => `${line(t, i + 1, 700)}${t.projectId && projects.get(t.projectId) ? `\n   projet : ${projects.get(t.projectId)}` : ''}`).join('\n'), 'titles', false)
      for (const [i, t] of loose.entries()) {
        const answer = got.find((x) => Number(x.n) === i + 1)
        const raw = answer ? [answer.title, ...(Array.isArray(answer.also) ? answer.also.slice(0, 3) : [])] : []
        const titles = raw.map((x) => checkedTitle(x, t)).filter((x): x is string => Boolean(x) && !twoActions(x!) && !taken.has(norm(x!)))
        const ok = raw.length > 0 && titles.length === raw.length && new Set(titles.map(norm)).size === raw.length
        for (const x of ok ? titles : []) taken.add(norm(x))
        settle(t, ok ? titles.map((title) => ({ title })) : null, raw.length > 0 && !ok, false)
      }
    }
  } catch (e) {
    // Quota, coupure : on laisse passer une demi-heure ; ce qui est déjà lu est gardé
    restUntil = Date.now() + 30 * 60_000
    await R.noteAiError(e)
  }

  const alive = new Set((await db.tasks.toCollection().primaryKeys()) as string[])
  await setMeta(SEEN, Object.fromEntries(Object.entries(seen).filter(([id]) => alive.has(id))))
  if (!changes.length) return null

  return R.journaled('Titres de tâches relus', { source: 'auto', now }, async () => {
    const log = new UndoLog()
    const done: string[] = []
    let split = 0
    let doubles = 0
    if (changes.some((c) => where.has(c.task.id))) await log.track(db.meta as never, 'trips')
    const fresh = await getTrips()
    let touched = false
    for (const { task, parts } of changes) {
      const cur = await db.tasks.get(task.id)
      // Changée, faite ou supprimée pendant que l'IA lisait : elle reste comme elle est
      if (!cur || cur.deletedAt || cur.status === 'done' || cur.title !== task.title) continue
      await log.track(db.tasks as never, task.id)
      const at = where.get(task.id)
      const rec = at && fresh[at.trip]
      if (!parts.length) {
        await db.tasks.update(task.id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() })
        doubles++
        continue
      }
      // La phrase d'un carnet est déjà dans les détails ; ailleurs, l'ancien titre y est gardé
      const keep = rec || norm(cur.details ?? '').includes(norm(cur.title)) ? cur.details : [cur.details, `Titre d’origine : ${cur.title}`].filter(Boolean).join('\n')
      const dated = Boolean(cur.hardDeadline || cur.dueAt || cur.windowEnd)
      const from = at ? rec?.clear?.[at.todo]?.from ?? cur.title : cur.title
      const note = (key: string, p: Part, id: string) => {
        if (!rec) return
        rec.tasks = { ...rec.tasks, [key]: id }
        rec.taskTitles = { ...rec.taskTitles, [key]: p.title }
        rec.clear = { ...rec.clear, [key]: { from, to: p.title, ...(!dated && p.deadline ? { deadline: p.deadline } : {}) } }
        touched = true
      }
      for (const [n, p] of parts.entries()) {
        const limit = !dated && p.deadline ? { hardDeadline: p.deadline } : {}
        if (n === 0) {
          await db.tasks.update(task.id, { title: p.title, ...limit, ...(keep !== cur.details ? { details: keep } : {}), updatedAt: now.toISOString() })
          if (at) note(at.todo, p, task.id)
        } else {
          const id = await createTask({ title: p.title, details: keep, projectId: cur.projectId, stageId: cur.stageId, tags: cur.tags, dueAt: cur.dueAt, hardDeadline: cur.hardDeadline, windowStart: cur.windowStart, windowEnd: cur.windowEnd, ...limit }, log)
          await db.tasks.update(id, { importance: cur.importance, importanceSource: cur.importanceSource, urgency: cur.urgency, urgencySource: cur.urgencySource })
          if (at) note(`${at.todo}#${n + 1}`, p, id)
          seen[id] = { titles: [p.title], v: 2, k: 1 }
          split++
        }
        done.push(p.title)
      }
    }
    if (touched) await setMeta('trips', fresh)
    if (split) await setMeta(SEEN, seen)
    if (!done.length && !doubles) return { ok: false, message: 'Aucun titre à changer' }
    const s = (n: number) => (n > 1 ? 's' : '')
    const clearer = done.length - split
    const what = [clearer ? `${clearer} tâche${s(clearer)} rendue${s(clearer)} plus claire${s(clearer)}` : '', split ? `${split} action${s(split)} séparée${s(split)}` : '', doubles ? `${doubles} doublon${s(doubles)} retiré${s(doubles)}` : ''].filter(Boolean).join(', ')
    return { ok: true, ai: true, message: `${what}${done.length ? ` : « ${done[0]} »${done.length > 1 ? '…' : ''}` : ''}`, undo: () => log.undo() }
  }).then((r) => (r.ok ? r : null))
}
