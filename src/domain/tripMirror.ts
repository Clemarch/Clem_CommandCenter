/**
 * V0.73 : les visites et les repas du voyage dans un calendrier « Voyage » à part, que tu peux masquer dans l'app Calendrier.
 * Le Cockpit ne peut pas créer de calendrier (Scriptable ne le permet pas) : dès qu'un calendrier « Voyage » existe, il le remplit.
 *
 * C'est un reflet du programme : l'agenda du Cockpit continue de montrer le programme lui-même, une seule fois. Chaque
 * créneau est un brouillon de Calendrier marqué « moment:… », suivi comme ceux des tâches à heure fixe.
 */
import { nowIso, uid } from '../lib/ids'
import { stripAccents } from '../lib/text'
import { getMeta, setMeta } from './actions'
import { getCalendars, getDrafts, isMoment, knownEvents, MOMENT, type CalDraft, type CalInfo } from './calendar'
import { parseProgramId, programEvents, sameMoment, type ProgramTrip } from './program'
import type { CalEvent } from './rules/dashboard'

const DAYS = 30
const MAX = 120
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()

export const voyageCalendar = (cals: CalInfo[]): CalInfo | undefined => cals.find((c) => /^voyages?$/.test(plain(c.title)))

/** Les visites et repas des 30 prochains jours, par clé stable : voyage, jour écrit et titre. */
async function soft(now: Date): Promise<Map<string, CalEvent>> {
  const trips = Object.values((await getMeta<Record<string, ProgramTrip>>('trips')) ?? {})
  const known = trips.length ? await knownEvents() : []
  const out = new Map<string, CalEvent>()
  for (const e of programEvents(trips)) {
    const at = parseProgramId(e.id)
    if (!at || e.program !== 'soft' || new Date(e.end) <= now || new Date(e.start).getTime() > now.getTime() + DAYS * 864e5 || out.size >= MAX) continue
    if (known.some((k) => sameMoment(k, e))) continue
    const base = `${MOMENT}${at.key}:${at.date}:${plain(e.title)}`
    let key = base
    for (let i = 2; out.has(key); i++) key = `${base}#${i}`
    out.set(key, e)
  }
  return out
}

/** Met le calendrier « Voyage » au niveau du programme. Renvoie le nombre de changements. */
export async function syncTripEvents(now: Date = new Date()): Promise<number> {
  const cal = voyageCalendar(await getCalendars())
  if (!cal && !(await getDrafts()).some(isMoment)) return 0
  const want = cal ? await soft(now) : new Map<string, CalEvent>()
  const list = await getDrafts()
  const out: CalDraft[] = []
  let changes = 0
  for (const d of list) {
    if (!isMoment(d)) { out.push(d); continue }
    const w = want.get(d.taskId!)
    want.delete(d.taskId!)
    if (w) {
      if (d.status === 'remove' || d.status === 'removed' || w.title !== d.title || w.start !== d.start || w.end !== d.end || cal!.id !== d.calendarId) {
        changes++
        out.push({ ...d, title: w.title, start: w.start, end: w.end, calendarId: cal!.id, calendarTitle: cal!.title, status: 'pending', error: undefined, updatedAt: nowIso(now) })
      } else out.push(d)
      continue
    }
    // Passé : il reste, comme trace du voyage
    if (d.status === 'remove' || (cal && new Date(d.end) <= now)) { out.push(d); continue }
    if (d.status === 'removed') continue
    changes++
    out.push({ ...d, status: 'remove', updatedAt: nowIso(now) })
  }
  for (const [key, e] of want) {
    changes++
    out.push({ id: `ccvoy:${uid().slice(0, 12)}`, taskId: key, title: e.title.slice(0, 140), start: e.start, end: e.end, notes: `Programme du voyage, tenu à jour par le Cockpit.${e.guess ? ' Fin estimée.' : ''}`, calendarId: cal!.id, calendarTitle: cal!.title, status: 'pending', createdAt: nowIso(now), updatedAt: nowIso(now) })
  }
  if (changes) await setMeta('calOut', out)
  return changes
}

/** Un moment déplacé à la main dans l'app Calendrier : le programme suit. */
export async function pullMomentMoves(events: CalEvent[], now: Date = new Date()): Promise<string[]> {
  const moved = (await getDrafts()).flatMap((d) => {
    const e = isMoment(d) && d.status === 'added' && d.iosId ? events.find((x) => x.id === d.iosId) : undefined
    return e && !e.allDay && (Math.abs(Date.parse(e.start) - Date.parse(d.start)) >= 60_000 || Math.abs(Date.parse(e.end) - Date.parse(d.end)) >= 60_000) ? [{ d, e }] : []
  })
  if (!moved.length) return []
  const { editProgram } = await import('./programEdit')
  const program = await soft(now)
  const out: string[] = []
  for (const { d, e } of moved) {
    const m = program.get(d.taskId!)
    if (!m || !(await editProgram(m.id, { start: e.start, end: e.end }, { calendar: false })).ok) continue
    await setMeta('calOut', (await getDrafts()).map((x) => (x.id === d.id ? { ...x, start: e.start, end: e.end, updatedAt: nowIso(now) } : x)))
    out.push(d.title)
  }
  return out
}
