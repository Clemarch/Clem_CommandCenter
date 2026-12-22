/**
 * Documents verrouillés (V0.52) : « Jarvis IA ne lit pas ce document ». Le texte d'un PDF verrouillé, et tout ce que le
 * Cockpit en a tiré (notes du carnet, programme du voyage), reste sur l'iPhone ; seul le titre peut être cité.
 */
import type { ID } from '../db/types'
import { getMeta } from './actions'
import { isProgram, parseProgramId } from './program'

export interface Blocked { files: Set<ID>; notes: Set<ID>; trips: Set<string> }

export async function aiBlocked(): Promise<Blocked> {
  const cards = (await getMeta<Record<ID, { locked?: boolean }>>('docs')) ?? {}
  const files = new Set(Object.entries(cards).filter(([, c]) => c.locked).map(([id]) => id))
  const notes = new Set<ID>()
  const trips = new Set<string>()
  if (files.size) {
    const all = (await getMeta<Record<string, { key: string; pdfId?: string; notes?: Record<string, ID>; old?: Array<{ pdfId: ID }> }>>('trips')) ?? {}
    for (const t of Object.values(all)) {
      if (!t.pdfId || !files.has(t.pdfId)) continue
      trips.add(t.key)
      t.old?.forEach((o) => files.add(o.pdfId))
      Object.values(t.notes ?? {}).forEach((n) => notes.add(n))
    }
  }
  return { files, notes, trips }
}

/** Les événements qu'on peut montrer à l'IA : sans le programme d'un carnet verrouillé. */
export async function eventsForAi<T extends { id: string }>(events: T[]): Promise<T[]> {
  if (!events.some((e) => isProgram(e.id))) return events
  const { trips } = await aiBlocked()
  return trips.size ? events.filter((e) => !trips.has(parseProgramId(e.id)?.key ?? '')) : events
}
