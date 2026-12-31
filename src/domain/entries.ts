/** Les +1, chacun avec le jour et l'heure de l'endroit où il a été noté (V1.04) : à lire ici partout où on compte. */
import type { ResolutionEntry } from '../db/types'
import { here } from '../lib/localTime'
import { currentDb } from './actions'

export async function entriesHere(resolutionId?: string): Promise<ResolutionEntry[]> {
  const table = currentDb().resolutionEntries
  return here(await (resolutionId ? table.where('resolutionId').equals(resolutionId) : table).toArray())
}
