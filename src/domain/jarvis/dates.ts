/**
 * Dates en français, sans réseau : « demain 18h », « vendredi », « dans 3 jours », « le 15 », « avant le 20 décembre ».
 * Renvoie la date trouvée et le texte sans l'expression.
 */
import { addDays, addHours, addMinutes, addMonths, addWeeks, setHours, setMinutes, startOfDay } from 'date-fns'
import { stripAccents } from '../../lib/text'

export interface FoundDate {
  date: Date
  /** L'heure a été donnée explicitement. */
  hasTime: boolean
  /** « avant le … » / « d'ici … » : une deadline plutôt qu'un rappel. */
  deadline: boolean
  rest: string
}

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
const NUM_WORDS: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, quinze: 15 }
const DEFAULT_HOUR = 9

const at = (d: Date, h: number, m = 0) => setMinutes(setHours(startOfDay(d), h), m)
const num = (s: string) => NUM_WORDS[s] ?? Number(s)

interface Piece { re: RegExp; apply: (m: RegExpMatchArray, now: Date) => { date: Date; hasTime?: boolean; dayOnly?: boolean } | null }

// Le texte est comparé sans accents et en minuscules ; les positions restent valides (même longueur après NFD → on travaille sur une copie de même longueur).
const PIECES: Piece[] = [
  { re: /\bdans (\d+|une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|quinze) (minutes?|min|heures?|h|jours?|semaines?|mois)\b/, apply: (m, now) => {
    const n = num(m[1]); const u = m[2]
    if (u.startsWith('min')) return { date: addMinutes(now, n), hasTime: true }
    if (u === 'h' || u.startsWith('heure')) return { date: addHours(now, n), hasTime: true }
    if (u.startsWith('jour')) return { date: addDays(now, n), dayOnly: true }
    if (u.startsWith('semaine')) return { date: addWeeks(now, n), dayOnly: true }
    return { date: addMonths(now, n), dayOnly: true }
  } },
  // Avant 4 h du matin, on ne s'est pas encore couché : « demain » veut dire ce matin.
  { re: /\bapres[- ]demain\b/, apply: (_m, now) => ({ date: addDays(now, now.getHours() < LATE_NIGHT_HOUR ? 1 : 2), dayOnly: true }) },
  { re: /\bdemain\b/, apply: (_m, now) => ({ date: addDays(now, now.getHours() < LATE_NIGHT_HOUR ? 0 : 1), dayOnly: true }) },
  { re: /\b(aujourd'?hui|aujourd hui)\b/, apply: (_m, now) => ({ date: now, dayOnly: true }) },
  { re: /\bce soir\b/, apply: (_m, now) => ({ date: at(now, 19), hasTime: true }) },
  { re: /\bce matin\b/, apply: (_m, now) => ({ date: at(now, 9), hasTime: true }) },
  { re: /\bcet (?:apres-?midi|aprem)\b/, apply: (_m, now) => ({ date: at(now, 14), hasTime: true }) },
  { re: /\bce (week-?end|we)\b/, apply: (_m, now) => (now.getDay() === 0 ? { date: now, dayOnly: true } : { date: at(addDays(now, 6 - now.getDay()), 10), hasTime: true }) },
  { re: /\bla semaine prochaine\b/, apply: (_m, now) => { const d = ((8 - now.getDay()) % 7) || 7; return { date: addDays(now, d), dayOnly: true } } },
  { re: /\ble mois prochain\b/, apply: (_m, now) => ({ date: new Date(now.getFullYear(), now.getMonth() + 1, 1), dayOnly: true }) },
  { re: new RegExp(`\\b(?:le |ce )?(${DAYS.join('|')})(?: prochain)?\\b`), apply: (m, now) => {
    const target = DAYS.indexOf(m[1]); let d = (target - now.getDay() + 7) % 7; if (d === 0) d = 7
    return { date: addDays(now, d), dayOnly: true }
  } },
  { re: new RegExp(`\\b(?:le )?(1er|\\d{1,2}) (${MONTHS.join('|')})(?: (\\d{4}))?\\b`), apply: (m, now) => {
    const day = m[1] === '1er' ? 1 : Number(m[1]); const month = MONTHS.indexOf(m[2])
    let d = new Date(m[3] ? Number(m[3]) : now.getFullYear(), month, day)
    if (!m[3] && d < startOfDay(now)) d = new Date(now.getFullYear() + 1, month, day)
    return { date: d, dayOnly: true }
  } },
  { re: /\b(?:le )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, apply: (m, now) => {
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : now.getFullYear()
    let d = new Date(y, Number(m[2]) - 1, Number(m[1]))
    if (!m[3] && d < startOfDay(now)) d = new Date(y + 1, Number(m[2]) - 1, Number(m[1]))
    return { date: d, dayOnly: true }
  } },
  { re: /\ble (1er|\d{1,2})\b(?! ?(?:h|heures?|:))/, apply: (m, now) => {
    const day = m[1] === '1er' ? 1 : Number(m[1]); if (day < 1 || day > 31) return null
    let d = new Date(now.getFullYear(), now.getMonth(), day)
    if (d < startOfDay(now)) d = new Date(now.getFullYear(), now.getMonth() + 1, day)
    return { date: d, dayOnly: true }
  } },
]

/** Jusqu'à cette heure, la nuit compte encore pour la veille. */
export const LATE_NIGHT_HOUR = 4

const TIME_RE = /\b(?:a |vers |pour )?(?:(\d{1,2}) ?(?:h|heures?|:) ?(\d{2})?|(?<!-)(midi|minuit))(?![\w])/
// V0.23.1 : moments parlés de la journée, avec ou sans date (« pour fin de journée », « en début d'après-midi »)
const PART_RE = /\b(?:(?:pour|vers|en|dans|des|d'ici|a) )?(?:le |la |au |l')?((?:fin|debut|milieu) (?:de |d')(?:la )?(?:journee|matinee|apres-?midi|soiree)|matinee|soiree|matin|apres-?midi|aprem|soir)\b/
const PART_HOUR: Record<string, number> = {
  matin: 9, matinee: 10, 'apres-midi': 14, apresmidi: 14, aprem: 14, soir: 19, soiree: 20,
  'debut de journee': 9, 'milieu de journee': 12, 'fin de journee': 18,
  'debut de matinee': 8, 'milieu de matinee': 10, 'fin de matinee': 11,
  "debut d'apres-midi": 14, "milieu d'apres-midi": 15, "fin d'apres-midi": 17,
  'debut de soiree': 19, 'fin de soiree': 22,
}
const partHour = (p: string) => PART_HOUR[p.replace(/ de la /, ' de ').replace(/apres-?midi/, 'apres-midi')] ?? PART_HOUR[p] ?? 14

function simplify(s: string): string {
  // stripAccents garde la longueur des lettres de base : on retire les marques combinantes après NFD, puis on recompose
  return stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
}

function cut(text: string, simple: string, m: RegExpMatchArray): [string, string] {
  const i = m.index ?? 0
  const len = m[0].length
  return [text.slice(0, i) + ' ' + text.slice(i + len), simple.slice(0, i) + ' ' + simple.slice(i + len)]
}

/**
 * Suffixe absolu ajouté par la synchro Rappels : « … (le 07/12 à 08:30) » ou « … (le 07/12) ».
 * Il est prioritaire sur « demain », qui dépend du moment où la phrase a été dite.
 */
const ABS_SUFFIX = /\s*\(le (\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s*(?:à|a)\s*(\d{1,2})[:h](\d{2}))?\)\s*$/i

export function findDate(input: string, now: Date = new Date()): FoundDate | null {
  const abs = input.match(ABS_SUFFIX)
  if (abs) {
    const yRaw = abs[3] ? (abs[3].length === 2 ? 2000 + Number(abs[3]) : Number(abs[3])) : now.getFullYear()
    const hasTime = abs[4] !== undefined
    let d = new Date(yRaw, Number(abs[2]) - 1, Number(abs[1]), hasTime ? Number(abs[4]) : DEFAULT_HOUR, hasTime ? Number(abs[5]) : 0)
    // Sans année : la date la plus proche (un rappel du 28/12 lu le 2 janvier reste en décembre passé)
    if (!abs[3] && d.getTime() < now.getTime() - 180 * 86_400_000) d = new Date(yRaw + 1, d.getMonth(), d.getDate(), d.getHours(), d.getMinutes())
    const before = input.slice(0, abs.index)
    // Le texte peut encore contenir « demain matin 8h30 » : on le retire du titre sans s'en servir
    const relative = findDate(before, now)
    return { date: d, hasTime, deadline: relative?.deadline ?? false, rest: relative ? relative.rest : before.trim() }
  }
  let text = input.normalize('NFC')
  let simple = simplify(text)
  // Garder des longueurs identiques entre le texte et sa forme simplifiée
  if (simple.length !== text.length) { text = simple; }
  let deadline = false
  let date: Date | undefined
  let hasTime = false

  const dl = simple.match(/\b(avant|d'ici|au plus tard|pour)( le| lundi| mardi| mercredi| jeudi| vendredi| samedi| dimanche| demain| \d| la semaine| ce| dans)/)
  for (const p of PIECES) {
    const m = simple.match(p.re)
    if (!m) continue
    const r = p.apply(m, now)
    if (!r) continue
    date = r.date
    hasTime = Boolean(r.hasTime)
    if (dl && (dl.index ?? 0) < (m.index ?? 0) && (dl[1] === 'avant' || dl[1] === "d'ici" || dl[1] === 'au plus tard')) {
      deadline = true
      const pre = simple.lastIndexOf(dl[1], m.index)
      if (pre >= 0) { const end = pre + dl[1].length; text = text.slice(0, pre) + ' '.repeat(end - pre) + text.slice(end); simple = simple.slice(0, pre) + ' '.repeat(end - pre) + simple.slice(end) }
    }
    ;[text, simple] = cut(text, simple, m)
    break
  }
  const tm = simple.match(TIME_RE)
  if (tm) {
    let h = tm[3] === 'midi' ? 12 : tm[3] === 'minuit' ? 0 : Number(tm[1])
    const mi = tm[2] ? Number(tm[2]) : 0
    if (h <= 23 && mi <= 59) {
      ;[text, simple] = cut(text, simple, tm)
      // « 8h du soir », « demain matin 8h30 » : le moment de la journée précise l'heure, puis disparaît du titre
      const part = simple.match(/\b(?:du |le |au )?(matin|apres-?midi|soir)\b/)
      if (part) {
        if (part[1] !== 'matin' && h < 12) h += 12
        ;[text, simple] = cut(text, simple, part)
      }
      const base = date ?? now
      let d = at(base, h, mi)
      if (!date && d <= now) d = addDays(d, 1)
      date = d; hasTime = true
    }
  }
  const part = simple.match(PART_RE)
  // Sans date, seulement un moment clairement dit (« pour fin de journée », « en soirée ») : pas « le café du matin »
  if (part && !hasTime && (date || /^(?:pour|vers|en|dans|des|d'ici|a) /.test(part[0]) || /^(?:fin|debut|milieu) /.test(part[1]))) {
    const h = partHour(part[1])
    // Sans jour dit : aujourd'hui, ou demain si le moment est déjà passé
    if (date) date = at(date, h)
    else { date = at(now, h); if (date <= now) date = addDays(date, 1) }
    hasTime = true
    ;[text, simple] = cut(text, simple, part)
  }
  if (!date) return null
  if (!hasTime) date = at(date, deadline ? 18 : DEFAULT_HOUR)
  const rest = text.replace(/\b(?:pour|vers|d'ici|des|dès)\s{2,}/gi, ' ').replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/(?:^|\s)(pour|a|à|le|de|vers|en|d'ici)\s*$/i, '').trim()
  return { date, hasTime, deadline, rest }
}
