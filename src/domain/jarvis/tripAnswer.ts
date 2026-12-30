/**
 * Jarvis répond sur le voyage et sur le focus (V0.13), sans réseau, à partir du carnet rangé :
 * « où on dort jeudi ? », « qu'est-ce qu'on fait demain ? », « qu'est-ce qui reste à réserver ? »,
 * « quand est-ce qu'on est à Vanha Rauma ? », « combien de jours avant le départ ? »,
 * « combien de focus cette semaine ? ».
 * Le reste des questions part comme avant (réponses courantes, puis l'IA, qui reçoit aussi le résumé du voyage).
 */
import { addDays, differenceInCalendarDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../../db/types'
import { currentDb } from '../actions'
import type { TripRecord } from '../tripImport'
import { tripOn, tripProgram } from '../program'
import { findDate } from './dates'
import { stripWake } from './parse'
import { stripAccents } from '../../lib/text'
import type { Answer, AnswerItem } from './answer'

type Day = NonNullable<TripRecord['days']>[number]

const s = (t: string) => stripAccents(t.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const label = (date: string) => format(new Date(`${date}T12:00`), 'EEE d MMM', { locale: fr })
const cap = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x)
const taskItem = (t: Task, detail?: string): AnswerItem => ({ type: 'task', id: t.id, label: t.title, detail })

export type TripIntent =
  | { kind: 'sleep'; day?: Date }
  | { kind: 'day'; day?: Date }
  | { kind: 'book' }
  | { kind: 'when'; place: string }
  | { kind: 'countdown' }

export function detectTripIntent(raw: string, now: Date = new Date()): TripIntent | null {
  const t = s(stripWake(raw)).replace(/[?!.]+$/, '').trim()
  const day = /\baujourd'?hui|ce matin|cet apres[- ]midi|ce soir\b/.test(t) ? now : findDate(t, now)?.date
  if (/\b(ou (est[- ]ce qu'?)?on dort|on dort ou|ou dort[- ]on|ou (est[- ]ce qu'?)?on (passe|fait) la nuit|quel (hotel|logement)|c'est quoi l'hotel)\b/.test(t)) return { kind: 'sleep', day }
  if (/\b((il )?(nous )?reste (encore )?a reserver|(reste|encore|faut|doit|dois) (a |-)?reserver|a reserver|reservations? (a faire|restantes?|en attente))\b/.test(t)) return { kind: 'book' }
  if (/\b(combien de jours|dans combien de temps|j-?\s?combien)\b.*\b(depart|voyage|partir|part|fin|retour|rentre)\b|\bquand (est[- ]ce qu'?)?on (part|rentre)\b/.test(t)) return { kind: 'countdown' }
  const w = t.match(/\b(?:quand (?:est[- ]ce qu'?)?(?:on|nous) (?:est|sera|arrive|va|passe|sommes|serons|arrivons|allons)|on (?:est|sera|arrive|va|passe) quand|c'est quand)\s+(?:a |au |aux |en |sur |dans |a l')?(.+)$/)
  if (w && w[1] && !/^(demain|ce soir|aujourd'?hui)$/.test(w[1])) return { kind: 'when', place: w[1].replace(/^(?:le |la |les |l')/, '') }
  if (/\b(qu'?est[- ]ce qu'?on fait|on fait quoi|que fait[- ]on|programme du jour|le programme|on va ou|ou (est[- ]ce qu'?)?on (va|est|sera)|on est ou|quelle etape|c'est quoi le plan|le plan d[ue] (jour|demain))\b/.test(t)) return { kind: 'day', day }
  return null
}

async function trips(): Promise<TripRecord[]> {
  return Object.values(((await currentDb().meta.get('trips'))?.value ?? {}) as Record<string, TripRecord>)
}

/** Le voyage concerné : en cours, sinon le prochain, sinon le dernier. */
function pick(list: TripRecord[], now: Date): TripRecord | undefined {
  const today = ymd(now)
  return tripOn(list, today)
    ?? list.filter((t) => t.start && t.start > today).sort((a, b) => a.start!.localeCompare(b.start!))[0]
    ?? list.sort((a, b) => (b.end ?? '').localeCompare(a.end ?? ''))[0]
}

/** Les premières lignes du programme (heures et puces), pour une réponse courte. */
function gist(body = '', max = 4): string {
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => /^(?:•|\d{1,2}h)/.test(l) && !/^On dort/i.test(l))
  return lines.slice(0, max).map((l) => (l.length > 140 ? `${l.slice(0, 137).replace(/\s+\S*$/, '')}…` : l)).join('\n')
}

function noteItem(trip: TripRecord, day?: Day): AnswerItem[] {
  const id = day ? trip.notes[day.noteKey ?? ''] ?? trip.notes[`day:${day.date}`] : trip.notes.essentiel
  return id ? [{ type: 'note', id, label: day ? `Étape · ${day.place ?? day.title}` : `L'essentiel · ${trip.title}` }] : []
}

export async function answerTrip(text: string, now: Date = new Date()): Promise<Answer | null> {
  const intent = detectTripIntent(text, now)
  if (!intent) return null
  const trip = pick(await trips(), now)
  if (!trip?.days?.length) return null
  const byDate = new Map(trip.days.map((d) => [d.date, d]))
  const dayOf = (d?: Date) => byDate.get(ymd(d ?? now))
  const tasks = await currentDb().tasks.filter((t) => !t.deletedAt && t.projectId === trip.projectId).toArray()
  const outOfBook = (d?: Date) => `Le ${format(d ?? now, 'EEEE d MMMM', { locale: fr })} n’est pas détaillé dans le carnet (du ${label(trip.days![0].date)} au ${label(trip.days!.at(-1)!.date)}).`

  switch (intent.kind) {
    case 'sleep': {
      const d = dayOf(intent.day)
      if (!d) return { intent: 'ai', text: outOfBook(intent.day), items: noteItem(trip), actions: [] }
      return { intent: 'ai', text: d.sleep ? `${cap(label(d.date))}, on dort : ${d.sleep}.` : `${cap(label(d.date))} : le carnet ne dit pas où on dort.`, items: noteItem(trip, d), actions: [] }
    }
    case 'day': {
      const d = dayOf(intent.day)
      if (!d) return { intent: 'ai', text: outOfBook(intent.day), items: noteItem(trip), actions: [] }
      const todo = tasks.filter((t) => t.status === 'active' && t.dueAt?.startsWith(d.date))
      // V0.52 : une journée retouchée se lit avec ses nouvelles heures
      const items = tripProgram(trip, d.date)
      const touched = trip.edits?.some((e) => e.date === d.date || e.to === d.date)
      const g = touched ? items.slice(0, 6).map((p) => `• ${clock(p.start)} · ${p.title}`).join('\n') : gist(d.body)
      return {
        intent: 'ai',
        text: `${cap(label(d.date))}${d.holiday ? ' (férié)' : ''}${d.place ? ` · ${d.place}` : ''} : ${d.title}.${g ? `\n${g}` : ''}${d.sleep ? `\nOn dort : ${d.sleep}.` : ''}${todo.length ? `\nÀ faire ce jour-là : ${todo.map((t) => t.title.replace(/ — .*$/, '')).join(' ; ')}.` : ''}`,
        items: [...noteItem(trip, d), ...todo.map((t) => taskItem(t))],
        actions: [],
      }
    }
    case 'book': {
      const open = tasks.filter((t) => t.status === 'active' && /^r[ée]server\b/i.test(t.title))
        .sort((a, b) => (a.hardDeadline ?? a.dueAt ?? '9').localeCompare(b.hardDeadline ?? b.dueAt ?? '9'))
      if (!open.length) return { intent: 'ai', text: `Plus rien à réserver dans « ${trip.title} ». Tout le reste se décide sur place.`, items: noteItem(trip), actions: [] }
      const when = (t: Task) => { const x = t.hardDeadline ?? t.dueAt; return x ? ` (avant ${format(new Date(x), 'EEE d MMM HH:mm', { locale: fr }).replace(/ 00:00$/, '')})` : '' }
      return {
        intent: 'ai',
        text: `${open.length} réservation${open.length > 1 ? 's' : ''} à faire, la plus pressée d’abord :\n${open.slice(0, 6).map((t) => `• ${t.title}${when(t)}`).join('\n')}${open.length > 6 ? `\n… et ${open.length - 6} autre${open.length - 6 > 1 ? 's' : ''}.` : ''}`,
        items: open.map((t) => taskItem(t)),
        actions: [],
      }
    }
    case 'when': {
      const q = s(intent.place)
      const hits = trip.days.filter((d) => [d.place, d.sleep, d.title].some((x) => x && s(x).includes(q)))
      if (!hits.length) {
        return { intent: 'ai', text: `« ${intent.place} » n’apparaît pas dans les jours détaillés de « ${trip.title} ». Regarde l’essentiel ou le PDF : les parties plus lointaines (par étapes) n’ont pas encore de dates précises.`, items: noteItem(trip), actions: [] }
      }
      // Jours consécutifs regroupés : « du dim. 20 au mer. 23 déc. »
      const runs: Day[][] = []
      for (const d of hits) {
        const last = runs.at(-1)
        if (last && differenceInCalendarDays(new Date(`${d.date}T12:00`), new Date(`${last.at(-1)!.date}T12:00`)) === 1) last.push(d)
        else runs.push([d])
      }
      const txt = runs.map((r) => (r.length === 1 ? `le ${label(r[0].date)} (${r[0].title})` : `du ${label(r[0].date)} au ${label(r.at(-1)!.date)} (${r.length} jours)`)).join(', puis ')
      const first = new Date(`${hits[0].date}T12:00`)
      const inDays = differenceInCalendarDays(first, now)
      const name = hits[0].place && s(hits[0].place).includes(q) ? hits[0].place : cap(intent.place)
      return { intent: 'ai', text: `${name} : ${txt}.${inDays > 0 ? ` C’est dans ${inDays} jour${inDays > 1 ? 's' : ''}.` : ''}`, items: noteItem(trip, hits[0]), actions: [] }
    }
    case 'countdown': {
      const start = trip.start ? new Date(`${trip.start}T12:00`) : undefined
      const end = trip.end ? new Date(`${trip.end}T12:00`) : undefined
      const toStart = start ? differenceInCalendarDays(start, now) : undefined
      const toEnd = end ? differenceInCalendarDays(end, now) : undefined
      const text = toStart !== undefined && toStart > 0
        ? `Départ dans ${toStart} jour${toStart > 1 ? 's' : ''} (${label(trip.start!)}).`
        : toEnd !== undefined && toEnd >= 0
          ? `On est en voyage : jour ${differenceInCalendarDays(now, start ?? now) + 1}, encore ${toEnd} jour${toEnd > 1 ? 's' : ''} (fin le ${label(trip.end!)}).`
          : `« ${trip.title} » est terminé.`
      return { intent: 'ai', text, items: noteItem(trip), actions: [] }
    }
  }
}

/** « combien de focus cette semaine ? », « mon temps de focus », « bilan focus ». */
export async function answerFocus(text: string, now: Date = new Date()): Promise<Answer | null> {
  const t = s(stripWake(text))
  if (!/\b(focus|pomodoros?|concentration)\b/.test(t) || !/\b(combien|bilan|temps|stats?|statistiques|semaine|resume|j'ai fait|fait)\b/.test(t)) return null
  const { focusWeek, currentFocus, focusPhase } = await import('../focus')
  const w = await focusWeek(now)
  const cur = await currentFocus()
  const h = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}` : `${m} min`)
  const today = w.days[6]
  const days = ['', '', '', '', '', '', ''].map((_, i) => format(addDays(now, i - 6), 'EEEEE', { locale: fr }).toUpperCase())
  const bars = w.days.map((m, i) => `${days[i]} ${m ? h(m) : '–'}`).join(' · ')
  let txt = w.total
    ? `Sur 7 jours : ${h(w.total)} de focus en ${w.sessions} séance${w.sessions > 1 ? 's' : ''} (${w.completed} menée${w.completed > 1 ? 's' : ''} au bout). Aujourd’hui : ${today ? h(today) : 'rien encore'}.${w.streak > 1 ? ` ${w.streak} jours d’affilée.` : ''}${w.top.length ? `\nSurtout : ${w.top.map((x) => `${x.title} (${h(x.minutes)})`).join(', ')}.` : ''}\n${bars}`
    : 'Pas de focus sur les 7 derniers jours. « pomodoro » ou « focus 25 min » pour s’y mettre.'
  if (cur) {
    const ph = focusPhase(cur, now)
    if (ph.phase !== 'done') txt += `\nEn cours : ${cur.title}, ${ph.phase === 'rest' ? 'pause' : 'séance'} jusqu’à ${format(ph.phaseEnd, 'HH:mm')}.`
  }
  return { intent: 'ai', text: txt, items: [], actions: [] }
}

/** Résumé du voyage pour l'IA (questions plus libres : « on a le temps de voir Oulu ? »). */
const clock = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`
/** V0.51 : le programme à l'heure d'une journée, sur une ligne. */
const hours = (t: TripRecord, d: Day) => tripProgram(t, d.date).map((p) => `${clock(p.start)}-${clock(p.end)} ${p.title}${p.kind === 'fixed' ? ' (fixe)' : p.kind === 'free' ? ' (libre)' : ''}`).join(' ; ')

export async function tripContext(now: Date = new Date(), text = ''): Promise<string> {
  const { trips: blocked } = await (await import('../docLock')).aiBlocked()
  const trip = pick((await trips()).filter((t) => !blocked.has(t.key)), now)
  if (!trip?.days?.length) return ''
  const today = ymd(now)
  const days = trip.days.filter((d) => d.date >= ymd(addDays(now, -1))).slice(0, 14)
  // Aujourd'hui, demain et le jour nommé dans la phrase : heure par heure
  const wanted = [...new Set([today, ymd(addDays(now, 1)), ...(text ? [findDate(text, now)?.date].flatMap((d) => (d ? [ymd(d)] : [])) : [])])]
  const detail = trip.days.filter((d) => wanted.includes(d.date)).map((d) => ({ d, h: hours(trip, d) })).filter((x) => x.h).map((x) => `Programme du ${x.d.date} : ${x.h}`).join('\n')
  return `Voyage « ${trip.title} »${trip.version ? ` v${trip.version}` : ''} du ${trip.start} au ${trip.end}${trip.start && trip.start <= today ? ' (en cours)' : ''}.\n${detail ? `${detail}\n` : ''}Jours :\n`
    + days.map((d) => `${d.date} ${d.place ?? ''} : ${d.title}${d.sleep ? ` · nuit : ${d.sleep}` : ''}${d.holiday ? ' · férié' : ''}`).join('\n')
}
