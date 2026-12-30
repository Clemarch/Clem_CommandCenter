/**
 * « Rappelle-moi de retirer de l'argent quand j'arrive dans la prochaine ville » (V0.72) : l'heure d'arrivée est déjà
 * connue, dans le Calendrier (un billet passe devant) ou dans le guide. Lue sur l'iPhone, sans IA ; rien n'est inventé :
 * sans arrivée connue, la phrase suit le chemin normal.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../../lib/text'
import { currentDb, getMeta, setMeta, updateTask } from '../actions'
import { agendaEvents } from '../calendar'
import { isTransport } from '../program'
import type { CalEvent } from '../rules/dashboard'
import { getTrips } from '../tripImport'
import type { Command } from './parse'

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()

const WHEN = '(?:quand|d[èe]s que|lorsque|une fois que|au moment o[uù])\\s+(?:j|je|on|nous)\\s*[\'’]?\\s*(?:arriv\\p{L}*|(?:suis|serai|est|sera|sommes|serons)(?:\\s+arriv\\p{L}*)?)|en arrivant|(?:à|a) (?:l[\'’]|mon |notre )arriv[ée]e'
const PLACE = '(?:\\s+(?:dans|à|a|au|aux|en|sur|de|du)\\s*(?:la |le |l[\'’]|les )?(.+?))?'
const ASK = '(?:rappelle|rappeler|fais|pense|dis)(?:[- ]?(?:moi|nous))?(?:[- ]?(?:y|le))?(?:\\s+(?:un rappel|penser))?\\s+(?:de |d[\'’]|à |a |pour )'
/** « rappelle-moi de X quand j'arrive à Y », ou « quand j'arrive à Y, rappelle-moi de X ». */
const AFTER = new RegExp(`^${ASK}(.+?)\\s*,?\\s+(?:${WHEN})${PLACE}\\s*[.!]?$`, 'iu')
const BEFORE = new RegExp(`^(?:${WHEN})${PLACE}\\s*,?\\s+${ASK}(.+?)\\s*[.!]?$`, 'iu')
const NEXT = /^(?:(?:prochaine?|suivante?|nouvelle) (?:ville|etape|destination|endroit|lieu|arret)|(?:ville|etape|destination) (?:suivante|prochaine|d apres))$/

export function parseArrival(text: string): { what: string; place?: string } | null {
  const t = text.trim().replace(/^(?:ok |dis )?jarvis[ ,]+/i, '')
  const a = t.match(AFTER)
  const b = a ? null : t.match(BEFORE)
  const what = (a?.[1] ?? b?.[2])?.trim()
  const said = (a?.[2] ?? b?.[1])?.trim()
  if (!what || what.length < 3) return null
  return { what, ...(said && !NEXT.test(plain(said)) ? { place: said } : {}) }
}

/** Où mène ce trajet : après la flèche, sinon « pour … », « vers … ». */
function destination(title: string): string | undefined {
  const m = title.match(/.*(?:→|➔|->|–>)\s*([^,(;:·]+)/) ?? title.match(/.*\b(?:pour|vers|jusqu['’](?:à|a))\s+([\p{Lu}][^,(;:·]*)/u)
  return m?.[1].trim().replace(/\s+/g, ' ') || undefined
}

export interface Arrival { at: Date; place: string; how: string; exact: boolean; /** Trajet sans heure d'arrivée écrite. */ guess?: true; projectId?: string }

const LINKS = 'arrivalTasks'
type Links = Record<string, { place: string; at: string }>

/** Le rappel reste attaché à l'arrivée : si le trajet change d'heure, il suit. */
export async function linkArrival(taskId: string, place: string, at: string): Promise<void> {
  await setMeta(LINKS, { ...((await getMeta<Links>(LINKS)) ?? {}), [taskId]: { place, at } })
}

/** V0.73 : les rappels d'arrivée dont le trajet a bougé sont remis à l'heure. Celui que tu as déplacé toi-même est laissé. */
export async function followArrivals(now: Date = new Date()): Promise<string[]> {
  const links = (await getMeta<Links>(LINKS)) ?? {}
  if (!Object.keys(links).length) return []
  const all = await arrivals(now)
  const next: Links = {}
  const moved: string[] = []
  for (const [id, l] of Object.entries(links)) {
    const t = await currentDb().tasks.get(id)
    if (!t || t.deletedAt || t.status !== 'active' || t.dueAt !== l.at || new Date(l.at) < now) continue
    const gap = (a: Arrival) => Math.abs(a.at.getTime() - Date.parse(l.at))
    const hit = all.filter((a) => same(a.place, l.place) && gap(a) <= 4 * 864e5).sort((a, b) => gap(a) - gap(b))[0]
    if (!hit || gap(hit) < 5 * 60_000) { next[id] = l; continue }
    const at = hit.at.toISOString()
    await updateTask(id, { dueAt: at, details: detailsOf(hit) })
    next[id] = { place: l.place, at }
    moved.push(t.title)
  }
  if (JSON.stringify(next) !== JSON.stringify(links)) await setMeta(LINKS, next)
  return moved
}

/** Les arrivées à venir : la fin de chaque trajet, puis les étapes du guide sans trajet à l'heure. */
export async function arrivals(now: Date): Promise<Arrival[]> {
  const events = (await agendaEvents()).filter((e: CalEvent) => !e.allDay && new Date(e.end) > now)
  const trips = Object.values(await getTrips()).filter((t) => t.start && t.end)
  const projectAt = (day: string) => trips.filter((t) => t.start! <= day && day <= t.end!).sort((a, b) => b.start!.localeCompare(a.start!))[0]?.projectId
  const out: Arrival[] = []
  for (const e of events) {
    const place = destination(e.title)
    if (!place || !(isTransport(e.title) || /→|➔|->/.test(e.title))) continue
    const at = new Date(e.end)
    const projectId = projectAt(format(at, 'yyyy-MM-dd'))
    out.push({ at, place, how: e.title, exact: true, ...(e.guess ? { guess: true as const } : {}), ...(projectId ? { projectId } : {}) })
  }
  const today = format(now, 'yyyy-MM-dd')
  for (const t of trips) {
    let before: string | undefined
    for (const d of [...(t.days ?? [])].sort((a, b) => a.date.localeCompare(b.date))) {
      const moved = d.place && before && plain(d.place) !== plain(before)
      if (d.place && (moved || !before) && d.date > today && !out.some((a) => same(a.place, d.place!) && Math.abs(a.at.getTime() - Date.parse(`${d.date}T12:00`)) < 36 * 36e5)) {
        out.push({ at: new Date(`${d.date}T12:00`), place: d.place, how: d.title, exact: false, projectId: t.projectId })
      }
      before = d.place ?? before
    }
  }
  // Une ville entière posée en « toute la journée » dans le Calendrier
  for (const e of (await agendaEvents()).filter((x) => x.allDay && new Date(x.start) > now)) if (!out.some((a) => same(a.place, e.title))) out.push({ at: new Date(`${format(new Date(e.start), 'yyyy-MM-dd')}T12:00`), place: e.title, how: 'Calendrier', exact: false })
  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

function same(a: string, b: string): boolean {
  const x = ` ${plain(a)} `; const y = ` ${plain(b)} `
  return x.trim() !== '' && y.trim() !== '' && (x.includes(y) || y.includes(x))
}

export async function arrivalReminder(text: string, now: Date): Promise<Extract<Command, { kind: 'task' }> | null> {
  const p = parseArrival(text)
  if (!p) return null
  const all = await arrivals(now)
  // Sans nom de ville, un jour férié ou un anniversaire « toute la journée » n'est pas une étape
  const hit = p.place ? all.find((a) => same(a.place, p.place!)) : all.find((a) => a.how !== 'Calendrier')
  if (!hit) return null
  const title = p.what[0].toUpperCase() + p.what.slice(1)
  return {
    kind: 'task', title: `${title} (${hit.place})`.slice(0, 120), dueAt: hit.at.toISOString(), tags: [],
    details: detailsOf(hit), arrival: hit.place,
    ...(hit.projectId ? { projectId: hit.projectId } : {}),
  }
}

const detailsOf = (hit: Arrival): string => (hit.exact
  ? `À l’arrivée à ${hit.place}, ${format(hit.at, "EEEE d MMMM 'à' H'h'mm", { locale: fr })} : ${hit.how}${hit.guess ? '. Heure d’arrivée estimée : elle n’est pas écrite dans le guide.' : ''}`
  : `En arrivant à ${hit.place}, le ${format(hit.at, 'EEEE d MMMM', { locale: fr })}. L’heure d’arrivée n’est écrite nulle part : midi par défaut.`)
