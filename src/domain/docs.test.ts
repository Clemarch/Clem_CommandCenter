import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, agendaEvents, getDrafts } from './calendar'
import { importDocPdf } from './docPdf'
import { aiBlocked } from './docLock'
import { getCards, isJustDoc, listDocs, patchDoc, readMissing, renameDoc, usefulNow } from './docs'
import { gatherContext } from './jarvis/context'
import { addPdf, docProposal, summarizeDoc } from './jarvis/docCommands'
import { buildContext, toCommand } from './jarvis/ai'
import { getJournal, undoJournal } from './jarvis/journal'
import { noteContent } from './jarvis/noteText'
import { buildCtx, execute, runJarvis } from './jarvis/run'
import { receiveTrip } from './jarvis/tripCalendar'
import { tripContext } from './jarvis/tripAnswer'
import { resetGraphCache } from './network'
import { carryEdits, diffDays, parseProgramId, programEvents } from './program'
import { currentTrip, getTrips } from './tripImport'

const NOW = new Date(2027, 1, 1, 7, 0)
const pdf = () => new Blob(['%PDF'], { type: 'application/pdf' })
/** Voyage inventé. */
const carnet = (v = 1, boat = '9h15') => `MALDIVES
Du lundi 1er au mercredi 3 février 2027
Version ${v} du 5 janvier 2027

L'ESSENTIEL
Maintenant : réserver le guide.

LUNDI 1ER FÉVRIER — Raies manta
• 8h30 · Sortie snorkeling, retour vers 12h
• 17h30 · Plage des bikinis
• Massage (18h30-20h)
On dort : Coral Guesthouse, Maafushi

MARDI 2 FÉVRIER — Bateau vers Baa
• ${boat} · Speedboat Malé → Baa, arrivée vers ${v > 1 ? '13h' : '12h'}
• 15h · Visite du village
On dort : Dharavandhoo

MERCREDI 3 FÉVRIER — Plage
• 10h · Kayak
On dort : Dharavandhoo

SOURCES
Blogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.
`
const EDF = 'EDF\nFacture n° 10293847565\nDate de facture : 15/01/2027\nNet à payer avant le 05/02/2027 : 84,20 €'
const CUISINE = 'Planning du chantier cuisine 2027\n04/02 Démolition\n05/02 Plomberie, 9h\n11/02 Pose des meubles 8h-17h\n20/02 au plus tard : solde à payer 2 300 €'

describe('V0.52 : documents et retouches', () => {
  let db: CockpitDB
  let sent: string[]
  beforeEach(async () => {
    db = new CockpitDB(`docs-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const withAi = async (reply: unknown) => {
    sent = []
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(JSON.stringify({ content: JSON.stringify(reply) }), { status: 200 }) }))
  }
  const trip = (v?: number, boat?: string) => receiveTrip(pdf(), 'maldives', carnet(v, boat), 'mon itinéraire', NOW)
  const bill = () => importDocPdf(pdf(), 'Facture EDF.pdf', EDF)
  const day = async (d: string) => programEvents(Object.values(await getTrips())).filter((e) => new Date(e.start).toDateString() === new Date(`${d}T12:00`).toDateString()).map((e) => `${new Date(e.start).toTimeString().slice(0, 5)}-${new Date(e.end).toTimeString().slice(0, 5)} ${e.title}`)
  const only = async (title: string) => (await listDocs(NOW)).find((d) => d.title === title)!

  it('chaque PDF a sa fiche, son badge et sa place, quel que soit le sujet', async () => {
    await trip(); await bill()
    const pid = await A.createProject({ name: 'Cuisine' })
    const c = await importDocPdf(pdf(), 'Planning cuisine.pdf', CUISINE)
    await A.setNoteMeta(c.noteId!, { projectId: pid })
    const docs = await listDocs(NOW)
    expect(docs.map((d) => [d.title, d.type, d.badge?.text]).sort()).toEqual([['Facture EDF', 'invoice', 'à payer dans 4 j'], ['Maldives', 'trip', 'en cours'], ['Planning cuisine', 'planning', 'dans 3 j']])
    expect((await only('Planning cuisine')).projectId).toBe(pid)
    expect(docs.every((d) => usefulNow(d, NOW))).toBe(true)
    const cards = new Set(Object.keys(await getCards()))
    expect(isJustDoc((await db.notes.get(c.noteId!))!, cards)).toBe(true)
  })

  it('un ancien PDF reçoit sa fiche ; une facture en retard reste signalée jusqu’au paiement', async () => {
    await db.attachments.add({ id: 'vieux', blob: pdf(), mime: 'application/pdf', bytes: 4, name: 'Facture eau.pdf', text: 'Facture d’eau\nNet à payer avant le 20/01/2027 : 31,00 €', createdAt: NOW.toISOString() })
    await A.saveNote({ title: 'Eau', body: '', attachmentIds: ['vieux'] })
    expect(await readMissing(NOW)).toBe(1)
    expect(await readMissing(NOW)).toBe(0)
    expect((await only('Eau')).badge?.text).toBe('échéance passée')
    await patchDoc('vieux', { done: true })
    expect((await only('Eau')).badge?.text).toBe('payée')
  })

  it('un planning sans rapport avec un voyage donne agenda et tâches, à cocher, sans doublon', async () => {
    await importDocPdf(pdf(), 'Planning cuisine.pdf', CUISINE)
    const id = (await only('Planning cuisine')).id
    const r = await docProposal(id, NOW)
    expect(r.clarify?.review).toHaveLength(4)
    expect(await getDrafts()).toHaveLength(0)
    for (const c of r.pending![0].commands) await execute(c)
    expect((await getDrafts()).map((d) => d.title)).toEqual(['Démolition : Planning cuisine', 'Plomberie : Planning cuisine', 'Pose des meubles'])
    const task = (await db.tasks.toArray()).find((t) => /^Solde/.test(t.title))
    expect(new Date(task!.hardDeadline!).getDate()).toBe(20)
    expect((await docProposal(id, NOW)).message).toMatch(/déjà dans ton agenda/)
  })

  it('sans IA, un PDF joint dans la conversation propose quand même ses dates', async () => {
    const d = await bill()
    const r = await runJarvis('lis ce document', { now: NOW, attached: { kind: 'pdf', label: 'PDF « Facture EDF »', text: EDF, noteId: d.noteId } })
    expect(r.clarify?.question).toBe('Je l’ajoute ?')
    await runJarvis('ok', { now: NOW })
    expect((await db.tasks.toArray()).filter((t) => t.hardDeadline).map((t) => t.title)).toContain('Payer la facture EDF')
  })

  it('on corrige la fiche en répondant, et tout s’annule', async () => {
    const d = await bill()
    const focus = [{ type: 'note' as const, id: d.noteId!, label: 'Facture EDF', auto: true }]
    expect((await runJarvis('l’échéance est le 12 février', { now: NOW, focus })).message).toContain('12 févr')
    expect((await only('Facture EDF')).next?.day).toBe('2027-02-12')
    // Le fil suffit ensuite, sans rouvrir le document
    await runJarvis('c’est un contrat', { now: NOW })
    expect((await only('Facture EDF')).type).toBe('contract')
    await undoJournal((await getJournal()).at(-1)!.id)
    expect((await only('Facture EDF')).type).toBe('invoice')
    await runJarvis('c’est payé', { now: NOW })
    expect((await only('Facture EDF')).badge?.text).toBe('payée')
    const pid = await A.createProject({ name: 'Maison' })
    await runJarvis('range ce document dans Maison', { now: NOW })
    expect((await only('Facture EDF')).projectId).toBe(pid)
    await runJarvis('renomme ce document en Électricité janvier', { now: NOW })
    expect((await only('Électricité janvier')).id).toBeTruthy()
  })

  it('une tâche « Payer … » ou une question n’est pas prise pour une correction de fiche', async () => {
    const d = await bill()
    const focus = [{ type: 'note' as const, id: d.noteId!, label: 'Facture EDF', auto: true }]
    await runJarvis('c’est quand l’échéance ?', { now: NOW, focus })
    await runJarvis('rappelle-moi l’échéance le 9 février', { now: NOW, focus })
    expect((await only('Facture EDF')).next?.day).toBe('2027-02-05')
  })

  it('le programme se retouche en parlant : heure, retrait, ajout, jour', async () => {
    await trip()
    expect((await runJarvis('décale le massage à 20h', { now: NOW })).message).toContain('au lieu de 18h30')
    expect(await day('2027-02-01')).toContain('20:00-21:30 Massage')
    await runJarvis('enlève la plage des bikinis', { now: NOW })
    expect((await day('2027-02-01')).join()).not.toContain('bikinis')
    await runJarvis('le speedboat est à 11h et non 9h15', { now: NOW })
    expect((await day('2027-02-02'))[0]).toMatch(/^11:00/)
    await runJarvis('ajoute un dîner poisson à 21h au programme de mercredi', { now: NOW })
    expect(await day('2027-02-03')).toContain('21:00-22:00 Dîner poisson')
    await runJarvis('déplace le kayak à mardi 2 à 18h', { now: NOW })
    expect((await day('2027-02-02')).join()).toContain('18:00-19:00 Kayak')
    expect((await day('2027-02-03')).join()).not.toContain('Kayak')
    // L'agenda du jour suit, et tout s'annule
    expect((await agendaEvents()).some((e) => /bikinis/.test(e.title))).toBe(false)
    await undoJournal((await getJournal()).at(-1)!.id)
    expect((await day('2027-02-03')).join()).toContain('Kayak')
  })

  it('l’événement déjà dans le Calendrier suit, dans les deux sens', async () => {
    await trip()
    await runJarvis('ok', { now: NOW })
    const boat = (await getDrafts()).find((d) => /Speedboat/.test(d.title))!
    await runJarvis('le speedboat est à 14h', { now: NOW })
    expect(new Date((await getDrafts()).find((d) => d.id === boat.id)!.start).getHours()).toBe(14)
    expect((await agendaEvents()).filter((e) => /Speedboat/.test(e.title))).toHaveLength(1)
    const r = await execute({ kind: 'eventEdit', eventId: boat.id, start: new Date(2027, 1, 2, 16).toISOString() })
    expect((await day('2027-02-02')).join()).toContain('16:00')
    await r.undo!()
    expect((await day('2027-02-02')).join()).toContain('14:00')
    await execute({ kind: 'eventDelete', eventId: boat.id })
    expect((await agendaEvents()).some((e) => /Speedboat/.test(e.title))).toBe(false)
  })

  it('deux moments et une tâche partagent le mot : le bon moment est choisi, la tâche ne bouge pas', async () => {
    await receiveTrip(pdf(), 'maldives', carnet().replace('• 10h · Kayak', '• 9h · Tour en bateau, puis un massage\n• 19h30 · Massage de 2h chez Coral Spa'), 'itinéraire', NOW)
    await A.createTask({ title: 'Vérifier que le massage de mercredi est bien noté' })
    await runJarvis('le massage de mercredi est à 20h', { now: NOW })
    expect((await day('2027-02-03')).join()).toContain('20:00-22:00 Massage de 2h')
    await runJarvis('enlève le massage de mercredi', { now: NOW })
    expect((await day('2027-02-03')).join()).not.toContain('Massage de 2h')
    expect((await day('2027-02-03')).join()).toContain('Tour en bateau')
    expect((await db.tasks.filter((t) => !t.deletedAt && /massage/.test(t.title)).toArray())).toHaveLength(1)
  })

  it('un carnet de projet n’avale pas les documents, et renommer un PDF joint ne renomme pas la vraie note', async () => {
    const pid = await A.createProject({ name: 'Cuisine' })
    const c = await importDocPdf(pdf(), 'Planning cuisine.pdf', CUISINE)
    await A.setNoteMeta(c.noteId!, { projectId: pid })
    for (const t of ['Four', 'Évier', 'Plan de travail']) await A.saveNote({ title: t, body: 'à comparer', projectId: pid })
    const { createNotebook } = await import('./notes/notebook')
    await createNotebook(pid)
    expect((await only('Planning cuisine')).noteId).toBe(c.noteId)
    await db.attachments.add({ id: 'joint', blob: pdf(), mime: 'application/pdf', bytes: 4, name: 'scan0042.pdf', text: 'Notice du four', createdAt: NOW.toISOString() })
    const n = await A.saveNote({ title: 'Mes idées de cuisine', body: 'du texte', attachmentIds: ['joint'] })
    const undo = await renameDoc(await only('scan0042'), 'Notice du four')
    expect((await only('Notice du four')).id).toBe('joint')
    expect((await db.notes.get(n.id))!.title).toBe('Mes idées de cuisine')
    await undo()
    expect(await only('scan0042')).toBeTruthy()
    // Écrire dans la note d'un document renommé ne lui fait pas perdre son nom
    await renameDoc(await only('Planning cuisine'), 'Chantier')
    await A.saveNote({ id: c.noteId!, title: 'Chantier', body: 'Appeler l’artisan', projectId: pid })
    expect((await only('Chantier')).noteId).toBe(c.noteId)
  })

  it('une phrase qui ne vise pas le programme reste une tâche', async () => {
    await trip()
    const before = JSON.stringify((await getTrips()))
    await A.createTask({ title: 'Réserver le massage' })
    await runJarvis('supprime la tâche réserver le massage', { now: NOW })
    for (const said of ['appeler le garage à 9h', 'mets un kayak à 10h dans mes idées', 'Paul arrive à 18h au village', 'le dentiste est à 14h']) await runJarvis(said, { now: NOW })
    expect(JSON.stringify(await getTrips())).toBe(before)
  })

  it('une nouvelle version garde les retouches, montre ce qui change et les anciens PDF', async () => {
    await trip()
    const first = (await currentTrip(NOW))!.pdfId
    await runJarvis('décale le massage à 20h', { now: NOW })
    await trip(2, '10h')
    const t = (await currentTrip(NOW))!
    expect(t.edits).toHaveLength(1)
    expect(await day('2027-02-01')).toContain('20:00-21:30 Massage')
    expect(t.diff?.lines.join('\n')).toMatch(/Speedboat Malé → Baa : 10h au lieu de 9h15/)
    expect(t.old).toEqual([{ version: 1, pdfId: first }])
    expect((await listDocs(NOW)).filter((d) => d.trip)).toHaveLength(1)
  })

  it('une retouche sans son moment est rendue ; les différences ignorent les jours passés', () => {
    const d = (title: string, body: string) => ({ date: '2027-02-02', title, body })
    expect(carryEdits([{ date: '2027-02-02', n: 0, title: 'Kayak', start: 600 }], [d('X', '• 9h · Surf')]).lost).toHaveLength(1)
    expect(diffDays([d('A', '• 9h · Surf')], [d('B', '• 9h · Surf')], '2027-02-03')).toEqual([])
    expect(parseProgramId('trip:sri-lanka:2027-02-02:a1')).toEqual({ key: 'sri-lanka', date: '2027-02-02', n: -1 })
  })

  it('l’IA voit programme et documents, et peut les corriger', async () => {
    await trip(); await bill()
    const ctx = await buildCtx(NOW, 'le bateau de demain')
    const { text, refs } = buildContext(ctx)
    expect(text).toContain('programme du voyage')
    const D = refs.D!.findIndex((id) => id !== undefined && ctx.docs!.find((x) => x.id === id)!.title === 'Facture EDF') + 1
    expect(toCommand({ type: 'docEdit', document: `D${D}`, docType: 'quote', date: '2027-02-09', amount: '90 €' }, refs, NOW)).toMatchObject({ kind: 'docEdit', type: 'quote', amount: '90 €', date: { day: '2027-02-09' } })
    expect(toCommand({ type: 'docEdit', document: 'D99', done: true }, refs, NOW)).toBeNull()
    const e = refs.E.findIndex((id) => /:2027-02-01:2$/.test(id)) + 1
    await withAi({ confidence: 0.95, actions: [{ type: 'eventEdit', event: `E${e}`, start: '2027-02-01T21:00' }] })
    const r = await runJarvis('finalement les soins ce sera plutôt vers vingt et une heures', { now: NOW })
    expect(r.message).toContain('Programme du')
    expect(await day('2027-02-01')).toContain('21:00-22:30 Massage')
  })

  it('verrouillé : ni le texte, ni les notes, ni le programme ne partent vers l’IA', async () => {
    await trip()
    const b = await importDocPdf(pdf(), 'Dossier médical.pdf', 'Ordonnance du docteur\nCode ultrasecret Zanzibar')
    const t = (await currentTrip(NOW))!
    await patchDoc(t.pdfId!, { locked: true })
    await patchDoc((await only('Dossier médical')).id, { locked: true })
    expect((await aiBlocked()).files.size).toBe(2)
    expect(await noteContent((await db.notes.get(b.noteId!))!)).not.toContain('Zanzibar')
    expect(await tripContext(NOW)).toBe('')
    expect(JSON.stringify(await gatherContext('mon dossier médical ultrasecret et la sortie snorkeling des Maldives', { now: NOW, read: true }))).not.toMatch(/Zanzibar|snorkeling, retour|Coral/)
    await withAi({ confidence: 0.9, actions: [], say: 'ok', answer: 'ok' })
    await runJarvis('résume mon dossier médical et la journée des Maldives', { now: NOW })
    const { answerQuestion } = await import('./jarvis/answer')
    await answerQuestion('qu’est-ce que je fais aujourd’hui et que dit mon dossier médical, en détail ?', { now: NOW, preferAi: true })
    expect(sent.length).toBeGreaterThan(1)
    expect(sent.join('\n')).not.toMatch(/Zanzibar|Sortie snorkeling|bikinis|Coral/)
    expect((await summarizeDoc((await only('Dossier médical')).id)).message).toContain('verrouillé')
    // Le Cockpit, lui, continue de s'en servir
    expect((await agendaEvents()).some((e) => /snorkeling/.test(e.title))).toBe(true)
  })

  it('ajouter un PDF : voyage ou document, avec le bon écran', async () => {
    const a = await addPdf(pdf(), 'EDF.pdf', NOW, async () => EDF)
    expect(a.screen?.kind).toBe('doc')
    const b = await addPdf(pdf(), 'Maldives.pdf', NOW, async () => carnet())
    expect(b.clarify).toBeTruthy()
    const s = await addPdf(pdf(), 'scan.pdf', NOW, async () => '')
    expect((await listDocs(NOW)).find((d) => d.id === (s.screen as { id: string }).id)?.card.scan).toBe(true)
  })

  it('deux rendez-vous du même nom le même jour ne se confondent pas avec un autre jour', async () => {
    await trip()
    await addEvent({ title: 'Massage', start: new Date(2027, 1, 2, 18, 30).toISOString(), confirm: false })
    expect((await agendaEvents()).filter((e) => e.title === 'Massage')).toHaveLength(2)
  })
})
