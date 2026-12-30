import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, getDrafts } from './calendar'
import { addPdf, readImageDoc } from './jarvis/docCommands'
import { listDocs, patchDoc } from './docs'
import { importDocPdf } from './docPdf'
import { attachMailFiles } from './mailFiles'
import { tripProgram } from './program'
import { editProgram } from './programEdit'
import { applyShift, clockOf, dismissShift, findShifts, hiddenTickets, hideTicket, ticketKey, ticketsNow } from './tickets'
import { getTrips, type TripRecord } from './tripImport'

vi.mock('../lib/pdf', () => ({ pdfToText: async () => '' }))
/** Voyage inventé : bus de 8h (arrivée 11h), puis temple, déjeuner et massage. */
const NOW = new Date('2027-03-10T18:00:00')
const D = '2027-03-11'
const body = (more = '') => `• 8h-11h · Bus Rio Ica → Hue\n• 12h15-13h15 · Déjeuner au marché\n• 14h-16h · Visite du temple${more}`
const trip = (b = body()): TripRecord => ({ key: 'vn', title: 'Pérou', projectId: 'p', start: '2027-03-05', end: '2027-03-20', importedAt: '2027-03-01T00:00:00Z', notes: {}, tasks: {}, days: [{ date: D, label: 'JEUDI 11 MARS', title: 'Route vers Hue', body: b, todos: [] }] }) as unknown as TripRecord
const ticket = (time = '09:45', end: string | undefined = '13:05', text = 'Bus Rio Ica → Hue') => importDocPdf(new Blob([time + end], { type: 'application/pdf' }), 'billet.pdf', '', { mail: { subject: 'Billet', at: NOW.toISOString(), made: text }, about: { day: D, time, ...(end ? { end } : {}), text } })
const shifts = async (now = NOW) => findShifts(await listDocs(now), now)
const program = async () => tripProgram((await getTrips()).vn, D).map((m) => `${clockOf(m.start)} ${m.title}`)

describe('V0.65 : les billets corrigent et accompagnent la journée', () => {
  let db: CockpitDB
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = new CockpitDB(`tickets-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('trips', { vn: trip() })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('le bus part à 9h45 et non à 8h : la suite est décalée en un geste, puis annulable', async () => {
    await ticket()
    const [s] = await shifts()
    expect(s).toMatchObject({ day: D, ride: { title: 'Bus Rio Ica → Hue', from: 480, to: 585, end: 785 }, doc: { title: 'Bus Rio Ica → Hue' }, stuck: [] })
    // Les écarts du carnet sont gardés : 1h15 après le bus, 45 min après le déjeuner
    expect(s.rows.map((r) => `${clockOf(r.from)} ${clockOf(r.to)} ${clockOf(r.end)}`)).toEqual(['12h15 14h20 15h20', '14h 16h05 18h05'])
    const r = await applyShift(s)
    expect(r).toMatchObject({ ok: true })
    expect(r.message).toContain('2 moments décalés')
    expect(await program()).toEqual(['9h45 Bus Rio Ica → Hue', '14h20 Déjeuner au marché', '16h05 Visite du temple'])
    expect(await shifts()).toEqual([])
    await r.undo()
    expect(await program()).toEqual(['8h Bus Rio Ica → Hue', '12h15 Déjeuner au marché', '14h Visite du temple'])
    expect(await shifts()).toHaveLength(1)
  })

  it('même heure, ou à quelques minutes : rien à dire ; « Laisser » ne revient pas, et s’annule', async () => {
    await ticket('08:05', '11:00')
    expect(await shifts()).toEqual([])
    await ticket()
    const [s] = await shifts()
    const undo = await dismissShift(s.key)
    expect(await shifts()).toEqual([])
    await undo()
    expect(await shifts()).toHaveLength(1)
  })

  it('une réservation ne bouge pas : ce qui ne tient plus est dit', async () => {
    await A.setMeta('trips', { vn: trip(body('\n• 17h-18h · Bateau Hue → Rio Colca')) })
    await ticket('12:00', '15:10')
    const [s] = await shifts()
    expect(s.rows.some((r) => /Bateau/.test(r.title))).toBe(false)
    expect(s.stuck.join(' ')).toMatch(/temple.*ne tient plus avant « Bateau/)
  })

  it('un départ plus tôt ne décale pas la suite, mais dit ce qui déborde', async () => {
    await A.setMeta('trips', { vn: trip('• 7h-8h · Petit-déjeuner\n• 9h-11h · Bus Rio Ica → Hue\n• 14h-16h · Visite du temple') })
    await ticket('07:30', '09:30')
    const [s] = await shifts()
    expect(s.rows).toEqual([])
    expect(s.stuck).toEqual(['« Petit-déjeuner » finit à 8h, après le départ'])
  })

  it('un billet d’un autre trajet, un autre jour ou sans rapport ne touche à rien', async () => {
    await ticket('09:45', '13:05', 'Vol San Blas → Cuzco')
    await importDocPdf(new Blob(['f'], { type: 'application/pdf' }), 'Facture.pdf', 'Facture\nNet à payer avant le 11/03/2027 : 20 €')
    expect(await shifts()).toEqual([])
    await A.setMeta('docs', {})
    await ticket()
    // Le bus est déjà arrivé
    expect(await shifts(new Date(`${D}T14:00:00`))).toEqual([])
  })

  it('l’heure corrigée à la main par la personne propose aussi la suite', async () => {
    const bus = tripProgram((await getTrips()).vn, D)[0]
    await editProgram(bus.id, { start: new Date(`${D}T09:45`).toISOString(), end: new Date(`${D}T13:05`).toISOString() })
    const [s] = await shifts()
    expect(s.doc).toBeUndefined()
    expect(s).toMatchObject({ ride: { from: 480, to: 585 } })
    expect(s.rows).toHaveLength(2)
    await applyShift(s)
    expect(await shifts()).toEqual([])
  })

  it('le billet se montre deux heures avant, jusqu’à l’arrivée ; masquable', async () => {
    await ticket()
    const docs = await listDocs(NOW)
    const see = (t: string) => ticketsNow(docs, new Date(`${D}T${t}`))
    expect(see('07:40')).toEqual([])
    expect(see('08:25')).toMatchObject([{ in: 80, text: 'Bus Rio Ica → Hue' }])
    expect(see('12:00')).toHaveLength(1)
    expect(see('13:10')).toEqual([])
    const t = see('08:25')[0]
    const undo = await hideTicket(t)
    expect((await hiddenTickets()).has(ticketKey(t))).toBe(true)
    await undo()
    expect((await hiddenTickets()).size).toBe(0)
  })

  it('l’heure d’achat n’est pas un départ', async () => {
    await importDocPdf(new Blob(['t'], { type: 'application/pdf' }), 'Billet.pdf', 'Billet de train\nPassager : A. Martin\nPayé le 10/03/2027 à 18:30\nHue → Cuzco\n15/03/2027 à 07:10')
    const docs = await listDocs(NOW)
    expect(docs[0].type).toBe('ticket')
    expect(docs[0].dates.length).toBeGreaterThan(1)
    expect(ticketsNow(docs, NOW)).toEqual([])
    expect(ticketsNow(docs, new Date('2027-03-15T06:00:00'))).toHaveLength(1)
  })

  it('trajet de nuit : encore là après minuit ; un document traité ne se montre plus', async () => {
    const r = await ticket('22:00', '06:00', 'Train de nuit Hue → Cuzco')
    const at = new Date('2027-03-12T03:00:00')
    expect(ticketsNow(await listDocs(at), at)).toHaveLength(1)
    await patchDoc(r.docId!, { done: true })
    expect(ticketsNow(await listDocs(at), at)).toEqual([])
  })

  it('un billet en image est un document, trouvable et lisible par Jarvis à la demande', async () => {
    const png = new Blob(['PNG'], { type: 'image/png' })
    const r = await addPdf(png, 'IMG_2041.PNG', NOW)
    const id = r.screen!.kind === 'doc' ? r.screen!.id : ''
    let [d] = await listDocs(NOW)
    expect(d).toMatchObject({ id, title: 'Image du 10 mars', card: { image: true, scan: true } })
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ text: 'Billet de bus\nBooking ID: 5566\nRio Ica → Hue\n11/03/2027 à 09:45' }))))
    const read = await readImageDoc(id, NOW)
    expect(read.ok).toBe(true)
    ;[d] = await listDocs(NOW)
    expect(d).toMatchObject({ type: 'ticket', card: { image: true, scan: false } })
    expect(d.dates[0]).toMatchObject({ day: D, time: '09:45' })
    await read.undo!()
    ;[d] = await listDocs(NOW)
    expect(d.card.scan).toBe(true)
    // Verrouillé : l'image ne part pas
    await patchDoc(id, { locked: true })
    expect((await readImageDoc(id, NOW)).message).toContain('verrouillé')
  })

  it('un e-mail qui corrige seulement l’heure d’un événement garde aussi son billet', async () => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ name: 'billet.png', type: 'image/png', data: btoa('PNG') }))))
    const { draft } = await addEvent({ title: 'Bus Rio Ica → Hue', start: new Date(`${D}T09:45`).toISOString(), end: new Date(`${D}T13:05`).toISOString(), confirm: true, noAutoTasks: true })
    vi.setSystemTime(new Date(NOW.getTime() + 60_000))
    const since = new Date().toISOString()
    const mail = 'De : A. Martin\nObjet : Nouvel horaire\n\nVoir le billet.\n[cockpit-mail m9 0:image%2Fpng:billet.png 1:image%2Fpng:logo.png]'
    expect((await attachMailFiles(mail, since)).count).toBe(0)
    expect((await attachMailFiles(mail, since, [draft.id])).count).toBe(1)
    const [d] = await listDocs()
    expect(d).toMatchObject({ title: 'Bus Rio Ica → Hue', type: 'ticket', dates: [{ day: D, time: '09:45', end: '13:05' }] })
    expect((await getDrafts())).toHaveLength(1)
    expect(await shifts()).toHaveLength(1)
  })
})
