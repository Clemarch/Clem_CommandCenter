/**
 * Briefings avant un rendez-vous (V0.22).
 * Pour le prochain événement (hors journée entière, créneaux de tâches et deep work), Jarvis rassemble :
 * - les notes et projets liés (mots du titre et du lieu, puis le réseau des liens) ;
 * - les points ouverts : tâches liées pas encore faites ;
 * - les décisions passées : lignes des notes liées qui disent « décidé », « validé », « on part sur »… ;
 * Une heure avant, le briefing arrive dans la conversation (une fois par rendez-vous).
 */
import { differenceInMinutes } from 'date-fns'
import type { Graph } from '../rules/graph'
import { retrieve } from '../rules/graph'
import type { CalEvent } from '../rules/dashboard'
import type { Note, Task } from '../../db/types'
import { tokenize } from '../../lib/text'

export interface Briefing {
  event: CalEvent
  minutesUntil: number
  notes: Array<{ id: string; label: string }>
  projects: Array<{ id: string; label: string }>
  openTasks: Array<{ id: string; label: string }>
  decisions: Array<{ noteId: string; text: string }>
  text: string
}

/** Mots trop courants dans les titres de rendez-vous pour relier quoi que ce soit. */
const GENERIC = new Set(['reunion', 'rdv', 'rendez', 'vous', 'call', 'point', 'meeting', 'appel', 'visio', 'avec', 'pour', 'chez', 'les', 'des', 'du', 'de', 'la', 'le'])
const DECISION = /\b(d[ée]cid[ée]s?|d[ée]cision|valid[ée]e?s?|on part sur|on garde|on retient|accord[ée]?|convenu|retenu|choisi)(?![\wÀ-ſ])/i

/** Le prochain rendez-vous qui mérite un briefing (dans les `withinMin` minutes, pas encore fini). */
export function nextMeeting(events: CalEvent[], now: Date, withinMin = 24 * 60): CalEvent | null {
  return events
    .filter((e) => !e.allDay && !e.id.startsWith('deep:') && !e.id.startsWith('cctask:') && !/^🎯/.test(e.title))
    // déjà commencé depuis plus de 10 min : trop tard pour un briefing
    .filter((e) => new Date(e.end) > now && differenceInMinutes(new Date(e.start), now) <= withinMin && differenceInMinutes(now, new Date(e.start)) <= 10)
    .sort((a, b) => a.start.localeCompare(b.start))[0] ?? null
}

const plain = (html: string) => html.replace(/<(br|\/p|\/li|\/h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ')

export function buildBriefing(ev: CalEvent, g: Graph, data: { tasks: Task[]; notes: Note[] }, now: Date): Briefing {
  const words = tokenize(`${ev.title} ${ev.location ?? ''}`).filter((w) => w.length >= 3 && !GENERIC.has(w))
  const hits = words.length ? retrieve(g, words.join(' '), 14) : []
  const notes = hits.filter((h) => h.node.type === 'note').slice(0, 4).map((h) => ({ id: h.node.id, label: h.node.label }))
  const projects = hits.filter((h) => h.node.type === 'project').slice(0, 2).map((h) => ({ id: h.node.id, label: h.node.label }))
  const byId = new Map(data.tasks.map((t) => [t.id, t]))
  const openTasks = hits.filter((h) => h.node.type === 'task').map((h) => byId.get(h.node.id)).filter((t): t is Task => Boolean(t && !t.deletedAt && t.status === 'active'))
    .slice(0, 5).map((t) => ({ id: t.id, label: t.title }))
  const decisions: Briefing['decisions'] = []
  for (const n of notes) {
    const body = data.notes.find((x) => x.id === n.id)?.body ?? ''
    for (const line of plain(body).split(/\n|(?<=[.!?])\s+/)) {
      const l = line.trim()
      // « Décidé : maquette validée. » → « maquette validée » (l'en-tête « Déjà décidé » le dit déjà)
      const text = l.replace(/^(?:[-•*]\s*)?(?:d[ée]cid[ée]s?|d[ée]cisions?|on a d[ée]cid[ée])\s*:\s*/i, '').replace(/[.;\s]+$/, '')
      if (l.length >= 8 && l.length <= 220 && DECISION.test(l) && text.length >= 3) decisions.push({ noteId: n.id, text: text[0].toUpperCase() + text.slice(1) })
      if (decisions.length >= 4) break
    }
  }
  const minutesUntil = differenceInMinutes(new Date(ev.start), now)
  const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`
  const when = minutesUntil <= 0 ? 'en cours' : minutesUntil < 60 ? `dans ${minutesUntil} min` : `à ${hm(new Date(ev.start))}`
  const parts = [`${ev.title} ${when}${ev.location ? ` (${ev.location})` : ''}.`]
  if (notes.length) parts.push(`À relire : ${notes.map((n) => `« ${n.label} »`).join(', ')}.`)
  if (decisions.length) parts.push(`Déjà décidé : ${decisions.slice(0, 2).map((d) => d.text).join(' ; ')}.`)
  if (openTasks.length) parts.push(`Points ouverts : ${openTasks.map((t) => t.label).join(', ')}.`)
  if (!notes.length && !openTasks.length) parts.push('Rien de lié dans tes notes ou tâches : pense à noter ce qui en sort.')
  return { event: ev, minutesUntil, notes, projects, openTasks, decisions, text: parts.join(' ') }
}
