/**
 * V0.73 : « Iso Salo ne fait plus partie du voyage ». Dit une fois : le programme, le Calendrier et les tâches du carnet
 * l'oublient, et les prochaines versions du carnet ne le remettent pas. Un billet n'est jamais retiré sans te demander.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../lib/text'
import { currentDb, setMeta } from './actions'
import { UndoLog, type Undo } from './actions/undo'
import { getDrafts, knownEvents, pushCalendarSoon, removeAnyEvent, type CalDraft } from './calendar'
import { isPlaceName } from './countries'
import type { Command } from './jarvis/parse'
import { findDate } from './jarvis/dates'
import { namesPlace, programEvents } from './program'
import type { CalEvent } from './rules/dashboard'
import { getTrips, type TripRecord } from './tripImport'

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")
const ymd = (iso: string | Date) => format(new Date(iso), 'yyyy-MM-dd')

/** Les étapes de tes voyages : les villes de chaque jour. */
export const tripPlaces = (trips: TripRecord[]): string[] => [...new Set(trips.flatMap((t) => (t.days ?? []).flatMap((d) => (d.place ? [d.place] : []))))]

/** Un événement tiré d'un billet ou d'une réservation : il a une référence ou un document. */
export const fromTicket = (d: Pick<CalDraft, 'notes'> | undefined): boolean => /📎|\b(?:document|r[ée]f(?:[ée]rence|\.)?|billet|r[ée]servation|booking|si[èe]ge)\b/i.test(d?.notes ?? '')

const TRIP = "(?:du|de (?:mon|ce|notre)|de l'|dans (?:le|mon|ce|notre)|dans l'|au)\\s*(?:voyage|programme|itineraire|guide|carnet|calendrier|agenda|circuit)"
const OUT = [
  new RegExp(`^(.+?)\\s+(?:ne\\s+(?:fait|font)|n'est|ne sont|fait|font)\\s+(?:plus|pas)\\s+(?:partie\\s+)?${TRIP}$`),
  /^(?:finalement\s+)?(?:on|je|nous)\s+(?:ne\s+|n')?(?:va|vais|allons|passe|passons|dors|dort|m'arrete|s'arrete)\s+(?:plus|pas)\s+(?:du tout\s+)?(?:a|au|aux|en|par|dans)\s+(.+)$/,
  new RegExp(`^(?:supprime|enleve|retire|annule|oublie|sors)[rz]?\\s+(?:moi\\s+)?(?:l'etape\\s+(?:de|a|du)\\s+)?(.+?)(?:\\s+${TRIP})?$`),
]
const BACK = [
  new RegExp(`^(?:remets|remet|rajoute|reajoute|reintegre)[rz]?\\s+(.+?)(?:\\s+${TRIP})?$`),
  /^(?:finalement\s+)?(?:on|je|nous)\s+(?:va|vais|allons|passe|passons)\s+(?:finalement|quand meme|bien)\s+(?:a|au|en|par)\s+(.+)$/,
]

/** Lu sur l'iPhone, sans IA. null : la phrase ne nomme pas une étape connue, elle suit le chemin normal. */
export async function placePhrase(text: string, now: Date): Promise<Extract<Command, { kind: 'tripPlace' }> | null> {
  const said = text.trim().replace(/[\s.!]+$/, '').replace(/^(?:ok |dis )?jarvis[ ,]+/i, '').replace(/[’]/g, "'")
  if (said.length > 160 || /\?/.test(text)) return null
  const trips = Object.values(await getTrips())
  if (!trips.length) return null
  const t = plain(said)
  const read = (list: RegExp[]) => list.map((re) => t.match(re)?.[1]).find(Boolean)
  const out = read(OUT)
  const back = out ? undefined : read(BACK)
  const what = out ?? back
  if (!what) return null
  const on = findDate(what, now)
  const names = (on ? on.rest : what).replace(/\b(?:du|le|au|de|pour)\s*$/, '').split(/\s*(?:,|\bet\b|&)\s*/).map((x) => x.replace(/^(?:l'etape\s+(?:de|a|du)\s+|la visite de\s+|a\s+)/, '').trim()).filter(Boolean)
  const known = [...tripPlaces(trips), ...trips.flatMap((x) => (x.gone ?? []).flatMap((g) => g.place ?? []))]
  const places = names.map((n) => known.find((p) => plain(p) === n) ?? (isPlaceName(n) ? n.replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase()) : undefined))
  if (!places.length || places.some((p) => !p)) return null
  return { kind: 'tripPlace', places: places as string[], ...(on ? { date: ymd(on.date) } : {}), ...(back ? { back: true } : {}) }
}

export type PlaceResult = { ok: true; message: string; undo: Undo; projectId: string; tickets: CalEvent[] } | { ok: false; message: string }

export async function setPlace(cmd: Extract<Command, { kind: 'tripPlace' }>, now: Date = new Date()): Promise<PlaceResult> {
  const trips = await getTrips()
  const about = (t: TripRecord) => cmd.places.some((p) => (t.gone ?? []).some((g) => g.place && plain(g.place) === plain(p)) || (t.days ?? []).some((d) => namesPlace(`${d.title} ${d.place ?? ''} ${d.sleep ?? ''} ${d.body ?? ''}`, p)))
  const live = Object.values(trips).filter((t) => t.days?.length && (!t.end || t.end >= ymd(now))).sort((a, b) => b.importedAt.localeCompare(a.importedAt))
  const mine = live.filter(about)
  const targets = mine.length ? mine : live.slice(0, 1)
  if (!targets.length) return { ok: false, message: 'Je n’ai pas de voyage à venir où l’enlever' }
  const names = cmd.places.join(' et ')
  const when = cmd.date ? ` le ${format(new Date(`${cmd.date}T12:00`), 'd MMMM', { locale: fr })}` : ''
  const is = (title: string) => cmd.places.some((p) => namesPlace(title, p))
  const db = currentDb()
  const log = new UndoLog()
  await log.track(db.meta as never, 'trips')
  const undos: Undo[] = [() => log.undo()]
  const undo = async () => { for (const u of [...undos].reverse()) await u(); void pushCalendarSoon() }
  const same = (g: { place?: string; date?: string }, p: string) => g.place && plain(g.place) === plain(p) && (cmd.back ? !cmd.date || !g.date || g.date === cmd.date : g.date === cmd.date)
  const before = programEvents(Object.values(trips)).filter((e) => new Date(e.end) > now)
  const next = { ...trips }
  for (const t of targets) {
    const rest = (t.gone ?? []).filter((g) => !cmd.places.some((p) => same(g, p)))
    next[t.key] = { ...t, gone: cmd.back ? rest : [...rest, ...cmd.places.map((place) => ({ place, ...(cmd.date ? { date: cmd.date } : {}) }))] }
  }
  await setMeta('trips', next)
  const after = programEvents(Object.values(next)).filter((e) => new Date(e.end) > now)
  const projectId = targets[0].projectId
  if (cmd.back) {
    const n = after.length - before.length
    void pushCalendarSoon()
    return { ok: true, message: `${names} fait de nouveau partie du voyage${when}${n > 0 ? ` : ${n} moment${n > 1 ? 's' : ''} de retour dans le programme` : ''}`, undo, projectId, tickets: [] }
  }

  // Le Calendrier de l'iPhone, pendant le voyage seulement ; un billet attend ton accord
  const drafts = await getDrafts()
  const within = (e: CalEvent) => new Date(e.end) > now && targets.some((t) => (!t.start || ymd(e.end) >= t.start) && (!t.end || ymd(e.start) <= t.end))
  const hits = (await knownEvents()).filter((e) => is(e.title) && within(e) && (!cmd.date || ymd(e.start) === cmd.date))
  const tickets = hits.filter((e) => fromTicket(drafts.find((d) => d.id === e.id || d.iosId === e.id)))
  const gone: string[] = []
  const refused: string[] = []
  for (const e of hits.filter((x) => !tickets.includes(x))) {
    const r = await removeAnyEvent(e.id)
    if (!r.ok) { refused.push(e.title); continue }
    if (r.undo) undos.push(r.undo)
    gone.push(e.title)
  }
  // Les tâches nées du carnet, pas les tiennes
  const tasks: string[] = []
  if (!cmd.date) {
    // V0.81 : le titre clair a pu laisser le lieu au carnet : la phrase d'origine compte aussi
    const origin = new Map(targets.flatMap((t) => Object.entries(t.clear ?? {}).map(([k, c]) => [t.tasks[k], c.from] as const)))
    for (const id of new Set(targets.flatMap((t) => Object.values(t.tasks ?? {})))) {
      const x = await db.tasks.get(id)
      if (!x || x.deletedAt || x.status !== 'active' || !(is(x.title) || is(origin.get(id) ?? ''))) continue
      await log.track(db.tasks as never, id)
      await db.tasks.update(id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() })
      tasks.push(x.title)
    }
  }
  void pushCalendarSoon()
  const moments = before.length - after.length
  const s = (n: number) => (n > 1 ? 's' : '')
  const list = (x: string[]) => x.slice(0, 5).map((y) => `« ${y} »`).join(', ') + (x.length > 5 ? '…' : '')
  const did = [
    moments > 0 ? `${moments} moment${s(moments)} en moins dans le programme` : '',
    gone.length ? `retiré du Calendrier : ${list(gone)}` : '',
    tasks.length ? `tâche${s(tasks.length)} retirée${s(tasks.length)} : ${list(tasks)}` : '',
    refused.length ? `à retirer toi-même du Calendrier : ${list(refused)}` : '',
  ].filter(Boolean).join(' ; ')
  return { ok: true, message: `${names} ne fait plus partie du voyage${when}${did ? ` : ${did}` : ''}. Je m’en souviens : une nouvelle version du guide ne le remettra pas.`, undo, projectId, tickets }
}
