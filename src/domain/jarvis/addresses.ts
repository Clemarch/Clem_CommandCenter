/**
 * V0.78 : tu arrives quelque part : les adresses que tu y as gardées reviennent d'elles-mêmes. Tout se lit sur l'iPhone, sans
 * réseau ni IA. « Près de ton hôtel » n'est dit que si l'adresse partage une rue ou un quartier avec lui.
 */
import { addDays, format } from 'date-fns'
import type { ListItem } from '../../db/types'
import { stripAccents } from '../../lib/text'
import { currentDb, getMeta, setMeta } from '../actions'
import { agendaEvents } from '../calendar'
import { namesPlace } from '../program'
import { getTrips } from '../tripImport'
import { arrivals } from './arrival'
import type { JarvisResult } from './run'

export interface KeptAddress { id: string; text: string; list: string; address?: string; hours?: string; price?: string; summary?: string; url?: string; near: boolean }
export interface PlaceStay { place: string; /** Jour d'arrivée, ou aujourd'hui si tu y es. */ day: string; here: boolean; hotel?: string; items: KeptAddress[] }

const COMMON = new Set(['hotel', 'hostel', 'auberge', 'guesthouse', 'guest', 'house', 'resort', 'chez', 'nuit', 'avenue', 'boulevard', 'place', 'street', 'road', 'thanon', 'quai', 'chemin', 'route', 'centre', 'center', 'ville', 'old', 'town', 'city', 'airbnb', 'appartement', 'tambon', 'amphoe', 'district', 'quartier', 'near', 'pres', 'cafe', 'restaurant', 'the', 'and', 'des', 'les', 'une', 'pour'])
const words = (s: string) => new Set(stripAccents(s.toLowerCase()).split(/[^\p{L}]+/u).filter((w) => w.length >= 4 && !COMMON.has(w)))

/** Une rue ou un quartier en commun, le nom de la ville et du pays mis à part. */
export function nearHotel(address: string | undefined, hotel: string | undefined, place: string): boolean {
  if (!address || !hotel) return false
  const city = words(place)
  const a = words(address)
  // Le pays et la région finissent souvent l'adresse : ils ne disent pas que c'est à côté
  const last = words(address.split(',').at(-1) ?? '')
  const tail = address.includes(',') ? last : new Set<string>()
  return [...words(hotel)].some((w) => a.has(w) && !city.has(w) && !tail.has(w))
}

const isAddress = (i: ListItem, list: string, place: string) =>
  (i.kind === 'place' || i.info?.address ? namesPlace([i.text, i.info?.address, i.info?.where, i.summary, list].filter(Boolean).join(' · '), place) : namesPlace(list, place) && /lieu|resto|caf[ée]|adresse|recommand|visiter|voir|bar\b|bars\b/i.test(list))

/** Où tu es, et où tu arrives d'ici deux jours. */
async function stays(now: Date): Promise<Array<Omit<PlaceStay, 'items'>>> {
  const today = format(now, 'yyyy-MM-dd')
  const until = addDays(now, 2)
  const trips = Object.values(await getTrips())
  const events = await agendaEvents().catch(() => [])
  const out: Array<Omit<PlaceStay, 'items'>> = []
  const add = (place: string, day: string, here: boolean) => {
    if (out.some((s) => namesPlace(s.place, place) || namesPlace(place, s.place))) return
    const sleep = trips.flatMap((t) => t.days ?? []).find((d) => d.date === day && d.sleep)?.sleep
    // Une réservation d'hôtel dans l'agenda dit souvent l'adresse complète
    const booked = events.find((e) => /h[oô]tel|hostel|auberge|airbnb|check-?in|guest ?house|resort/i.test(e.title) && e.start.slice(0, 10) <= day && format(new Date(e.end), 'yyyy-MM-dd') >= day)
    const hotel = [sleep, booked && [booked.title, (booked as { location?: string }).location].filter(Boolean).join(' ')].filter(Boolean).join(' ')
    out.push({ place, day, here, ...(hotel ? { hotel } : {}) })
  }
  for (const t of trips) for (const d of t.days ?? []) if (d.date === today && d.place) add(d.place, today, true)
  for (const a of await arrivals(now)) if (a.at <= until && a.how !== 'Calendrier') add(a.place, format(a.at, 'yyyy-MM-dd'), false)
  return out
}

/** Les adresses gardées, pas encore cochées, de chaque endroit ; les plus proches de l'hôtel d'abord. */
export async function addressesAhead(now: Date = new Date()): Promise<PlaceStay[]> {
  const places = await stays(now)
  if (!places.length) return []
  const db = currentDb()
  const lists = new Map((await db.lists.filter((l) => !l.deletedAt).toArray()).map((l) => [l.id, l.name]))
  const items = await db.listItems.filter((i) => !i.deletedAt && !i.done && lists.has(i.listId)).toArray()
  return places.flatMap((p): PlaceStay[] => {
    const mine = items.filter((i) => isAddress(i, lists.get(i.listId)!, p.place)).map((i): KeptAddress => ({
      id: i.id, text: i.text, list: lists.get(i.listId)!, ...(i.info?.address ? { address: i.info.address } : {}), ...(i.info?.hours ? { hours: i.info.hours } : {}), ...(i.info?.price ? { price: i.info.price } : {}),
      ...(i.summary ? { summary: i.summary } : {}), ...(i.url ? { url: i.url } : {}), near: nearHotel(i.info?.address, p.hotel, p.place),
    }))
    return mine.length ? [{ ...p, items: mine.sort((a, b) => Number(b.near) - Number(a.near) || a.text.localeCompare(b.text, 'fr')) }] : []
  })
}

/** « 4 adresses gardées, dont 2 près de ton hôtel ». */
export function addressLine(s: PlaceStay): string {
  const n = s.items.length
  const near = s.items.filter((i) => i.near).length
  return `${n} adresse${n > 1 ? 's' : ''} gardée${n > 1 ? 's' : ''}${near ? `, ${n === near ? (n > 1 ? 'toutes ' : '') : `dont ${near} `}près de ton hôtel` : ''}`
}
export const mapsLink = (i: KeptAddress, place: string): string => `https://maps.apple.com/?q=${encodeURIComponent([i.text, i.address ?? place].join(', '))}`

const SAID = 'addressesSaid'
/** Dit une seule fois par arrivée. */
export async function arrivalAddresses(now: Date = new Date()): Promise<JarvisResult | null> {
  const next = (await addressesAhead(now)).find((s) => !s.here)
  if (!next) return null
  const said = (await getMeta<Record<string, string>>(SAID)) ?? {}
  // Une arrivée décalée d'un jour ou deux n'est pas une nouvelle arrivée
  if (said[next.place] && Math.abs(Date.parse(next.day) - Date.parse(said[next.place])) < 5 * 864e5) return null
  await setMeta(SAID, { ...said, [next.place]: next.day })
  return { ok: true, message: `Tu arrives à ${next.place} : ${addressLine(next)}. Elles sont sur l’accueil.` }
}
