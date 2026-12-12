/**
 * Passage dans un lieu à horaires (colis en point relais, retrait en magasin, pressing, mairie, garage…) :
 * le message donne les horaires et la date limite ; on en tire UNE tâche calée sur un créneau où le lieu
 * est ouvert ET où l'agenda est libre (en semaine après le travail si possible, le week-end en fin de
 * matinée), avant la limite.
 */
export interface Opening { days: number[]; open: string; close: string }
export interface Pickup { what: string; place: string; address?: string; hours: Opening[]; from?: Date; until?: Date; code?: string }

const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/
const minutes = (hm: string): number => { const m = hm.match(HM); return m ? +m[1] * 60 + +m[2] : -1 }
/** 1 = lundi … 7 = dimanche */
const isoDay = (d: Date): number => ((d.getDay() + 6) % 7) + 1

/** Horaires lus par l'IA : on garde ce qui est cohérent (jours 1-7, ouverture < fermeture). */
export function openingsOf(v: unknown): Opening[] {
  if (!Array.isArray(v)) return []
  const out: Opening[] = []
  for (const h of v.slice(0, 14)) {
    if (!h || typeof h !== 'object') continue
    const { days, open, close } = h as Record<string, unknown>
    const ds = Array.isArray(days) ? [...new Set(days.filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= 7))] : []
    if (!ds.length || typeof open !== 'string' || typeof close !== 'string') continue
    if (minutes(open) < 0 || minutes(close) <= minutes(open)) continue
    out.push({ days: ds.sort(), open, close })
  }
  return out
}

/** Prochain moment où passer : ≥ maintenant + 30 min, dans un créneau ouvert, avant la limite. */
export interface Busy { start: number; end: number }

/** Créneau libre de 30 min à partir de `d` (sinon le plus tôt après la fin du rendez-vous qui gêne, même jour). */
function freeFrom(d: Date, busy: Busy[], closeMin: number): Date | null {
  let t = d.getTime()
  for (let i = 0; i < 6; i++) {
    const hit = busy.find((b) => b.start < t + 30 * 60000 && b.end > t)
    if (!hit) return new Date(t)
    t = Math.ceil(hit.end / 300000) * 300000
    const end = new Date(t)
    if (end.getDate() !== d.getDate() || end.getHours() * 60 + end.getMinutes() > closeMin) return null
  }
  return null
}

/** Prochain moment où passer : ≥ maintenant + 30 min, dans un créneau ouvert, libre dans l'agenda (`busy`), avant la limite. */
export function nextOpening(hours: Opening[], now: Date, from?: Date, until?: Date, busy: Busy[] = []): Date | null {
  if (!hours.length) return null
  const start = new Date(Math.max(now.getTime() + 30 * 60000, from?.getTime() ?? 0))
  for (let i = 0; i < 14; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    const wd = isoDay(day)
    // créneau préféré : 17:30 en semaine (après le travail), 10:00 le week-end ; sinon le plus proche
    const want = wd >= 6 ? 10 * 60 : 17 * 60 + 30
    let m = -1
    let close = 0
    for (const h of hours) {
      if (!h.days.includes(wd)) continue
      const lo = i === 0 ? Math.max(minutes(h.open), start.getHours() * 60 + start.getMinutes()) : minutes(h.open)
      const hi = minutes(h.close) - 15
      if (lo > hi) continue
      const c = Math.min(Math.max(want, lo), hi)
      if (m < 0 || Math.abs(c - want) < Math.abs(m - want)) { m = c; close = hi }
    }
    if (m < 0) continue
    m = Math.ceil(m / 5) * 5
    const d = freeFrom(new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(m / 60), m % 60), busy, close)
    if (!d) continue
    return until && d.getTime() > until.getTime() ? null : d
  }
  return null
}

const DAY = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim']
export function hoursLabel(hours: Opening[]): string {
  return hours.map((h) => `${h.days.length > 2 && h.days.every((d, i) => i === 0 || d === h.days[i - 1] + 1) ? `${DAY[h.days[0] - 1]}-${DAY[h.days[h.days.length - 1] - 1]}` : h.days.map((d) => DAY[d - 1]).join(', ')} ${h.open}-${h.close}`).join(' ; ')
}

export function pickupDetails(p: Pickup): string {
  const until = p.until ? `Avant le ${p.until.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}` : ''
  return [
    `${p.place}${p.address ? ` — ${p.address}` : ''}`,
    p.hours.length ? `Horaires : ${hoursLabel(p.hours)}` : 'Horaires non précisés dans le message : à vérifier avant d’y aller',
    p.code ? `Code de retrait : ${p.code}` : '',
    until,
  ].filter(Boolean).join('\n')
}
