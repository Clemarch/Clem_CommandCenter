import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, getDrafts, knownEvents } from './calendar'
import { leftovers, removeDoc } from './docDelete'
import { importDocPdf } from './docPdf'
import { listDocs } from './docs'
import { resetGraphCache } from './network'
import { runJarvis } from './jarvis/run'
import { getTrips } from './tripImport'
import { importTripPdf } from './tripPdf'

const NOW = new Date(2027, 3, 1, 9, 0)
const carnet = `PORTUGAL
Du lundi 5 au mercredi 7 avril 2027
Version 1 du 1 avril 2027

L'ESSENTIEL
Maintenant : réserver le guide.

LUNDI 5 AVRIL — Lisbonne
• 14h · Tour de Belém

MARDI 6 AVRIL — Porto
• 9h-10h · Bus vers Porto
• 16h-17h · Train retour Lisbonne

MERCREDI 7 AVRIL — Retour
• 10h · Petit déjeuner

SOURCES
Blogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.
`
const pdf = (t: string) => new Blob([t], { type: 'application/pdf' })
const at = (h: number) => new Date(2027, 3, 6, h).toISOString()

describe('V0.84 : supprimer un document périmé', () => {
  let db: CockpitDB
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = new CockpitDB(`del-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    await A.setMeta('scriptVersion', 'V0.25')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const voyage = async () => {
    const r = await importTripPdf(pdf('v1'), async () => carnet, NOW)
    const trips = await getTrips()
    const mine = await A.createTask({ title: 'Acheter un adaptateur' })
    trips[r.tripKey!].tasks = { ...trips[r.tripKey!].tasks, x: mine }
    await A.setMeta('trips', trips)
    // Venu du guide, venu d'un billet, à toi
    await addEvent({ title: 'Bus vers Porto', start: at(9), end: at(10), noAutoTasks: true, confirm: false })
    await addEvent({ title: 'Train retour Lisbonne', start: at(16), end: at(17), notes: 'Référence : ABC123', noAutoTasks: true, confirm: false })
    await addEvent({ title: 'Dîner avec Ana', start: at(20), end: at(22), noAutoTasks: true, confirm: false })
    return (await listDocs(NOW))[0]
  }
  const events = async () => (await knownEvents()).map((e) => e.title).sort()

  it('un itinéraire part avec ses tâches et ses événements, pas le billet ni ce qui est à toi ; Annuler remet tout', async () => {
    const doc = await voyage()
    const left = await leftovers(doc, NOW)
    expect(left.events.map((e) => e.title)).toEqual(['Bus vers Porto'])
    expect(left.tasks.map((t) => t.title)).toContain('Acheter un adaptateur')
    const notes = await db.notes.filter((n) => !n.deletedAt).count()
    const { undo } = await removeDoc(doc, { tasks: left.tasks.map((t) => t.id), events: left.events.map((e) => e.id) })
    expect(await listDocs(NOW)).toEqual([])
    expect(await getTrips()).toEqual({})
    expect(await events()).toEqual(['Dîner avec Ana', 'Train retour Lisbonne'])
    expect(await db.notes.filter((n) => !n.deletedAt).count()).toBeLessThan(notes)
    expect((await db.projects.get(doc.projectId!))?.deletedAt).toBeUndefined()
    await undo()
    expect((await listDocs(NOW)).map((d) => d.id)).toEqual([doc.id])
    expect(await events()).toEqual(['Bus vers Porto', 'Dîner avec Ana', 'Train retour Lisbonne'])
    expect(await db.notes.filter((n) => !n.deletedAt).count()).toBe(notes)
    expect((await db.tasks.get(left.tasks[0].id))?.deletedAt).toBeUndefined()
  })

  it('sans rien cocher, seul le document part', async () => {
    const doc = await voyage()
    await removeDoc(doc)
    expect(await events()).toHaveLength(3)
    expect(await db.tasks.filter((t) => t.title === 'Acheter un adaptateur' && !t.deletedAt).count()).toBe(1)
  })

  it('une facture : la tâche « Payer » qui en vient est proposée, une note qui porte aussi du texte est gardée', async () => {
    const r = await importDocPdf(pdf('f'), 'Facture EDF.pdf', 'EDF\nFacture n° 10293847565\nNet à payer avant le 20/04/2027 : 84,20 €')
    const pay = await A.createTask({ title: 'Payer la facture EDF', details: 'Document : Facture EDF\nMontant : 84,20 €' })
    const n = await A.saveNote({ title: 'Compteur', body: 'Relevé du 1er avril', attachmentIds: [r.docId!] })
    const doc = (await listDocs(NOW)).find((d) => d.id === r.docId)!
    expect((await leftovers(doc, NOW)).tasks.map((t) => t.id)).toEqual([pay])
    await removeDoc(doc, { tasks: [pay] })
    expect(await listDocs(NOW)).toEqual([])
    const kept = await db.notes.get(n.id)
    expect(kept?.deletedAt).toBeUndefined()
    expect(kept?.attachmentIds).toEqual([])
  })

  it('« supprime l’itinéraire Portugal » : Jarvis montre ce qui en vient et attend ta réponse', async () => {
    await voyage()
    const r = await runJarvis('supprime l’itinéraire Portugal', { now: NOW })
    expect(r.message).toContain('Bus vers Porto')
    expect(r.message).not.toContain('Dîner avec Ana')
    expect(r.clarify?.options).toEqual(['Tout supprimer', 'Seulement le document', 'Non'])
    expect(await listDocs(NOW)).toHaveLength(1)
    await runJarvis('Tout supprimer', { now: NOW, answer: r.journalId })
    expect(await listDocs(NOW)).toHaveLength(0)
    expect((await getDrafts()).find((d) => d.title === 'Bus vers Porto')?.status ?? 'removed').toMatch(/remove/)
    expect(await events()).toContain('Dîner avec Ana')
  })

  it('un document que Jarvis ne reconnaît pas : il n’en propose pas un autre', async () => {
    await voyage()
    const r = await runJarvis('supprime le document assurance', { now: NOW })
    expect(r.message).not.toContain('PORTUGAL')
    expect(await listDocs(NOW)).toHaveLength(1)
  })
})
