/**
 * V0.73 : un événement a toujours un début et une fin. Seul un lieu général (« 📍 Helsinki ») peut durer toute la journée,
 * avec les anniversaires et ce que tu demandes toi-même « toute la journée ».
 */
import { isPlaceName } from './countries'
import type { Command } from './jarvis/parse'
import { namesPlace } from './program'
import { stripAccents } from '../lib/text'

type EventCommand = Extract<Command, { kind: 'event' }>
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const BIRTHDAY = /^(?:🎂|anniversaire\b|anniv\b)/
export const WHOLE_DAY = /\btoute? la journ[ée]e\b|\bjourn[ée]e enti[èe]re\b/i

/** Ce titre n'est-il que le nom d'une ville, d'une île ou d'un pays ? `places` : les étapes de tes voyages. */
export function isCity(title: string, places: string[] = []): boolean {
  if (/→|->|➔/.test(title)) return false
  if (/^\s*📍/u.test(title)) return true
  const t = title.replace(/^[^\p{L}\d]+/u, '').trim()
  return isPlaceName(t) || places.some((p) => namesPlace(t, p) && namesPlace(p, t))
}

export const mayBeAllDay = (title: string, places: string[] = []): boolean => BIRTHDAY.test(plain(title).trim()) || isCity(title, places)

/** Durée habituelle, en minutes, quand rien ne la dit. */
export function usualMinutes(title: string): number {
  const t = plain(title)
  if (/\b(?:concert|spectacle|theatre|opera|match|cinema|cine|film|vol|avion|flight|mariage|soiree|fete|excursion)\b/.test(t)) return 120
  if (/\b(?:diner|dejeuner|brunch|restaurant|resto|musee|temple|visite|expo(?:sition)?)\b/.test(t)) return 90
  return 60
}

/** Heure habituelle, en minutes depuis minuit, pour une date sans heure. */
function usualStart(title: string): number {
  const t = plain(title)
  if (/\b(?:check-?out|depart de l'hotel|quitter l'hotel|fin du sejour)\b/.test(t)) return 11 * 60
  if (/\b(?:hotel|hostel|auberge|airbnb|hebergement|logement|chambre|nuits?|sejour|check-?in)\b/.test(t)) return 15 * 60
  if (/\b(?:concert|spectacle|theatre|opera|match|diner|soiree|fete)\b/.test(t)) return 20 * 60
  if (/\b(?:dejeuner|brunch)\b/.test(t)) return 12 * 60 + 30
  return 9 * 60
}

export const GUESSED = 'Heure estimée : le document ne la donne pas, à vérifier.'

/** Une date sans heure devient un créneau estimé, et c'est écrit dans l'événement. Un lieu reste sur la journée. */
export function withHours<C extends EventCommand>(c: C, places: string[] = []): C {
  if (!c.allDay || mayBeAllDay(c.title, places)) return c
  const start = new Date(c.start)
  start.setHours(0, usualStart(c.title), 0, 0)
  const end = new Date(start.getTime() + usualMinutes(c.title) * 60_000)
  const { allDay: _, ...rest } = c
  return { ...rest, start: start.toISOString(), end: end.toISOString(), notes: [c.notes, GUESSED].filter(Boolean).join('\n') } as C
}
