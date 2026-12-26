/**
 * Retoucher le programme d'un voyage en parlant à Jarvis (V0.52) : « le bus est à 9h », « décale le massage à 20h »,
 * « enlève le temple bleu », « ajoute un dîner à 19h au programme de demain ». Le PDF reste tel quel ; l'agenda du Cockpit
 * suit, et l'événement du Calendrier aussi s'il y est déjà. Tout s'annule.
 */
import { addDays, format, isSameDay } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents, tokenize } from '../lib/text'
import { currentDb, setMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { editAnyEvent, knownEvents, pushCalendarSoon, removeAnyEvent } from './calendar'
import { aiBlocked } from './docLock'
import { isProgram, parseProgramId, programEvents, sameMoment, tripOn, type ProgramEdit } from './program'
import type { CalEvent } from './rules/dashboard'
import { getTrips } from './tripImport'
import { findDate } from './jarvis/dates'
import type { Command, Ctx } from './jarvis/parse'

export interface MomentPatch { title?: string; start?: string; end?: string; remove?: boolean }
export type EditResult = { ok: true; message: string; undo: Undo; projectId: string } | { ok: false; message: string }

const mins = (d: Date) => d.getHours() * 60 + d.getMinutes()
const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const clock = (d: Date) => format(d, "H'h'mm").replace(/h00$/, 'h')
const day = (d: Date) => format(d, 'EEE d MMM', { locale: fr })

/** `calendar` : false quand l'appel vient déjà d'une modification du Calendrier. */
export async function editProgram(id: string, patch: MomentPatch, opts: { calendar?: boolean } = {}): Promise<EditResult> {
  const at = parseProgramId(id)
  const trips = await getTrips()
  const trip = at ? trips[at.key] : undefined
  const before = trip ? programEvents([trip]).find((e) => e.id === id) : undefined
  if (!at || !trip || !before) return { ok: false, message: 'Je ne retrouve plus ce moment dans ton programme' }
  const s0 = new Date(before.start)
  const e0 = new Date(before.end)
  const s1 = patch.start ? new Date(patch.start) : s0
  const e1 = patch.end ? new Date(patch.end) : new Date(s1.getTime() + (e0.getTime() - s0.getTime()))
  if (e1 <= s1) return { ok: false, message: 'La fin serait avant le début : donne-moi les deux heures' }

  const log = new UndoLog()
  await log.track(currentDb().meta as never, 'trips')
  const edits = trip.edits ?? []
  const old = edits.find((e) => e.date === at.date && e.n === at.n)
  const lastMin = 24 * 60 - 1
  const next: ProgramEdit = {
    ...(old ?? { date: at.date, n: at.n, title: before.title }),
    ...(patch.title ? { name: patch.title } : {}),
    ...(patch.start || patch.end ? { start: mins(s1), end: isSameDay(s1, e1) ? mins(e1) : lastMin } : {}),
    ...(patch.remove ? { remove: true } : {}),
  }
  const target = ymd(s1)
  if (at.n < 0) next.date = target
  else if (target !== at.date) next.to = target
  else delete next.to
  await setMeta('trips', { ...trips, [at.key]: { ...trip, edits: [...edits.filter((e) => e !== old), next] } })

  const undos: Undo[] = [() => log.undo()]
  // Déjà dans le Calendrier de l'iPhone : il suit
  let cal = ''
  if (opts.calendar !== false) {
    const twin = (await knownEvents()).find((e) => sameMoment(e, before))
    // Déjà à la bonne heure (un billet que le programme rejoint) : rien à lui demander
    if (twin && (patch.remove || patch.title || Date.parse(twin.start) !== s1.getTime() || Date.parse(twin.end) !== e1.getTime())) {
      const r = patch.remove ? await removeAnyEvent(twin.id) : await editAnyEvent(twin.id, { ...(patch.title ? { title: patch.title } : {}), start: s1.toISOString(), end: e1.toISOString() })
      if (r.ok) { if (r.undo) undos.push(r.undo); cal = ' · Calendrier mis à jour aussi' } else cal = ` · Calendrier inchangé : ${r.message}`
    }
  }
  const undo = async () => { for (const u of [...undos].reverse()) await u(); void pushCalendarSoon() }
  void pushCalendarSoon()
  const name = `« ${patch.title ?? before.title} »`
  const message = patch.remove ? `Retiré du programme du ${day(s0)} : « ${before.title} »${cal}`
    : `Programme du ${day(s1)} : ${name}, ${clock(s1)} à ${clock(e1)}${s1.getTime() !== s0.getTime() ? ` (au lieu de ${isSameDay(s0, s1) ? '' : `${day(s0)}, `}${clock(s0)})` : patch.title ? ` (à la place de « ${before.title} »)` : ''}${cal}`
  return { ok: true, message, undo, projectId: trip.projectId }
}

/** Un moment en plus dans le programme d'un jour de voyage. */
export async function addMoment(title: string, start: Date, end?: Date): Promise<EditResult> {
  const trips = await getTrips()
  const trip = tripOn(Object.values(trips), ymd(start))
  if (!trip) return { ok: false, message: 'Pas de voyage ce jour-là' }
  const log = new UndoLog()
  await log.track(currentDb().meta as never, 'trips')
  const edits = trip.edits ?? []
  const n = Math.min(0, ...edits.map((e) => e.n)) - 1
  const s = mins(start)
  const e = Math.min(end ? mins(end) : s + 60, 24 * 60 - 1)
  await setMeta('trips', { ...trips, [trip.key]: { ...trip, edits: [...edits, { date: ymd(start), n, title, start: s, end: Math.max(e, s + 10) }] } })
  void pushCalendarSoon()
  return { ok: true, message: `Ajouté au programme du ${day(start)} : ${title}, ${clock(start)}`, undo: () => log.undo(), projectId: trip.projectId }
}

/** Un événement du Calendrier retiré ou renommé : le moment du programme qu'il représentait suit, sinon il réapparaîtrait. */
export async function followCalendar(e: Pick<CalEvent, 'id' | 'title' | 'start' | 'allDay'>, patch: MomentPatch): Promise<Undo | null> {
  if (isProgram(e.id)) return null
  // V0.68 : retirer un ancien événement ne doit pas emporter le nouveau moment qui lui ressemble (« slow boat » 10h30, puis 9h30)
  const near = (p: CalEvent) => Math.abs(Date.parse(p.start) - Date.parse(e.start)) <= 10 * 60_000
  const twin = programEvents(Object.values(await getTrips())).find((p) => sameMoment(p, e) && (!patch.remove || near(p)))
  if (!twin) return null
  // Le programme dit déjà la même chose : c'est le Calendrier qui le rejoint, pas une retouche
  if (!patch.remove && (!patch.start || Date.parse(patch.start) === Date.parse(twin.start)) && (!patch.end || Date.parse(patch.end) === Date.parse(twin.end)) && (!patch.title || patch.title === twin.title)) return null
  const r = await editProgram(twin.id, patch, { calendar: false })
  return r.ok ? r.undo : null
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const T = "(\\d{1,2})\\s?(?:h|:)\\s?([0-5]\\d)?(?!\\w)"
const MOVE = /\b(?:decale[rz]?|deplace[rz]?|repousse[rz]?|reporte[rz]?|avance[rz]?|recule[rz]?|mets|met|mettre|change[rz]?|passe[rz]?)\b/
const FACT = /\b(?:est|sera|part|commence|arrive|debute|c'est)\s+(?:plutot\s+|finalement\s+|en fait\s+)?a\s+\d/
const REMOVE = /\b(?:supprime[rz]?|enleve[rz]?|retire[rz]?|annule[rz]?|saute[rz]?|on (?:ne )?(?:va|fait) (?:pas|plus)|laisse tomber)\b/
const ADD = /^(?:ajoute[rz]?|rajoute[rz]?|prevois|mets)\s+(.+)$/i

/**
 * Lu sur l'iPhone, sans IA. null : la phrase ne vise pas clairement un moment du programme, elle suit le chemin normal
 * (l'IA connaît aussi le programme et peut le modifier).
 */
export async function programPhrase(text: string, ctx: Ctx, now: Date): Promise<Extract<Command, { kind: 'eventEdit' | 'eventDelete' | 'programAdd' }> | null> {
  const t = plain(text)
  if (/\b(?:taches?|rappel|note|liste|facture|e-?mail)\b/.test(t)) return null
  const trips = Object.values(await getTrips())
  if (!trips.length) return null
  // Le jour nommé seulement : « à 14h » ne veut pas dire aujourd'hui
  const said = findDate(text.replace(/\b\d{1,2}\s?(?:h|:)\s?\d{0,2}(?!\p{L})/giu, ' '), now)?.date
  const range = t.match(new RegExp(`\\bde\\s+${T}\\s+a\\s+${T}`))
  // « à 9h et non 8h », « à 9h au lieu de 8h » : la première heure est la bonne
  const time = range ?? t.replace(/\b(?:et non|pas|au lieu de|plutot que)\s+(?:a\s+)?\d{1,2}\s?h.*$/, '').match(new RegExp(`\\b(?:a|vers|pour)\\s+${T}`))
  const on = (base: Date, h?: string, m?: string) => { const d = new Date(base); d.setHours(+(h ?? 0), +(m ?? 0), 0, 0); return d }

  const add = text.trim().match(ADD)
  if (add && time && /\b(?:programme|itineraire)\b/.test(t)) {
    const title = add[1].replace(/\s*\b(?:au|dans le|à l['’]|dans l['’])\s*(?:programme|itinéraire)\b.*$/i, '').replace(/\s+(?:de\s+\d{1,2}\s?h\d*\s+)?(?:à|a|vers)\s+\d{1,2}\s?(?:h|:)\s?\d*/gi, '').replace(/\s*\b(?:demain|aujourd['’]hui|ce soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s+\d{1,2})?\b/gi, '').replace(/^(?:un|une|le|la|les|du|de la)\s+/i, '').trim()
    if (title.length < 3) return null
    const base = said ?? now
    return tripOn(trips, ymd(base)) ? { kind: 'programAdd', title: title[0].toUpperCase() + title.slice(1), start: on(base, time[1], time[2]).toISOString(), ...(range ? { end: on(base, range[3], range[4]).toISOString() } : {}) } : null
  }

  const remove = REMOVE.test(t)
  // « Mets un café à 10h » ajoute quelque chose, ça ne déplace rien
  if (!remove && /^(?:mets|met|mettre)(?:[- ]moi)?\s+(?:un|une|des|du)\b/.test(t)) return null
  if (!remove && !((MOVE.test(t) || FACT.test(t)) && time)) return null
  // Les mots qui désignent le moment, sans le jour ni l'heure (« mercredi » est aussi dans des titres de tâches)
  const words = new Set(tokenize(text.replace(/\b(?:aujourd['’]hui|demain|apr[èe]s-demain|ce soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|matin|soir|heures?)\b|\d+\s?h?\s?\d*/gi, ' ')))
  const last = addDays(now, 30)
  const items = programEvents(trips).filter((e) => new Date(e.end) > now && new Date(e.start) < last && !(said && !MOVE.test(t) && !isSameDay(new Date(e.start), said)))
  const scored = items.map((e) => ({ e, s: [...new Set(tokenize(e.title))].filter((w) => words.has(w)).length })).filter((x) => x.s > 0)
  const top = Math.max(0, ...scored.map((x) => x.s))
  let best = scored.filter((x) => x.s === top).map((x) => x.e)
  // « Massage de 3h » passe devant « Excursion, puis un massage » : le mot dit est le sujet du titre
  const leads = (title: string) => words.has(tokenize(title)[0])
  if (best.some((e) => leads(e.title))) best = best.filter((e) => leads(e.title))
  // Une tâche mieux désignée, ou dont c'est aussi le sujet : la phrase parle d'elle
  if (ctx.tasks.some((x) => { const h = [...new Set(tokenize(x.title))].filter((w) => words.has(w)).length; return h > top || (h === top && h > 0 && leads(x.title)) })) return null
  // Le jour nommé d'abord (« le massage de mercredi »), sinon le même moment le plus proche
  if (said && best.some((e) => isSameDay(new Date(e.start), said))) best = best.filter((e) => isSameDay(new Date(e.start), said))
  if (!best.length || (best.length > 1 && new Set(best.map((e) => plain(e.title))).size > 1)) return null
  const hit = best[0]
  // Rien au hasard : le mot dit est le sujet du moment, ou il y en a deux (« Paul arrive à 18h à l'hôtel » ne déplace pas le taxi pour l'hôtel)
  if (!leads(hit.title) && top < 2 && (FACT.test(t) || top / new Set(tokenize(hit.title)).size < 0.5)) return null
  if (remove) {
    return { kind: 'eventDelete', eventId: hit.id }
  }
  const s0 = new Date(hit.start)
  const base = said && MOVE.test(t) && !isSameDay(said, s0) && /\b(?:a|au|pour)\s+(?:demain|apres-demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|\d{1,2}\s+\p{L}+)/u.test(t) ? said : s0
  const start = on(base, time![1], time![2])
  return { kind: 'eventEdit', eventId: hit.id, start: start.toISOString(), ...(range ? { end: on(base, range[3], range[4]).toISOString() } : {}) }
}

/** Les moments à venir, pour que l'IA puisse les modifier (références E…). */
export async function programForAi(now: Date, days = 3, also?: Date): Promise<CalEvent[]> {
  const blocked = await aiBlocked()
  const trips = Object.values(await getTrips()).filter((t) => !blocked.trips.has(t.key))
  const from = ymd(now)
  const to = ymd(addDays(now, days))
  return programEvents(trips).filter((e) => { const d = ymd(new Date(e.start)); return (d >= from && d <= to) || (also && d === ymd(also)) }).slice(0, 60)
}

