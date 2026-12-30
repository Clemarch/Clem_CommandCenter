/**
 * Reprendre l'existant (V0.74), une seule fois : avant la V0.71, chaque nouvelle version d'un guide faisait un voyage à
 * part. Les versions d'un même voyage se fondent dans la plus récente, puis Jarvis propose le ménage du Calendrier.
 */
import { format } from 'date-fns'
import { getMeta, setMeta } from './actions'
import { attachmentText } from './jarvis/noteText'
import type { JarvisResult } from './jarvis/run'
import { parseTrip } from './trip'
import { getTrips, importTrip, sameTrip, withPdf, type TripRecord } from './tripImport'

const DONE = 'tripCatchup74'

/** Les voyages pas encore finis qui sont rangés plusieurs fois, la meilleure version d'abord. */
export function apart(trips: Record<string, TripRecord>, today: string): TripRecord[][] {
  const left = Object.values(trips).filter((t) => t.end && t.end >= today)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0) || b.importedAt.localeCompare(a.importedAt))
  const out: TripRecord[][] = []
  while (left.length) {
    const first = left.shift()!
    const same = left.filter((t) => sameTrip(first, t))
    for (const t of same) left.splice(left.indexOf(t), 1)
    if (same.length) out.push([first, ...same])
  }
  return out
}

/** Relit la meilleure version et la range : les autres deviennent ses anciennes versions. null : rien à reprendre. */
export async function mergeVersions(now: Date = new Date()): Promise<JarvisResult | null> {
  const { journaled } = await import('./jarvis/run')
  const { tripProposal } = await import('./jarvis/tripCalendar')
  const groups = apart(await getTrips(), format(now, 'yyyy-MM-dd'))
  const ready: Array<{ best: TripRecord; count: number; text: string }> = []
  for (const [best, ...rest] of groups) {
    const text = best.pdfId ? (await attachmentText(best.pdfId).catch(() => null))?.text : undefined
    // Sans son PDF, la meilleure version ne peut pas être relue : rien n'est touché
    if (text && parseTrip(text)) ready.push({ best, count: rest.length + 1, text })
  }
  if (!ready.length) return null
  return journaled('Remettre mes voyages en ordre', { source: 'app', now }, async () => {
    const said: string[] = []
    const undos: Array<() => Promise<void>> = []
    let last: TripRecord | undefined
    for (const { best, count, text } of ready) {
      const r = await importTrip(parseTrip(text)!, now)
      if (!r.ok || !r.tripKey) continue
      if (r.undo) undos.unshift(r.undo)
      const trips = await getTrips()
      const rec = withPdf(trips[r.tripKey], best.pdfId!)
      const old = rec.old?.filter((o, i, all) => o.pdfId !== best.pdfId && all.findIndex((x) => x.pdfId === o.pdfId) === i)
      last = { ...rec, old }
      await setMeta('trips', { ...trips, [r.tripKey]: last })
      said.push(`« ${last.title} » était rangé ${count} fois : il n’y en a plus qu’un, ${last.version ? `la v${last.version}` : 'le plus récent'}. Les autres restent lisibles dans ses anciennes versions.`)
    }
    if (!last) return { ok: false, message: 'Tes voyages n’ont pas pu être relus, je n’ai rien changé.' }
    const p = await tripProposal(last, now)
    return { ...p, message: `${said.join('\n')}\n${p.message}`, undo: async () => { for (const u of undos) await u() } }
  })
}

/** Au premier lancement après la mise à jour. */
export async function catchUp(now: Date = new Date()): Promise<void> {
  if (await getMeta(DONE)) return
  await setMeta(DONE, now.toISOString())
  const r = await mergeVersions(now)
  if (r?.ok) (await import('./jarvis/run')).announce([r])
}
