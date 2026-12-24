import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent } from './calendar'
import { cleanSubject, docTitle, projectForDoc, tidyMailNotes } from './docFiling'
import { importDocPdf } from './docPdf'
import { getCards, isJustDoc, listDocs, readMissing } from './docs'
import { attachMailFiles } from './mailFiles'

/** Réservation inventée. */
const TICKET = 'Booking confirmation\nBooking ID: 90817263\nPassenger: A. Martin\nHoi An → Hue\nThursday, December 24, 2026 at 09:45 - 13:05\nSeat 12\nBus company office: Hanoi'
let pdfText = TICKET
vi.mock('../lib/pdf', () => ({ pdfToText: async () => pdfText }))
const pdf = (s = '%PDF') => new Blob([s], { type: 'application/pdf' })
const MAIL = 'E-mail reçu le 2026-12-23 (iCloud)\nDe : A. Martin <a@perso.example>\nObjet : Fwd: Booking confirmation #ZZTOP42\n\nVoici le billet.\n[cockpit-mail m7 0:application%2Fpdf:bus_booking_90817263.pdf]'

describe('V0.64 : un PDF reçu par e-mail est un document, rangé dans son projet', () => {
  let db: CockpitDB
  let vn: string
  beforeEach(async () => {
    db = new CockpitDB(`filing-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    pdfText = TICKET
    vn = await A.createProject({ name: 'Vietnam' })
    await A.createProject({ name: 'Maldives' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T20:00:00'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ name: 'bus_booking_90817263.pdf', type: 'application/pdf', data: btoa('%PDF'), url: 'https://box.example/f/a' }))))
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('le nom : ce que Jarvis en a tiré, sinon l’objet parlant, sinon le trajet, sinon le fichier', () => {
    expect(cleanSubject('Fwd: Re: Booking confirmation #ZZTOP42')).toBe('Booking confirmation')
    const base = { file: 'bus_booking_90817263.pdf', type: 'ticket' as const, dates: [] }
    expect(docTitle({ ...base, subject: 'Fwd: Booking confirmation #ZZTOP42', made: 'Bus Hoi An → Hue' })).toBe('Bus Hoi An → Hue')
    expect(docTitle({ ...base, subject: 'TR : Contrat de location du vélo' })).toBe('Contrat de location du vélo')
    expect(docTitle({ ...base, subject: 'Booking confirmation', dates: [{ day: '2026-12-24', text: 'Hoi An → Hue' }] })).toBe('Hoi An → Hue')
    expect(docTitle({ ...base, subject: 'Booking confirmation' })).toBe('Billet bus')
  })

  it('le billet d’un e-mail : un document au nom de l’événement, dans le bon projet, sans note', async () => {
    const since = new Date(Date.now() - 1000).toISOString()
    await addEvent({ title: 'Bus Hoi An → Hue', start: '2026-12-24T09:45:00+07:00', confirm: true, noAutoTasks: true })
    const r = await attachMailFiles(MAIL, since)
    expect(r).toMatchObject({ count: 1, project: 'Vietnam' })
    const [d] = await listDocs()
    expect(d).toMatchObject({ title: 'Bus Hoi An → Hue', projectId: vn, own: true, type: 'ticket' })
    expect(d.card.mail).toMatchObject({ subject: 'Fwd: Booking confirmation #ZZTOP42' })
    expect(d.card.mail?.from).toBeUndefined()
    const note = (await db.notes.get(d.noteId!))!
    expect(isJustDoc(note, new Set(Object.keys(await getCards())))).toBe(true)
    // Le même e-mail relu : pas de deuxième exemplaire
    await attachMailFiles(MAIL, since)
    expect(await listDocs()).toHaveLength(1)
    await r.undo?.()
    expect(await listDocs()).toHaveLength(0)
  })

  it('le projet n’est choisi que s’il est évident', async () => {
    const pick = async (title: string, type: 'ticket' | 'invoice' | 'manual', text = '') => (await projectForDoc({ title, type, dates: [], text })).project?.name
    expect(await pick('Confirmation', 'ticket', TICKET)).toBe('Vietnam')
    // Deux pays, deux projets : à toi de choisir
    const two = await projectForDoc({ title: 'Vol Hanoi → Maldives', type: 'ticket', dates: [] })
    expect(two.project).toBeUndefined()
    expect(two.choices.map((p) => p.name).sort()).toEqual(['Maldives', 'Vietnam'])
    // Une facture ou une notice qui cite un pays n'est pas un voyage
    expect(await pick('Notice du mixeur', 'manual', 'Fabriqué au Vietnam')).toBeUndefined()
    expect(await pick('Facture de gaz', 'invoice')).toBeUndefined()
  })

  it('un projet choisi à la main passe devant', async () => {
    const other = await A.createProject({ name: 'Papiers' })
    const r = await importDocPdf(pdf(), 'billet.pdf', TICKET, { projectId: other })
    expect((await listDocs()).find((d) => d.id === r.docId)?.projectId).toBe(other)
  })

  it('les notes d’avant redeviennent des documents ; une note où tu as écrit ne bouge pas', async () => {
    const make = async (extra = '') => {
      const id = `a${Math.random()}`
      await db.attachments.add({ id, blob: pdf(), mime: 'application/pdf', bytes: 4, name: 'bus_booking_90817263.pdf', text: TICKET, createdAt: new Date().toISOString() })
      return A.saveNote({ title: '📎 Fwd: Booking confirmation #ZZTOP42', body: `Pièce jointe « bus_booking_90817263.pdf » de l’e-mail de A. Martin du 23 décembre 2026.${extra}`, attachmentIds: [id] })
    }
    const poor = await make()
    const real = await make('\n\nPenser à prendre les passeports.')
    expect(await tidyMailNotes()).toBe(1)
    await readMissing()
    const n = (await db.notes.get(poor.id))!
    expect(n).toMatchObject({ body: '', projectId: vn, title: 'Hoi An → Hue' })
    expect(isJustDoc(n, new Set(Object.keys(await getCards())))).toBe(true)
    expect((await db.notes.get(real.id))?.body).toContain('passeports')
    expect(await tidyMailNotes()).toBe(0)
  })
})
