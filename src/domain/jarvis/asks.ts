/**
 * V0.91 : les questions de Jarvis restées sans réponse (« Je décale ? », « Tout reporter à demain », plan du jour)
 * suivent tes tâches. Avant, une tâche validée restait écrite dans la question, et Jarvis semblait vouloir la reporter.
 * Seul ce que Jarvis peut encore faire est proposé ; quand il ne reste rien, la question se ferme.
 */
import { currentDb, getMeta, setMeta } from '../actions'
import { entriesHere } from '../entries'
import { getJournal, patchJournal, type JournalEntry } from './journal'
import type { Command } from './parse'

export const SETTLED = 'Déjà réglé'
const REPLACED = 'Remplacée par la suivante'
const WATCHED = ['replan', 'digest', 'autoplan']

const hm = (d: Date) => `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`

/** Les tâches encore à faire parmi celles-ci. */
export async function stillOpen(ids: string[]): Promise<Set<string>> {
  return new Set((await currentDb().tasks.bulkGet(ids)).flatMap((t) => (t && !t.deletedAt && t.status === 'active' ? [t.id] : [])))
}

/** Les tâches calées qui ne tiennent plus : créneau passé, ou rendez-vous par-dessus. */
export async function conflictMoves(now: Date) {
  const { replanConflicts } = await import('../rules/plan')
  const { agendaEvents } = await import('../calendar')
  const D = await import('./deepwork')
  const { rhythmOpts } = await import('../rhythm')
  return replanConflicts(await currentDb().tasks.toArray(), (await agendaEvents()).filter((e) => !D.isDeepEvent(e)), now, await rhythmOpts(now))
}
type Moves = Awaited<ReturnType<typeof conflictMoves>>
export const movesKey = (moves: Moves): string => moves.map((m) => `${m.taskId}@${m.from.toISOString()}`).sort().join('|')

export function replanReply(moves: Moves): string {
  const why = (m: Moves[number]) => (m.why === 'passé' ? `créneau de ${hm(m.from)} passé` : `prévue à ${hm(m.from)}, tombe sur un rendez-vous`)
  const to = (m: Moves[number]) => (m.tomorrow ? 'demain' : hm(m.to))
  return moves.length === 1
    ? `« ${moves[0].title} » ne tient plus (${why(moves[0])}) : je propose ${to(moves[0])}.`
    : `${moves.length} tâches calées ne tiennent plus : ${moves.map((m) => `${m.title} (${why(m)}) → ${to(m)}`).join(' · ')}.`
}

export const blockLines = (blocks: Array<{ start: Date | string; title: string; why: string }>): string =>
  blocks.map((b) => `${hm(new Date(b.start))} ${b.title}${b.why === 'tes meilleures heures' ? ' (tes meilleures heures)' : ''}`).join(' · ')

/** Les reports proposés par l'IA dans cette question, s'il n'y a que ça. */
const snoozedIn = (e: JournalEntry): string[] => {
  const all = (e.pending ?? []).flatMap((p) => p.commands as Command[])
  return all.length && all.every((c) => c.kind === 'snooze') ? all.flatMap((c) => (c.kind === 'snooze' ? [c.taskId] : [])) : []
}
const unanswered = (e: JournalEntry) => Boolean(e.clarify && !e.clarify.answered) && (WATCHED.includes(e.source ?? '') || snoozedIn(e).length > 0)

/** Change dès qu'une question ouverte peut être dépassée ; vide s'il n'y en a pas. */
export async function asksKey(): Promise<string> {
  const open = (await getJournal()).filter(unanswered)
  if (!open.length) return ''
  const tasks = await currentDb().tasks.toArray()
  return [open.map((e) => e.id).join(), ...tasks.filter((t) => t.dueAt).map((t) => `${t.id}${t.status}${t.dueAt}${t.deletedAt ? 'x' : ''}`)].join('|')
}

export async function refreshAsks(now: Date = new Date()): Promise<void> {
  const seen = new Set<string>()
  for (const e of [...(await getJournal())].reverse().filter(unanswered)) {
    const close = (answered: string) => patchJournal(e.id, { clarify: { ...e.clarify!, answered } })
    const source = e.source ?? ''
    if (!WATCHED.includes(source)) {
      if (!(await stillOpen(snoozedIn(e))).size) await close(SETTLED)
      continue
    }
    // Une même question posée plusieurs fois : seule la dernière dit encore vrai
    if (seen.has(source)) { await close(REPLACED); continue }
    seen.add(source)
    if (source === 'replan') {
      const moves = await conflictMoves(now)
      if (!moves.length) { await close(SETTLED); continue }
      await setMeta('replanAsked', movesKey(moves))
      const reply = replanReply(moves)
      if (reply !== e.reply) await patchJournal(e.id, { reply })
    } else if (source === 'autoplan') {
      const saved = (await getMeta<Array<{ taskId: string; title: string; start: string; why: string }>>('autoplanBlocks')) ?? []
      const open = await stillOpen(saved.map((b) => b.taskId))
      const left = saved.filter((b) => open.has(b.taskId))
      if (!left.length) { await close(SETTLED); continue }
      const reply = `Je te propose : ${blockLines(left)}.`
      if (left.length < saved.length && reply !== e.reply) await patchJournal(e.id, { reply })
    } else await refreshDigest(e, now)
  }
}

async function refreshDigest(e: JournalEntry, now: Date): Promise<void> {
  const D = await import('./digest')
  if (!e.clarify!.options.includes(D.OPT_POSTPONE)) return
  const left = await stillOpen((await getMeta<string[]>('digestLeft')) ?? [])
  if (new Date(e.at).toDateString() !== now.toDateString()) {
    if (!left.size) await patchJournal(e.id, { clarify: { ...e.clarify!, options: e.clarify!.options.filter((o) => o !== D.OPT_POSTPONE) } })
    return
  }
  const db = currentDb()
  const { knownEvents } = await import('../calendar')
  const [tasks, resolutions, entries, events] = await Promise.all([db.tasks.toArray(), db.resolutions.toArray(), entriesHere(), knownEvents()])
  const d = D.eveningDigest({ tasks, events, resolutions, entries }, now)
  await setMeta('digestLeft', d.leftIds)
  if (d.text !== e.reply) await patchJournal(e.id, { reply: d.text, clarify: { ...e.clarify!, options: d.options } })
}
