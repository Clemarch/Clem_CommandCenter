import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderFiles, sendFolder } from '../bridge/folder'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { importDocPdf } from './docPdf'
import { getCards } from './docs'
import { getJournal } from './jarvis/journal'
import { catchUp } from './tripCatchup'
import { getTrips, type TripRecord } from './tripImport'
import { importTripPdf } from './tripPdf'

const NOW = new Date(2027, 3, 1, 9, 0)
const carnet = (v: number) => `PORTUGAL
Du lundi 5 au ${v === 1 ? 'mercredi 7' : 'jeudi 8'} avril 2027
Version ${v} du ${v} avril 2027

L'ESSENTIEL
Maintenant : réserver le guide.

LUNDI 5 AVRIL — Lisbonne
• 14h · Tour de Belém
On dort : Alfama

MARDI 6 AVRIL — ${v === 1 ? 'Sintra' : 'La frontière'}
${v === 1 ? '• 9h-10h · Bus vers Sintra' : '• 13h-15h · Minivan vers la frontière'}

MERCREDI 7 AVRIL — Douro
• 9h30-12h · Bateau lent du Douro
${v === 1 ? '' : '\nJEUDI 8 AVRIL — Retour\n• 8h-11h · Train Porto → Lisbonne\n'}
SOURCES
Blogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.
`

describe('V0.74 : reprendre l’existant', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const db = new CockpitDB(`catch-${Math.random()}`)
    A.useDb(db)
    await seed(db)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  /** Comme avant la V0.71 : la v1 est restée un voyage à part, avec son PDF. */
  const twice = async () => {
    const one = await importTripPdf(new Blob(['v1'], { type: 'application/pdf' }), async () => carnet(1), NOW)
    const first = (await getTrips())[one.tripKey!]
    await A.setMeta('trips', {})
    const two = await importTripPdf(new Blob(['v2v2'], { type: 'application/pdf' }), async () => carnet(2), NOW)
    const trips = await getTrips()
    await A.setMeta('trips', { 'ancienne-cle': { ...first, key: 'ancienne-cle', importedAt: new Date(2027, 3, 3).toISOString() }, ...trips })
    return { v1: first.pdfId!, v2: trips[two.tripKey!].pdfId! }
  }

  it('fond les versions d’un même voyage, garde l’ancien PDF et propose le Calendrier, une seule fois', async () => {
    const { v1, v2 } = await twice()
    await catchUp(NOW)
    const trips = Object.values(await getTrips()) as TripRecord[]
    expect(trips).toHaveLength(1)
    expect(trips[0]).toMatchObject({ version: 2, pdfId: v2, end: '2027-04-08' })
    expect(trips[0].old?.map((o) => o.pdfId)).toEqual([v1])
    const said = (await getJournal()).at(-1)!
    expect(said.reply).toContain('était rangé 2 fois')
    expect(said.reply).toContain('Minivan vers la frontière')
    expect(said.reply).not.toContain('Bus vers Sintra')
    const n = (await getJournal()).length
    await catchUp(NOW)
    expect(await getJournal()).toHaveLength(n)
  })

  it('un seul voyage : rien ne bouge et Jarvis ne dit rien', async () => {
    await importTripPdf(new Blob(['v2'], { type: 'application/pdf' }), async () => carnet(2), NOW)
    const before = await getTrips()
    expect(Object.keys(before)).toHaveLength(1)
    const n = (await getJournal()).length
    await catchUp(NOW)
    expect(await getTrips()).toEqual(before)
    expect(await getJournal()).toHaveLength(n)
  })

  it('le dossier : un rangement par genre, des noms lisibles et jamais deux fois le même', async () => {
    const pdf = (t: string) => new Blob([t], { type: 'application/pdf' })
    await importDocPdf(pdf('a'), 'Bus_Porto.pdf', 'Billet électronique\nPassager : A. Test\nBus Lisbonne - Porto\n06/04/2027 08:15')
    vi.setSystemTime(new Date(NOW.getTime() + 1000))
    await importDocPdf(pdf('bb'), 'Bus: Porto.pdf', 'Billet électronique\nPassager : B. Test\nBus Lisbonne - Porto\n06/04/2027 08:15')
    const files = await folderFiles()
    expect(files.map((f) => f.path)).toEqual(['Billets/2027-04-06 Bus Porto.pdf', 'Billets/2027-04-06 Bus Porto (2).pdf'])
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const post = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', post)
    expect(await sendFolder()).toBe(true)
    expect(await sendFolder()).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('un relevé bancaire ou un avis d’impôt est verrouillé pour l’IA, pas une facture qui porte un IBAN', async () => {
    const pdf = (t: string) => new Blob([t], { type: 'application/pdf' })
    const bank = await importDocPdf(pdf('r'), 'mars.pdf', 'Banque du Test\nRelevé de compte\nSolde au 31/03/2027')
    const bill = await importDocPdf(pdf('ff'), 'facture.pdf', 'Facture n° 12\nTotal TTC 40 €\nTVA 8 €\nRèglement par virement, IBAN FR76')
    const cards = await getCards()
    expect(cards[bank.docId!].locked).toBe(true)
    expect(cards[bill.docId!]?.locked).toBeUndefined()
  })
})
