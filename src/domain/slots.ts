/**
 * V0.49 (vague 3) : créneaux à proposer à quelqu'un.
 *
 * « propose 3 créneaux d'1 h à Paul la semaine prochaine », « mes dispos demain » : trois créneaux libres réels
 * (agenda de l'iPhone, tâches calées, marge autour des rendez-vous), un par jour, entre 9 h et 19 h en semaine,
 * et un message prêt à copier ou partager. Les brouillons de réponse aux e-mails reçoivent les mêmes créneaux.
 */
import { addDays, format, isWeekend, startOfDay, startOfWeek } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../db/types'
import { agendaOfDay, type CalEvent } from './rules/dashboard'
import { findDate } from './jarvis/dates'
import { stripAccents } from '../lib/text'

export interface Slot { start: Date; end: Date }
export interface SlotAsk { minutes: number; who?: string; from: Date; to: Date; count: number }

const hm = (d: Date) => format(d, "H'h'mm").replace(/h00$/, ' h').replace(/h(\d\d)$/, ' h $1')

/** Créneaux libres d'au moins `minutes`, un par jour ouvré (sauf s'il n'y a que des week-ends), au plus `count`. */
export function proposeSlots(tasks: Task[], events: CalEvent[], now: Date, ask: Pick<SlotAsk, 'minutes' | 'from' | 'to' | 'count'>, opts: { bufferMin?: number; startHour?: number; endHour?: number } = {}): Slot[] {
  const { bufferMin = 15, startHour = 9, endHour = 19 } = opts
  const earliest = new Date(now.getTime() + 2 * 3600_000)
  const days: Date[] = []
  for (let d = startOfDay(ask.from); d <= ask.to && days.length < 21; d = addDays(d, 1)) if (d >= startOfDay(now)) days.push(d)
  const work = days.filter((d) => !isWeekend(d))
  const out: Slot[] = []
  for (const day of work.length ? work : days) {
    const ref = startOfDay(day) < startOfDay(earliest) ? earliest : day
    if (startOfDay(ref).getTime() !== startOfDay(day).getTime()) continue
    const a = agendaOfDay(tasks, ref, { events, slotMin: ask.minutes, bufferMin, startHour, endHour })
    // Alterner matin et après-midi d'un jour à l'autre : plus de chances qu'un créneau convienne
    const free = a.free.filter((f) => f.start >= earliest)
    const wantPm = out.length % 2 === 1
    const pm = (f: { start: Date; end: Date }) => { const x = new Date(f.start); x.setHours(13, 0, 0, 0); return x }
    const pmPick = wantPm ? free.find((f) => f.end.getTime() - Math.max(f.start.getTime(), pm(f).getTime()) >= ask.minutes * 60_000) : undefined
    const pick = pmPick ?? free[0]
    if (!pick) continue
    const start = roundUp(pmPick && pick.start < pm(pick) ? pm(pick) : pick.start)
    const end = new Date(start.getTime() + ask.minutes * 60_000)
    if (end > pick.end) continue
    out.push({ start, end })
    if (out.length >= ask.count) break
  }
  // Peu de jours (« demain ») : plusieurs créneaux le même jour, sans chevauchement
  for (const day of work.length ? work : days) {
    if (out.length >= ask.count) break
    const ref = startOfDay(day) < startOfDay(earliest) ? earliest : day
    if (startOfDay(ref).getTime() !== startOfDay(day).getTime()) continue
    const a = agendaOfDay(tasks, ref, { events, slotMin: ask.minutes, bufferMin, startHour, endHour })
    for (const f of a.free) {
      for (let start = roundUp(f.start < earliest ? earliest : f.start); start.getTime() + ask.minutes * 60_000 <= f.end.getTime() && out.length < ask.count; start = new Date(start.getTime() + Math.max(ask.minutes, 60) * 60_000)) {
        const end = new Date(start.getTime() + ask.minutes * 60_000)
        if (!out.some((o) => start < o.end && end > o.start)) out.push({ start, end })
      }
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime())
}

/** À la demi-heure suivante (10 h 07 → 10 h 30) : un créneau proposé tombe juste. */
function roundUp(d: Date): Date {
  const x = new Date(d)
  const m = x.getMinutes()
  if (m === 0 || m === 30) { x.setSeconds(0, 0); return x }
  x.setMinutes(m < 30 ? 30 : 60, 0, 0)
  return x
}

export function slotLine(s: Slot): string {
  return `${format(s.start, 'EEEE d MMMM', { locale: fr })} de ${hm(s.start)} à ${hm(s.end)}`
}

/** Le message à envoyer : « Bonjour Paul, je te propose : … Dis-moi ce qui t'arrange ! » */
export function slotsMessage(slots: Slot[], who?: string): string {
  const first = who?.split(/\s+/)[0]
  const hello = first ? `Bonjour ${first[0].toUpperCase()}${first.slice(1)},` : 'Bonjour,'
  return `${hello} je te propose :\n${slots.map((s) => `• ${slotLine(s)}`).join('\n')}\nDis-moi ce qui t’arrange !`
}

/**
 * « propose(-moi) 3 créneaux d'1 h à Paul la semaine prochaine », « trouve 2 dispos de 30 min pour Léa »,
 * « mes disponibilités cette semaine », « quand suis-je dispo demain ».
 */
export function parseSlotAsk(raw: string, now: Date = new Date()): SlotAsk | null {
  const text = raw.replace(/[’]/g, "'").replace(/^jarvis[\s,:]+/i, '').trim().replace(/[?!.]+$/, '')
  const s = stripAccents(text.toLowerCase())
  const asks = /^(?:propose[rz]?(?:[- ](?:moi|lui|leur))?|envoie[rz]?(?:[- ]lui)?|donne[rz]?(?:[- ]moi)?|trouve[rz]?(?:[- ]moi)?|cherche[rz]?(?:[- ]moi)?)\s+(?:(\d|un|une|deux|trois|quatre|cinq)\s+)?(?:creneaux?|dispos?|disponibilites?|horaires?)\b/.test(s)
    || /^(?:mes|quelles? sont mes|c'est quoi mes) (?:dispos?|disponibilites?)\b/.test(s)
    || /^quand (?:suis[- ]je|je suis|est[- ]ce que je suis) (?:dispo|disponible|libre)\b/.test(s)
  if (!asks) return null
  const nums: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5 }
  const n = s.match(/\b(\d|un|une|deux|trois|quatre|cinq)\s+(?:creneaux?|dispos?|disponibilites?|horaires?)\b/)
  const count = Math.min(5, Math.max(1, n ? (nums[n[1]] ?? +n[1]) : 3))
  const dur = s.match(/\b(?:d'|de |pour )?(\d+)\s*h(?:eures?)?\s*(\d{1,2})?\b|\b(\d+)\s*min(?:utes?)?\b|\b(une|deux) heures?\b|\b(une demi[- ]heure)\b/)
  const minutes = dur ? (dur[1] ? +dur[1] * 60 + (dur[2] ? +dur[2] : 0) : dur[3] ? +dur[3] : dur[4] ? nums[dur[4]] * 60 : 30) : 60
  // « à Paul », « pour Léa », « avec Marc » (un nom, pas « pour la semaine »)
  const w = text.match(/(?:^|\s)(?:à|a|pour|avec)\s+(?!la |le |les |l'|une? |demain|ce |cette |lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|\d)([A-ZÀ-Ý][\p{L}'-]+(?:\s+[A-ZÀ-Ý][\p{L}'-]+)?)/u)
  let from = now
  let to = addDays(startOfDay(now), 7)
  if (/\bsemaine prochaine\b/.test(s)) { from = addDays(startOfWeek(now, { weekStartsOn: 1 }), 7); to = addDays(from, 6) }
  else if (/\bcette semaine\b/.test(s)) { to = addDays(startOfWeek(now, { weekStartsOn: 1 }), 6) }
  else {
    const d = findDate(text.replace(/\b\d+\s*(?:h(?:eures?)?|min(?:utes?)?)\b(?:\s*\d{1,2})?/gi, ' '), now)
    if (d) { from = startOfDay(d.date) < startOfDay(now) ? now : d.date; to = count > 1 && !/\b(demain|aujourd'hui|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|\d{1,2}\/\d{1,2})\b/.test(s) ? addDays(startOfDay(d.date), 7) : startOfDay(d.date) }
  }
  return { minutes: Math.min(480, Math.max(15, minutes)), count, from, to: new Date(startOfDay(to).getTime() + 86_399_000), ...(w ? { who: w[1] } : {}) }
}
