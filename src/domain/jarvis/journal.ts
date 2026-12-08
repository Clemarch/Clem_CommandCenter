/**
 * Historique de Jarvis (V0.18) : ce que tu as dit, ce qu'il a fait ou répondu, gardé même app fermée.
 * - visible dans la discussion Jarvis (40 derniers échanges) ;
 * - chaque action garde l'état d'avant : « Annuler » marche encore des heures plus tard ;
 * - les derniers échanges sont envoyés à l'IA, pour qu'elle comprenne « tu t'es trompé, c'était l'autre ».
 */
import { currentDb, getMeta, setMeta } from '../actions'
import type { Snapshot } from '../actions/undo'

export interface JournalEntry {
  id: string
  at: string
  /** Ce que tu as dit ou tapé. */
  said: string
  kind: 'command' | 'question'
  /** Ce que Jarvis a fait ou répondu. */
  reply: string
  ok: boolean
  ai?: boolean
  focus?: Array<{ type: string; id: string; label: string }>
  /** Objet créé ou modifié (pour l'ouvrir, ou le corriger). */
  touched?: { type: string; id: string; title?: string; created?: boolean }
  /** États d'avant, pour annuler plus tard. */
  snapshots?: Snapshot[]
  undoneAt?: string
  source?: string
}

export const JOURNAL_MAX = 40
/** Au-delà, l'état d'avant n'est pas gardé (mise en forme de longues notes, par exemple). */
const SNAPSHOT_MAX = 60_000

export async function getJournal(): Promise<JournalEntry[]> {
  return (await getMeta<JournalEntry[]>('jarvisJournal')) ?? []
}

export async function addJournal(e: JournalEntry): Promise<void> {
  const snaps = e.snapshots && JSON.stringify(e.snapshots).length <= SNAPSHOT_MAX ? e.snapshots : undefined
  const entry = { ...e, ...(snaps?.length ? { snapshots: snaps } : { snapshots: undefined }) }
  const all = (await getJournal()).filter((x) => x.id !== e.id)
  await setMeta('jarvisJournal', [...all, entry].slice(-JOURNAL_MAX))
}

export async function patchJournal(id: string, patch: Partial<JournalEntry>): Promise<void> {
  await setMeta('jarvisJournal', (await getJournal()).map((x) => (x.id === id ? { ...x, ...patch } : x)))
}

export async function clearJournal(): Promise<void> {
  await setMeta('jarvisJournal', [])
}

export const canUndoLater = (e: JournalEntry) => Boolean(e.ok && !e.undoneAt && e.snapshots?.length && !e.snapshots.some((s) => s.unsafe))

/**
 * Annule une action de l'historique en remettant les objets dans leur état d'avant.
 * Renvoie aussi si un objet a été retouché depuis (ce changement-là est défait avec).
 */
export async function undoJournal(id: string): Promise<{ ok: boolean; message: string }> {
  const e = (await getJournal()).find((x) => x.id === id)
  if (!e || !canUndoLater(e)) return { ok: false, message: 'Cette action ne peut plus être annulée d’ici' }
  const db = currentDb()
  let touchedSince = false
  for (const s of [...e.snapshots!].reverse()) {
    const table = db.table(s.table)
    const now = (await table.get(s.id)) as { updatedAt?: string } | undefined
    if (now?.updatedAt && now.updatedAt > new Date(new Date(e.at).getTime() + 3000).toISOString()) touchedSince = true
    if (s.before === undefined) await table.delete(s.id)
    else await table.put(s.before)
  }
  await patchJournal(id, { undoneAt: new Date().toISOString() })
  // La prochaine demande dans les 5 minutes servira de leçon (« pas ça, mais ça »)
  await setMeta('jarvisUndone', { text: e.said, wrong: e.reply.replace(/^Jarvis IA · /, ''), at: new Date().toISOString() })
  return { ok: true, message: `Annulé : ${e.reply.replace(/^Jarvis IA · /, '')}${touchedSince ? ' (les retouches faites depuis aussi)' : ''}` }
}

/** Les derniers échanges, en texte court, pour l'IA. */
export function journalForAi(list: JournalEntry[], n = 5): string {
  return list.slice(-n).map((e) => `- Utilisateur : « ${e.said.slice(0, 140)} » → Jarvis : ${e.undoneAt ? '(annulé) ' : ''}${e.reply.replace(/^Jarvis IA · /, '').slice(0, 160)}`).join('\n')
}
