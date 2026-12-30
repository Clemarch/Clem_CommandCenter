import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { agendaEvents, getDrafts, knownEvents } from './calendar'
import { importDocPdf } from './docPdf'
import { gatherContext } from './jarvis/context'
import { answerLocally } from './jarvis/answer'
import { getJournal, lastProposal, undoJournal } from './jarvis/journal'
import { passages, wantsWhole } from './jarvis/passages'
import { OPT_YES, runJarvis } from './jarvis/run'
import { adoptTripNote, receiveTrip, tripInNote } from './jarvis/tripCalendar'
import { resetGraphCache } from './network'
import { dayProgram, tripOn, withProgram } from './program'
import { agendaOfDay, introLines, type CalEvent } from './rules/dashboard'
import { parseTrip } from './trip'
import { currentTrip, getTrips } from './tripImport'

/** Voyage inventé, dans la mise en page d'un carnet court tiré d'un guide (dates abrégées, pas de sections numérotées). */
const carnet = (v = 12) => `PORTUGAL
Du mardi 6 au vendredi 9 avril 2027
Version ${v} du 5 avril 2027

À RÉSERVER OU VÉRIFIER, ET POUR QUAND
• Aujourd'hui : confirmer la visite des caves (demandée hier) ; réserver le train Lisbonne → Porto du 8.
• Avant le 8 : réserver une table à Porto pour le soir.

NOS ADRESSES, JOUR PAR JOUR
Quelques lignes de tableau sans importance pour le programme de chaque journée du voyage.

MARDI 6 AVRIL — Belém, les azulejos, un déjeuner au marché, puis Graça
et le fado
Une journée à pied et en tram.

TRANSPORT
Sur place : le tram, et le taxi le soir.

• Vers 9h45 · Taxi de l'hôtel à Belém, environ 20 à 25 minutes.
• 1. Tour de Belém (vers 10h15, environ 1h)
Horaires : tous les jours de 9h à 18h.
Ce que c'est : une tour au bord du fleuve.
• 2. Le marché de Campo (vers 12h30, environ 1h)
• 3. La pâtisserie voisine, à pied (juste après)
• Après-midi libre : sieste ou plage.
• 4. Le quartier de Graça (vers 17h, jusqu'à 19h15)
• Dîner chez Zé (20h, 20h30 au plus tard)
On dort : Azul Hotel, Lisbonne (nuit 1 sur 2)

MERCREDI 7 AVRIL — Sintra, puis un massage
Le tour : prise en charge à l'hôtel entre 7h et 7h30, retour vers 17h.
• Le massage (18h30-20h)
On dort : Azul Hotel, Lisbonne (nuit 2 sur 2)

JEUDI 8 AVRIL — Porto
TRANSPORT
Train Lisbonne → Porto, compagnie CP, environ 3h, départs fréquents : prendre celui de 8h
environ. Arrivée vers 11h à la gare de Campanhã.
• 11h30 · Dépôt des sacs, déjeuner rapide.
• 1. La librairie (14h-14h45)
On dort : Porto (1 nuit)

VENDREDI 9 AVRIL — Le Douro en bateau
TRANSPORT
Le bateau part de Ribeira vers 10h30 tous les jours.
• 10h30 · Départ, arrivée à Pinhão vers 17h (estimation).
On dort : Pinhão, chambre d'hôtes

LE BILLET RETOUR, POUR MÉMOIRE
Vol déjà pris.
SOURCES
• Divers sites consultés le 5 avril.
`
const NOW = new Date(2027, 3, 6, 9, 0)
const h = (m: number) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
const show = (date: string) => dayProgram(parseTrip(carnet())!.days.find((d) => d.date === date)!).map((p) => `${h(p.start)}-${h(p.end)} ${p.kind} ${p.title}`)
const pdf = () => new Blob(['%PDF'], { type: 'application/pdf' })

describe('V0.51 : un carnet court est reconnu', () => {
  it('lit « du mardi 6 au vendredi 9 avril 2027 », les titres sur deux lignes et la ville où on dort', () => {
    const t = parseTrip(carnet())!
    expect([t.start, t.end, t.version, t.days.length]).toEqual(['2027-04-06', '2027-04-09', 12, 4])
    expect(t.days[0].title).toBe('Belém, les azulejos, un déjeuner au marché, puis Graça et le fado')
    expect(t.days[0].place).toBe('Lisbonne')
  })
  it('à cheval sur deux années, le début prend l’année d’avant', () => {
    const t = parseTrip(carnet().replace('Du mardi 6 au vendredi 9 avril 2027', 'Du 28 décembre au 3 janvier 2028'))!
    expect([t.start, t.end]).toEqual(['2027-12-28', '2028-01-03'])
  })
  it('le dernier jour s’arrête avant « SOURCES »', () => {
    const last = parseTrip(carnet())!.days.at(-1)!
    expect(last.body).not.toMatch(/SOURCES|BILLET RETOUR|Divers/)
  })
  it('« À réserver » devient des tâches datées', () => {
    expect(parseTrip(carnet())!.todos.map((x) => [x.title, x.deadline && new Date(x.deadline).getDate()])).toEqual([
      ['Confirmer la visite des caves', 5], ['Réserver le train Lisbonne → Porto du 8', 5], ['Réserver une table à Porto pour le soir', 8],
    ])
  })
})

describe('V0.51 : programme d’une journée', () => {
  it('heures, durées, étapes enchaînées et temps libre', () => {
    expect(show('2027-04-06')).toEqual([
      '9h45-10h10 soft Taxi de l\'hôtel à Belém',
      '10h15-11h15 soft Tour de Belém',
      '12h30-14h00 soft Le marché de Campo, puis La pâtisserie voisine, à pied',
      '14h00-17h00 free Après-midi libre',
      '17h00-19h15 soft Le quartier de Graça',
      '20h00-21h30 soft Dîner chez Zé',
    ])
  })
  it('excursion écrite en phrase', () => {
    expect(show('2027-04-07')).toEqual(['7h00-17h00 soft Sintra, puis un massage', '18h30-20h00 soft Le massage'])
  })
  it('un trajet écrit en phrase est un moment fixe, même répété en puce', () => {
    expect(show('2027-04-08')[0]).toBe('8h00-11h00 fixed Train Lisbonne → Porto')
    expect(show('2027-04-09')).toEqual(['10h30-17h00 fixed Bateau depuis Ribeira'])
  })
  it('« à réserver » ou « rien de réservé » ne fait pas une réservation', () => {
    const day = (line: string) => dayProgram({ date: '2027-04-06', title: 'x', body: `• 12h · ${line}` })[0].kind
    expect([day('Déjeuner, rien de réservé'), day('Dîner à réserver'), day('Dîner, table réservée')]).toEqual(['soft', 'soft', 'fixed'])
  })
})

describe('V0.51 : le programme dans l’agenda', () => {
  const trip = () => { const t = parseTrip(carnet())!; return { key: t.key, start: t.start, end: t.end, importedAt: '2027-04-05', days: t.days } }
  it('les créneaux libres tiennent compte du programme, pas du temps libre écrit', () => {
    const a = agendaOfDay([], NOW, { events: withProgram([], [trip()]) })
    expect(a.items).toHaveLength(5)
    expect(a.free.map((f) => [f.start.getHours(), f.end.getHours()])).toEqual([[11, 12], [14, 17]])
  })
  it('un trajet déjà dans le Calendrier n’est pas compté deux fois', () => {
    const cal: CalEvent = { id: 'c1', title: 'Train pour Porto', start: new Date(2027, 3, 8, 8, 10).toISOString(), end: new Date(2027, 3, 8, 11).toISOString() }
    const all = withProgram([cal], [trip()])
    expect(all.filter((e) => /train/i.test(e.title))).toEqual([cal])
  })
  it('entre deux carnets qui couvrent la date, celui qui la détaille, puis le dernier rangé', () => {
    const big = { ...trip(), key: 'europe', start: '2027-03-01', end: '2027-05-30', importedAt: '2027-04-06' }
    expect(tripOn([{ ...big, days: [] }, trip()], '2027-04-06')?.key).toBe('portugal')
    expect(tripOn([trip(), big], '2027-04-06')?.key).toBe('europe')
  })
  it('le résumé du matin dit où tu en es', () => {
    const now = new Date(2027, 3, 6, 10, 30)
    const agenda = agendaOfDay([], now, { events: withProgram([], [trip()]) })
    const lines = introLines({ part: 'morning', focus: [], agenda, review: { done: [], progressed: [], leftToday: [], snoozed: 0 } as never, now })
    expect(lines[0]).toMatchObject({ when: 'Jusqu’à 11h15', text: 'Tour de Belém' })
    expect(lines[1]).toMatchObject({ when: 'À 12h30', text: expect.stringMatching(/^Le marché de Campo/) })
  })
})

describe('V0.51 : passages utiles d’un long document', () => {
  const filler = Array.from({ length: 200 }, (_, i) => `Article ${i} : disposition générale numéro ${i}, sans rapport avec la demande.`).join('\n')
  const contract = `BAIL D'HABITATION\n${filler}\nLe dépôt de garantie est de 850 euros, rendu sous un mois.\n${filler}\nMARDI 24 AOÛT — état des lieux\nRendez-vous avec le gardien à 9h.\n${filler}`
  it('retrouve une phrase au milieu, quel que soit le sujet', () => {
    const p = passages(contract, 'combien pour le dépôt de garantie ?', 4000, NOW)
    expect(p.length).toBeLessThanOrEqual(4100)
    expect(p).toContain('850 euros')
    expect(p).toContain('BAIL')
  })
  it('retrouve une date, même sans le mois', () => {
    expect(passages(contract, 'il se passe quoi le 24 ?', 4000, NOW)).toContain('gardien à 9h')
  })
  it('sans rien à chercher, garde le début ; court, garde tout', () => {
    expect(passages(contract, 'xylophone', 1000, NOW)).toMatch(/^BAIL[\s\S]*coupé\]$/)
    expect(passages('court', 'x', 100)).toBe('court')
  })
  it('reconnaît une demande sur tout le document', () => {
    expect(['résume ce contrat', 'crée les événements du PDF', 'liste toutes les échéances'].map(wantsWhole)).toEqual([true, true, true])
    expect(['combien pour le dépôt ?', 'à quelle heure demain ?'].map(wantsWhole)).toEqual([false, false])
  })
})

describe('V0.51 : Jarvis et l’itinéraire', () => {
  let db: CockpitDB
  let sent: string[]
  const ai = (reply: unknown) => {
    sent = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(JSON.stringify({ content: JSON.stringify(reply) }), { status: 200 }) }))
  }
  beforeEach(async () => {
    db = new CockpitDB(`prog-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const withAi = async () => { await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k') }

  it('un PDF joint dans la conversation devient un voyage et propose les seuls moments fixes', async () => {
    const r = await receiveTrip(pdf(), 'portugal', carnet(), 'voici mon itinéraire', NOW)
    expect(r.ok).toBe(true)
    expect(r.clarify?.review?.map((l) => l.split(' : ')[1].split(',')[0])).toEqual(['Train Lisbonne → Porto', 'Bateau depuis Ribeira'])
    expect((await currentTrip(NOW))?.pdfId).toBeTruthy()
    // Rien dans le Calendrier avant le « ok » ; le programme est déjà dans l'agenda du Cockpit
    expect(await knownEvents()).toHaveLength(0)
    expect((await agendaEvents()).length).toBeGreaterThan(5)
    const ok = await runJarvis('ok', { now: NOW })
    expect(ok.ok).toBe(true)
    expect((await getDrafts()).map((d) => d.title)).toEqual(['Train Lisbonne → Porto', 'Bateau depuis Ribeira'])
    // Pas de doublon ensuite, et rien à reproposer
    expect((await agendaEvents()).filter((e) => /Train/.test(e.title))).toHaveLength(1)
    expect((await runJarvis('ajoute les événements de mon itinéraire au calendrier', { now: NOW })).message).toContain('Pas de nouveau trajet')
  })

  it('l’import s’annule depuis la conversation', async () => {
    await receiveTrip(pdf(), 'portugal', carnet(), 'voici mon itinéraire', NOW)
    const e = (await getJournal()).at(-1)!
    expect((await undoJournal(e.id)).ok).toBe(true)
    expect(Object.keys(await getTrips())).toHaveLength(0)
  })

  it('« génère les événements de la v12 » retrouve le PDF déjà dans une note', async () => {
    const n = await importDocPdf(pdf(), 'PORTUGAL-v12.pdf', carnet())
    expect((await tripInNote(n.noteId!))?.trip.version).toBe(12)
    const r = await runJarvis('Génère les événements de la v12', { now: NOW, fallback: 'ask' })
    expect(r.clarify?.options[0]).toBe(OPT_YES)
    expect(r.pending?.[0].commands).toHaveLength(2)
    expect(await tripInNote(n.noteId!)).toBeNull()
  })

  it('une version inconnue est dite, et la dernière est proposée', async () => {
    await receiveTrip(pdf(), 'portugal', carnet(), 'itinéraire', NOW)
    const r = await runJarvis('génère les événements de la v11', { now: NOW, fallback: 'ask' })
    expect(r.message).toMatch(/^Je n’ai pas de v11\. Je pars de « Portugal » v12/)
    const r2 = await runJarvis('génère les événements de la v11, v12 je voulais dire', { now: NOW, fallback: 'ask' })
    expect(r2.message).toMatch(/^Je pars de « Portugal » v12/)
  })

  it('le bouton d’une note range l’itinéraire', async () => {
    const n = await importDocPdf(pdf(), 'x.pdf', carnet())
    const r = await adoptTripNote(n.noteId!, NOW)
    expect(r.ok).toBe(true)
    expect((await currentTrip(NOW))?.version).toBe(12)
  })

  it('la journée proposée évite le programme', async () => {
    await receiveTrip(pdf(), 'portugal', carnet(), 'itinéraire', NOW)
    await A.createTask({ title: 'Payer la facture', dueAt: new Date(2027, 3, 6, 9).toISOString(), importance: 3, urgency: 3, tags: [] })
    const a = await answerLocally('organise ma journée', NOW) ?? await answerLocally('planifie ma journée', NOW)
    for (const m of (a?.text ?? '').matchAll(/• (\d+)h(\d*)–/g)) {
      const at = +m[1] * 60 + +(m[2] || 0)
      const busy = dayProgram((await currentTrip(NOW))!.days![0] as never).filter((p) => p.kind !== 'free')
      expect(busy.some((p) => at >= p.start && at < p.end)).toBe(false)
    }
    expect(a?.text).toContain('Payer la facture')
  })

  it('l’IA reçoit le programme du jour, et le bon passage d’un long PDF', async () => {
    await receiveTrip(pdf(), 'portugal', carnet(), 'itinéraire', NOW)
    const ctx = await gatherContext('on fait quoi jeudi ?', { now: NOW })
    expect(ctx.trip).toContain('Programme du 2027-04-06 : 9h45-10h10 Taxi')
    expect(ctx.trip).toContain('Programme du 2027-04-08 : 8h-11h Train Lisbonne → Porto (fixe)')
    const long = `Notice du chauffe-eau\n${'Ligne sans intérêt pour la question.\n'.repeat(2000)}Le code erreur E47 signale un manque de pression.\n${'Fin de notice.\n'.repeat(300)}`
    await importDocPdf(pdf(), 'Notice chauffe-eau.pdf', long)
    const c2 = await gatherContext('que dit la notice du chauffe-eau sur l’erreur E47 pression ?', { now: NOW })
    expect(c2.related.find((x) => x.label === 'Notice chauffe-eau')?.content).toContain('manque de pression')
  })

  it('une question de l’IA montre ses vraies réponses, entière, avec son alerte', async () => {
    await withAi()
    const question = `Quelle version veux-tu ? ${'Détail utile. '.repeat(20)}Fin.`
    ai({ confidence: 0.6, warning: 'Deux versions existent', actions: [{ type: 'ask', question, options: ['La 11', 'La 12'] }] })
    const r = await runJarvis('range mes documents de voiture', { now: NOW, fallback: 'ask' })
    expect(r.message).toContain('Fin.')
    expect(r.message).toContain('⚠️ Deux versions existent')
    expect(r.clarify).toMatchObject({ options: ['La 11', 'La 12'] })
    expect(r.pending).toBeUndefined()
  })

  it('une réponse écrite repart avec la demande d’origine ; une nouvelle demande, non', async () => {
    await withAi()
    ai({ confidence: 0.6, actions: [{ type: 'ask', question: 'Quelle voiture ?', options: [] }] })
    await runJarvis('range mes documents de voiture', { now: NOW, fallback: 'ask' })
    await runJarvis('la bleue je voulais dire', { now: NOW, fallback: 'ask' })
    expect(sent.at(-1)).toContain('range mes documents de voiture (précision : la bleue je voulais dire)')
    await runJarvis('ajoute une tâche laver le vélo', { now: NOW, fallback: 'ask' })
    expect(sent.at(-1)).not.toContain('(précision : ajoute')
  })

  it('une question mêlée à des actions devient un point à vérifier', async () => {
    await withAi()
    ai({ confidence: 0.9, actions: [{ type: 'task', title: 'Laver la voiture' }, { type: 'ask', question: 'Avant quand ?', options: [] }] })
    const r = await runJarvis('occupe-toi de la voiture sale', { now: NOW, fallback: 'ask' })
    expect(r.message).toContain('À vérifier :\n– Avant quand ?')
    expect(r.message).not.toContain('Question :')
  })

  it('une seule action proposée reste reprise au tour suivant', () => {
    expect(lastProposal([{ id: 'a', at: NOW.toISOString(), said: 'x', kind: 'command', reply: 'Je propose : Créer « A ».', ok: false, clarify: { question: '?', options: ['Oui'] }, pending: [{ summary: 'Créer « A »', commands: [] }] }], NOW))
      .toEqual({ id: 'a', open: true, lines: ['Créer « A »'] })
  })
})
