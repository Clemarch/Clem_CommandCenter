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
  /** Jarvis a posé une question (V0.21) : les réponses proposées, à toucher. */
  clarify?: { question: string; options: string[]; answered?: string }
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

/** Note l'état de chaque objet juste après la commande : sert à ne défaire que ce que Jarvis a changé. */
export async function captureAfter(snaps: Snapshot[]): Promise<void> {
  const db = currentDb()
  for (const s of snaps) {
    if (s.unsafe) continue
    const now = await db.table(s.table).get(s.id)
    if (now !== undefined) s.after = JSON.parse(JSON.stringify(now))
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** Champs techniques : suivent le reste, ne comptent pas comme une retouche. */
const META_KEYS = new Set(['updatedAt', 'rev', 'syncedAt'])

/**
 * Remet un objet dans son état d'avant, champ par champ (V0.19) :
 * un champ que tu as retouché depuis la commande garde ta valeur.
 * Renvoie les champs gardés.
 */
export function mergeUndo(before: Record<string, unknown>, after: Record<string, unknown>, now: Record<string, unknown>): { value: Record<string, unknown>; kept: string[] } {
  const value: Record<string, unknown> = { ...now }
  const kept: string[] = []
  const keys = new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(now)])
  for (const k of keys) {
    if (META_KEYS.has(k)) continue
    if (same(now[k], after[k])) {
      if (k in before) value[k] = before[k]
      else delete value[k]
    } else if (!same(before[k], after[k])) kept.push(k)
  }
  if ('updatedAt' in now) value.updatedAt = new Date().toISOString()
  return { value, kept }
}

const FIELD_FR: Record<string, string> = {
  title: 'titre', dueAt: 'date', deadline: 'échéance', hardDeadline: 'échéance', urgency: 'urgence', importance: 'importance',
  status: 'statut', projectId: 'projet', listId: 'liste', details: 'détails', body: 'texte', tags: 'étiquettes', deletedAt: 'suppression',
  doneAt: 'fait', remind: 'rappel', timed: 'heure', duration: 'durée',
}

/**
 * Annule une action de l'historique. Seuls les champs que Jarvis a changés et que tu n'as pas retouchés depuis
 * reviennent en arrière ; un objet créé par Jarvis est supprimé.
 */
export async function undoJournal(id: string): Promise<{ ok: boolean; message: string }> {
  const e = (await getJournal()).find((x) => x.id === id)
  if (!e || !canUndoLater(e)) return { ok: false, message: 'Cette action ne peut plus être annulée d’ici' }
  const db = currentDb()
  const kept = new Set<string>()
  for (const s of [...e.snapshots!].reverse()) {
    const table = db.table(s.table)
    const now = (await table.get(s.id)) as Record<string, unknown> | undefined
    if (s.before === undefined) { await table.delete(s.id); continue }
    if (!now || s.after === undefined) { await table.put(s.before); continue }
    const r = mergeUndo(s.before as Record<string, unknown>, s.after as Record<string, unknown>, now)
    r.kept.forEach((k) => kept.add(FIELD_FR[k] ?? k))
    await table.put(r.value)
  }
  await patchJournal(id, { undoneAt: new Date().toISOString() })
  // La prochaine demande dans les 5 minutes servira de leçon (« pas ça, mais ça »)
  await setMeta('jarvisUndone', { text: e.said, wrong: e.reply.replace(/^Jarvis IA · /, ''), at: new Date().toISOString() })
  const tail = kept.size ? ` (ta retouche gardée : ${[...kept].join(', ')})` : ''
  return { ok: true, message: `Annulé : ${e.reply.replace(/^Jarvis IA · /, '')}${tail}` }
}

/** Les derniers échanges, en texte court, pour l'IA. */
export function journalForAi(list: JournalEntry[], n = 5): string {
  return list.slice(-n).map((e) => `- Utilisateur : « ${e.said.slice(0, 140)} » → Jarvis : ${e.undoneAt ? '(annulé) ' : ''}${e.reply.replace(/^Jarvis IA · /, '').slice(0, 160)}`).join('\n')
}
