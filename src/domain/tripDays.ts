/**
 * V1.04, une fois : ce que tu as noté pendant le voyage en cours, avant que l'app garde le décalage de l'iPhone, reçoit celui
 * d'ici. Sinon, au retour, un +1 de 0 h 30 reculerait d'un jour. Ce qui date d'avant le voyage, ou du jour du départ, ne bouge pas.
 */
import { addDays, parseISO } from 'date-fns'
import { offsetOf } from '../lib/localTime'
import { currentDb } from './actions'
import { currentTrip } from './tripImport'

export async function keepTripDays(now: Date = new Date()): Promise<number> {
  const trip = await currentTrip(now)
  if (!trip?.start) return 0
  const db = currentDb()
  const from = addDays(parseISO(trip.start), 1).toISOString()
  const off = offsetOf(now)
  const dated = { resolutionEntries: 'at', threadSessions: 'at', events: 'at', past: 'start' }
  return db.transaction('rw', Object.keys(dated), async () => {
    let n = 0
    for (const [table, at] of Object.entries(dated)) n += await db.table(table).where(at).aboveOrEqual(from).filter((r) => r.off === undefined).modify({ off })
    return n
  })
}
