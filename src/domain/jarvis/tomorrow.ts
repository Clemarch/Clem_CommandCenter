/**
 * V0.79 : préparer le lendemain en voyage : heure du départ, billets, nuit, adresses, météo, argent liquide.
 * Tout vient de ce que le Cockpit sait déjà et se lit sans réseau ; seule la météo se télécharge, puis se garde.
 * Rien n'est deviné : une ligne qui n'est écrite nulle part n'apparaît pas.
 */
import { addDays, format } from 'date-fns'
import { stripAccents } from '../../lib/text'
import { currentDb, getMeta, setMeta } from '../actions'
import { agendaEvents } from '../calendar'
import { listDocs, type DocEntry } from '../docs'
import { forecast, geocode, type GeoPoint, type Hourly } from '../life/weather'
import { isTransport, tripOn } from '../program'
import type { CalEvent } from '../rules/dashboard'
import { getTrips } from '../tripImport'
import { addressesAhead, addressLine } from './addresses'

export type PrepKind = 'ride' | 'first' | 'ticket' | 'weather' | 'sleep' | 'address' | 'cash' | 'task'
export interface PrepLine { kind: PrepKind; text: string; /** Le document à ouvrir. */ docId?: string; /** Verrouillé : montré ici, jamais envoyé. */ locked?: true; taskId?: string }
export interface Prep { date: string; place?: string; title: string; lines: PrepLine[] }

const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const clock = (iso: string) => { const d = new Date(iso); return `${d.getHours()}h${d.getMinutes() ? String(d.getMinutes()).padStart(2, '0') : ''}` }
const hour = (t: string) => t.replace(':', 'h').replace(/^0(?=\d)/, '').replace(/h00$/, 'h')

const CASH = /\b(?:especes?|liquide|cash|distributeurs?|atm|payer sur place|paiement sur place|a regler sur place)\b/
/** Les phrases du carnet qui parlent d'argent liquide, telles qu'écrites. */
export function cashLines(text: string): string[] {
  return text.split(/\n|(?<=[.!?])\s+/).map((s) => s.replace(/^[\s>*•#-]+|[*_`]+/g, '').trim())
    .filter((s) => s.length > 3 && CASH.test(stripAccents(s.toLowerCase()))).map((s) => (s.length > 160 ? `${s.slice(0, 159)}…` : s)).slice(0, 3)
}

/** « 24 à 31 °C, pluie probable (70 %) l'après-midi » : le temps d'un jour, d'après des heures locales. */
export function dayWeather(h: Hourly, date: string): string | null {
  const idx = h.time.flatMap((t, i) => (t.startsWith(date) && +t.slice(11, 13) >= 7 && +t.slice(11, 13) <= 21 ? [i] : []))
  if (idx.length < 6) return null
  const temps = idx.map((i) => h.temperature_2m[i])
  const rain = (i: number) => h.precipitation_probability[i] ?? 0
  const top = Math.max(...idx.map(rain))
  const wind = Math.max(...idx.map((i) => h.wind_speed_10m[i] ?? 0))
  const wet = idx.filter((i) => rain(i) >= Math.max(50, top - 15)).map((i) => +h.time[i].slice(11, 13))
  const when = !wet.length ? '' : wet.every((x) => x < 12) ? ' le matin' : wet.every((x) => x >= 12 && x < 18) ? ' l’après-midi' : wet.every((x) => x >= 18) ? ' le soir' : ''
  return [`${Math.round(Math.min(...temps))} à ${Math.round(Math.max(...temps))} °C`, top >= 50 ? `pluie probable (${Math.round(top)} %)${when}` : top >= 25 ? 'averses possibles' : 'sans pluie annoncée', wind >= 45 ? `vent fort (${Math.round(wind)} km/h)` : '']
    .filter(Boolean).join(', ')
}

const WEATHER = 'prepWeather'
type Kept = Record<string, { at: string; text: string; geo?: GeoPoint }>
const keyOf = (place: string, date: string) => `${stripAccents(place.toLowerCase())}@${date}`

/** Météo des étapes de demain et d'après-demain, gardée pour la lire sans réseau. Seul le nom de la ville part. */
export async function refreshPrepWeather(now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const trips = Object.values(await getTrips())
  const kept = (await getMeta<Kept>(WEATHER)) ?? {}
  const next: Kept = Object.fromEntries(Object.entries(kept).filter(([k]) => k.split('@')[1] >= ymd(now)))
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  for (const n of [0, 1, 2]) {
    const date = ymd(addDays(now, n))
    const place = tripOn(trips, date)?.days?.find((d) => d.date === date)?.place
    if (!place) continue
    const k = keyOf(place, date)
    if (next[k] && now.getTime() - Date.parse(next[k].at) < 3 * 3600_000) continue
    try {
      const geo = Object.entries(next).find(([x, v]) => x.startsWith(`${k.split('@')[0]}@`) && v.geo)?.[1].geo ?? await geocode(place, fetchImpl, tz)
      const h = geo && await forecast(geo, fetchImpl)
      const text = h && dayWeather(h, date)
      // Ville introuvable : gardé aussi, pour ne pas la chercher à chaque synchro
      next[k] = { at: now.toISOString(), text: text || '', ...(geo ? { geo } : {}) }
    } catch { return }
  }
  if (JSON.stringify(next) !== JSON.stringify(kept)) await setMeta(WEATHER, next)
}

const isPass = (d: DocEntry) => !d.trip && !d.card.done && (d.type === 'ticket' || d.type === 'booking' || Boolean(d.card.about))

/** Tout ce qu'il faut avoir en tête pour ce jour de voyage. null : pas en voyage ce jour-là. */
export async function prepDay(date: string, now: Date = new Date()): Promise<Prep | null> {
  const trip = tripOn(Object.values(await getTrips()), date)
  const day = trip?.days?.find((d) => d.date === date)
  if (!trip || !day) return null
  const [events, docs, stays, weather, tasks] = await Promise.all([
    agendaEvents(), listDocs(now).catch(() => [] as DocEntry[]), addressesAhead(now).catch(() => []), getMeta<Kept>(WEATHER),
    currentDb().tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task' && Boolean(t.dueAt) && ymd(new Date(t.dueAt!)) === date).toArray(),
  ])
  const lines: PrepLine[] = []
  const mine = events.filter((e: CalEvent) => !e.allDay && ymd(new Date(e.start)) === date && !/^(?:deep|cctask):/.test(e.id) && !/^(?:apr[èe]s-midi|matin[ée]?e?|soir[ée]?e?|journ[ée]e|temps) libre/i.test(e.title)).sort((a, b) => a.start.localeCompare(b.start))
  const rides = mine.filter((e) => isTransport(e.title))
  if (mine[0] && !rides.includes(mine[0])) lines.push({ kind: 'first', text: `Premier rendez-vous à ${clock(mine[0].start)} : ${mine[0].title}` })
  for (const r of rides.slice(0, 3)) lines.push({ kind: 'ride', text: `Départ à ${clock(r.start)} : ${r.title}${r.location ? `, ${r.location}` : ''}` })
  for (const d of docs.filter(isPass)) {
    const x = d.dates.find((y) => y.day === date && !y.deadline)
    if (x) lines.push({ kind: 'ticket', text: `${d.title}${x.time ? ` · ${hour(x.time)}` : ''}${d.ref ? ` · réf. ${d.ref}` : ''}`, docId: d.id, ...(d.card.locked || d.type === 'health' || d.type === 'admin' ? { locked: true as const } : {}) })
  }
  const w = day.place && weather?.[keyOf(day.place, date)]
  if (w && w.text) lines.push({ kind: 'weather', text: w.text })
  const booked = events.find((e) => /h[oô]tel|hostel|auberge|airbnb|check-?in|guest ?house|resort/i.test(e.title) && ymd(new Date(e.start)) <= date && ymd(new Date(e.end)) >= date && e.location)
  const sleep = [day.sleep, booked?.location].filter(Boolean).join(', ')
  if (sleep) lines.push({ kind: 'sleep', text: sleep })
  for (const e of mine.filter((x) => x.location && !rides.includes(x)).slice(0, 4)) lines.push({ kind: 'address', text: `${e.title} : ${e.location}` })
  const stay = day.place && stays.find((s) => s.day === date || stripAccents(s.place.toLowerCase()) === stripAccents(day.place!.toLowerCase()))
  if (stay) lines.push({ kind: 'address', text: `${addressLine(stay)} à ${stay.place}` })
  for (const c of cashLines(day.body ?? '')) lines.push({ kind: 'cash', text: c })
  for (const t of tasks.slice(0, 5)) lines.push({ kind: CASH.test(stripAccents(t.title.toLowerCase())) ? 'cash' : 'task', text: t.title, taskId: t.id })
  return { date, ...(day.place ? { place: day.place } : {}), title: day.title, lines }
}

/** Le jour à préparer : demain dès 16 h, aujourd'hui jusqu'à 10 h. */
export const prepTarget = (now: Date): string | null => (now.getHours() >= 16 ? ymd(addDays(now, 1)) : now.getHours() < 10 ? ymd(now) : null)
