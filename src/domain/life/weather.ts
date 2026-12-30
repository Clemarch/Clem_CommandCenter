/**
 * V0.44 (n°27) : météo sur tes sorties. Pluie, canicule, gel ou vent fort sur un événement en extérieur
 * des 7 prochains jours, avec une alternative. Gratuit et sans clé : Open-Meteo (prévisions et géocodage).
 *
 * - Un événement est « en extérieur » d'après ses mots (pique-nique, randonnée, plage, concert en plein air,
 *   terrasse, marché, match, balade…) ou ceux de son lieu (parc, jardin, plage, stade, forêt…).
 * - Le lieu de l'événement est cherché (la ville seulement pour une adresse) ; sans lieu, la ville de « Mon contexte ».
 * - Les lieux trouvés sont gardés (pas de nouvelle recherche) ; les prévisions d'un lieu, 3 heures.
 * - Seuls le nom du lieu (la ville pour une adresse) et des coordonnées arrondies partent chez Open-Meteo, jamais le titre de l'événement.
 */
import type { CalEvent } from '../rules/dashboard'
import { stripAccents } from '../../lib/text'

export const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search'
export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'

const OUTDOOR = /\b(?:pique[- ]?nique|picnic|rando(?:nnee)?s?|balade|promenade|marche nordique|trek|velo|vtt|course a pied|footing|jogging|running|trail|marathon|semi[- ]marathon|triathlon|plage|baignade|surf|kayak|canoe|voile|paddle|ski|luge|escalade en exterieur|via ferrata|camping|bivouac|barbecue|bbq|terrasse|apero dehors|plein air|open air|festival|concert en plein air|guinguette|fete de la musique|brocante|vide[- ]grenier|marche de noel|marche|match|tennis|golf|petanque|foot(?:ball)?|rugby|stade|jardin|jardinage|parc|zoo|parc d'attractions|visite guidee|velib|feu d'artifice|mariage|bapteme|kermesse|sortie|excursion)\b/
const OUTDOOR_PLACE = /\b(?:parc|jardin|plage|stade|foret|bois|lac|montagne|col|sentier|quai|port|esplanade|place|champ de mars|bord de|camping|plein air|terrasse)\b/
const INDOOR = /\b(?:cinema|theatre|musee|restaurant|resto|bureau|reunion|visio|call|zoom|teams|meet|dentiste|medecin|docteur|kine|piscine couverte|salle|bloc|indoor|exposition|expo|opera|bibliotheque|cours|formation|webinaire)\b/

/** L'événement se passe dehors (d'après son titre et son lieu). */
export function isOutdoor(e: Pick<CalEvent, 'title' | 'location'>): boolean {
  const t = stripAccents(`${e.title}`.toLowerCase())
  const l = stripAccents(`${e.location ?? ''}`.toLowerCase())
  if (INDOOR.test(t)) return false
  return OUTDOOR.test(t) || OUTDOOR_PLACE.test(l)
}

export interface Hourly { time: string[]; precipitation_probability: number[]; temperature_2m: number[]; wind_speed_10m: number[]; weather_code?: number[] }

export interface WeatherAlert {
  eventId: string
  title: string
  start: string
  /** « Pluie probable (70 %) », « Canicule (34 °C) »… */
  what: string
  /** L'alternative proposée. */
  tip: string
  icon: string
}

/** Heures de l'événement couvertes par les prévisions (journée entière : 9 h–19 h). Heures locales de l'endroit. */
function hoursOf(e: CalEvent, h: Hourly): number[] {
  const s = new Date(e.start), en = new Date(e.end)
  const from = e.allDay ? new Date(s.getFullYear(), s.getMonth(), s.getDate(), 9) : s
  const to = e.allDay ? new Date(s.getFullYear(), s.getMonth(), s.getDate(), 19) : new Date(Math.max(en.getTime(), s.getTime() + 3600_000))
  const out: number[] = []
  h.time.forEach((t, i) => {
    const d = new Date(t)
    if (d.getTime() >= from.getTime() - 3599_000 && d.getTime() < to.getTime()) out.push(i)
  })
  return out
}

/** Ce qui cloche sur la plage horaire de l'événement, avec une alternative ; null si le temps est correct. */
export function judge(e: CalEvent, h: Hourly): Omit<WeatherAlert, 'eventId' | 'title' | 'start'> | null {
  const idx = hoursOf(e, h)
  if (!idx.length) return null
  const max = (a: number[]) => Math.max(...idx.map((i) => a[i] ?? -99))
  const min = (a: number[]) => Math.min(...idx.map((i) => a[i] ?? 99))
  const rain = max(h.precipitation_probability), hot = max(h.temperature_2m), cold = min(h.temperature_2m), wind = max(h.wind_speed_10m)
  const snow = (h.weather_code ?? []).length ? idx.some((i) => [71, 73, 75, 77, 85, 86].includes(h.weather_code![i])) : false
  const storm = (h.weather_code ?? []).length ? idx.some((i) => [95, 96, 99].includes(h.weather_code![i])) : false
  if (storm) return { what: 'Orages annoncés', tip: 'Prévois un repli à l’abri ou décale.', icon: '⛈️' }
  if (snow) return { what: `Neige annoncée (${Math.round(cold)} °C)`, tip: 'Vérifie la route et prévois des chaussures adaptées.', icon: '❄️' }
  if (rain >= 50) return { what: `Pluie probable (${Math.round(rain)} %)`, tip: rain >= 75 ? 'Prévois un plan B à l’abri, ou décale.' : 'Prends de quoi te couvrir, garde un plan B.', icon: '🌧️' }
  if (hot >= 32) return { what: `Forte chaleur (${Math.round(hot)} °C)`, tip: 'Vise le matin ou le soir, de l’eau et de l’ombre.', icon: '🥵' }
  if (wind >= 50) return { what: `Vent fort (${Math.round(wind)} km/h)`, tip: 'Évite le bord de mer et les hauteurs.', icon: '💨' }
  if (cold <= 0) return { what: `Gel (${Math.round(cold)} °C)`, tip: 'Couvre-toi bien, attention au verglas.', icon: '🥶' }
  return null
}

/** La ville d'une adresse : « 12 rue X, 75011 Paris » → « Paris » ; « Parc de la Tête d'Or, Lyon » → « Lyon ». */
/** Ce qui part chez Open-Meteo : la ville pour une adresse (chiffres ou virgule), sinon le nom du lieu (« Parc de la Tête d'Or »). */
export function placeQuery(location: string): string {
  return /\d|,/.test(location) ? cityOf(location) : location.trim()
}

export function cityOf(location: string): string {
  const parts = location.split(/[,\n]/).map((p) => p.trim()).filter(Boolean)
  const last = parts[parts.length - 1] ?? location
  return last.replace(/^\d{4,5}\s+/, '').replace(/\b(?:france|cedex)\b/gi, '').trim() || last
}

export interface GeoPoint { lat: number; lon: number; name: string }

/** Lieu introuvable : null. Réseau ou service en panne : une erreur (le résultat n'est pas gardé, on réessaiera). */
export async function geocode(q: string, fetchImpl: typeof fetch = fetch, tz?: string): Promise<GeoPoint | null> {
  const res = await fetchImpl(`${GEO_URL}?name=${encodeURIComponent(q.slice(0, 80))}&count=${tz ? 8 : 1}&language=fr&format=json`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`géocodage : ${res.status}`)
  const j = (await res.json()) as { results?: Array<{ latitude: number; longitude: number; name: string; timezone?: string }> }
  // V0.79 : plusieurs villes portent le même nom : celle du fuseau où tu es passe devant
  const r = (tz && j.results?.find((x) => x.timezone === tz)) || j.results?.[0]
  // Coordonnées arrondies : la ville suffit, inutile d'envoyer plus précis
  return r ? { lat: Math.round(r.latitude * 100) / 100, lon: Math.round(r.longitude * 100) / 100, name: r.name } : null
}

export async function forecast(p: GeoPoint, fetchImpl: typeof fetch = fetch): Promise<Hourly | null> {
  const res = await fetchImpl(`${FORECAST_URL}?latitude=${p.lat}&longitude=${p.lon}&hourly=precipitation_probability,temperature_2m,wind_speed_10m,weather_code&forecast_days=8&timezone=auto`, { cache: 'no-store' })
  if (!res.ok) return null
  const j = (await res.json()) as { hourly?: Hourly; utc_offset_seconds?: number }
  if (!j.hourly?.time?.length) return null
  // Heures locales de l'endroit (« 2026-12-19T14:00 ») : lues comme heures locales de l'iPhone (même fuseau en général)
  return j.hourly
}
