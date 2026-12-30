/**
 * V0.59 : la page « Jarvis », un seul endroit pour savoir ce qu'il fait, ce qu'il a fait, et ce qui attend ta décision.
 * Rien n'est enregistré en plus : tout se lit dans l'historique de Jarvis, l'Inbox et les événements préparés.
 */
import type { InboxItem } from '../../db/types'
import type { CalDraft } from '../calendar'
import { inboxState } from './inboxState'
import type { JournalEntry } from './journal'

/** Lancé par Jarvis lui-même, sans que tu l'aies demandé. */
const ALONE = new Set(['auto', 'check', 'calendar', 'autoplan', 'replan', 'hygiene', 'server'])
/** Une lecture ou un compte rendu : les boutons proposés dessous ne sont pas une décision qui attend. */
const INFO = new Set(['check', 'digest', 'briefing'])
/** Le plan du jour ou un imprévu ne vaut que le jour même. */
const TODAY_ONLY = new Set(['autoplan', 'replan'])
/** Au-delà, une question sans réponse ne revient plus ici ; elle reste dans la conversation. */
export const ASK_DAYS = 7
const DAY = 24 * 3600_000

export interface ActivityInput {
  journal: JournalEntry[]
  inbox: InboxItem[]
  drafts: CalDraft[]
  /** Demandes faites hors ligne, rejouées au retour du réseau. */
  queued: Array<{ said: string }>
  /** Proposition de la santé des données encore ouverte. */
  hygiene: boolean
  now: Date
}

export interface Activity {
  todo: {
    /** Questions et propositions de la conversation, la plus récente d'abord. */
    asks: JournalEntry[]
    proposals: InboxItem[]
    /** Captures que Jarvis n'a pas su ranger. */
    unsorted: InboxItem[]
    /** Événements préparés qui attendent ton accord, ou refusés par le Calendrier. */
    events: CalDraft[]
    hygiene: boolean
    count: number
  }
  doing: { inbox: InboxItem[]; queued: string[]; events: CalDraft[] }
  /** Ce que Jarvis a fait, le plus récent d'abord. */
  done: JournalEntry[]
}

export const isAlone = (e: Pick<JournalEntry, 'source'>) => ALONE.has(e.source ?? '')

const sameDay = (iso: string, now: Date) => new Date(iso).toDateString() === now.toDateString()

/** Cette entrée attend-elle encore une réponse de ta part ? */
export function isWaiting(e: JournalEntry, now: Date): boolean {
  if (!e.clarify || e.clarify.answered || e.undoneAt || !e.clarify.options.length) return false
  const source = e.source ?? ''
  // La santé des données et les propositions de l'Inbox ont leur propre carte
  if (INFO.has(source) || source === 'hygiene' || e.pending?.some((p) => p.inboxId)) return false
  if (TODAY_ONLY.has(source)) return sameDay(e.at, now)
  return now.getTime() - new Date(e.at).getTime() <= ASK_DAYS * DAY
}

/** Cette entrée a-t-elle vraiment changé quelque chose (et pas seulement répondu) ? */
export function isAction(e: JournalEntry): boolean {
  if (e.kind !== 'command' || !e.ok || (e.clarify && e.source !== 'check')) return false
  if (e.source === 'check') return e.reply.includes('Fait seul')
  return Boolean(e.snapshots?.length || e.parts?.length || e.touched || e.kinds?.length || isAlone(e))
}

/** Les événements de tâches suivent leur tâche : seuls les autres se confirment (comme dans la conversation). */
const standalone = (d: CalDraft) => !d.taskId && !d.id.startsWith('deep:')

export function buildActivity({ journal, inbox, drafts, queued, hygiene, now }: ActivityInput): Activity {
  const newest = [...journal].reverse()
  const states = inbox.filter((i) => i.status === 'new').map((item) => ({ item, state: inboxState(item, { busy: false, online: true }) }))
  const pick = (s: 'proposal' | 'yours' | 'queued') => states.filter((x) => x.state === s).map((x) => x.item)
  const own = drafts.filter(standalone)
  const todo = {
    asks: newest.filter((e) => isWaiting(e, now)),
    proposals: pick('proposal'),
    unsorted: pick('yours'),
    events: own.filter((d) => d.status === 'draft' || d.status === 'error'),
    hygiene,
  }
  return {
    todo: { ...todo, count: todo.asks.length + todo.proposals.length + todo.unsorted.length + todo.events.length + (hygiene ? 1 : 0) },
    doing: { inbox: pick('queued'), queued: queued.map((q) => q.said), events: own.filter((d) => d.status === 'pending' || d.status === 'remove') },
    done: newest.filter(isAction),
  }
}
