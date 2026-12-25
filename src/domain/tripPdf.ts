/**
 * Un carnet de voyage importé directement en PDF dans le Cockpit (bouton « PDF » de la capture) :
 * le PDF est gardé sur l'iPhone pour le lire dans l'app, et son texte est rangé comme un carnet
 * partagé par Rappels (projet, notes par partie, tâches avec étape, date et niveaux).
 */
import { currentDb, getMeta, setMeta } from './actions'
import { nowIso, uid } from '../lib/ids'
import { parseTrip } from './trip'
import { importTrip, withPdf, type TripRecord } from './tripImport'
import type { Undo } from './actions/undo'

export interface PdfImport { ok: boolean; message: string; undo?: Undo; projectId?: string; tripKey?: string }

/** `toText` est injecté pour les tests (pdf.js ne tourne pas sans navigateur). */
export async function importTripPdf(file: Blob, toText?: (b: Blob) => Promise<string>, now: Date = new Date()): Promise<PdfImport> {
  const text = await (toText ?? (await import('../lib/pdf')).pdfToText)(file)
  const trip = parseTrip(text)
  if (!trip) {
    return { ok: false, message: 'Ce PDF ne ressemble pas à un carnet de voyage (il faut une période « du … au … » et des jours comme « LUNDI 7 DÉCEMBRE — … »).' }
  }
  const r = await importTrip(trip, now)
  if (!r.ok) return { ok: false, message: r.message }
  const db = currentDb()
  const id = uid()
  await db.attachments.add({ id, blob: file, mime: file.type || 'application/pdf', bytes: file.size, ...(text ? { text } : {}), createdAt: nowIso() })
  const key = r.tripKey ?? trip.key
  const trips = (await getMeta<Record<string, TripRecord>>('trips')) ?? {}
  // L'ancienne version du PDF n'est plus référencée : le ménage de la corbeille la retirera
  await setMeta('trips', { ...trips, [key]: withPdf(trips[key], id) })
  return {
    ok: true,
    message: `${r.message} · PDF lisible dans le Cockpit`,
    projectId: r.projectId,
    tripKey: key,
    undo: async () => { await r.undo?.(); await db.attachments.delete(id) },
  }
}

/** Le carnet (et son PDF) lié à un projet, s'il y en a un. */
export async function tripOfProject(projectId: string): Promise<TripRecord | null> {
  const trips = (await getMeta<Record<string, TripRecord>>('trips')) ?? {}
  // Deux carnets dans le même projet (le voyage, puis son étape en détail) : le dernier rangé
  return Object.values(trips).filter((t) => t.projectId === projectId).sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0] ?? null
}
