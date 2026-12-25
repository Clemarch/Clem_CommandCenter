import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { importDocPdf } from './docPdf'
import { embedDocs, findQuote, getIndex, indexDocs, indexStatus, searchPassages } from './docIndex'
import { patchDoc } from './docs'
import { answerQuestion } from './jarvis/answer'
import { parseArrival } from './jarvis/arrival'
import { runJarvis } from './jarvis/run'
import { importTrip } from './tripImport'
import { parseTrip } from './trip'

const NOW = new Date(2026, 11, 25, 9, 0)
const filler = (what: string) => Array.from({ length: 30 }, (_, i) => `Ligne ${i} : ${what}, une journée calme entre marché et rivière.`).join('\n')
const LAOS = [filler('découverte du Laos'), `${filler('la frontière')}\nLe visa se paie 40 dollars en espèces au poste de Huay Xai.`, `Bateau lent jusqu’à Pakbeng, départ 11h30.\n${filler('le Mékong')}`].join('\n\f')
const THAI = [filler('temples de Thaïlande'), 'Le visa est gratuit pour 60 jours à l’aéroport de Bangkok.'].join('\n\f')
const pdf = (text: string) => new Blob([text], { type: 'application/pdf' })

describe('V0.72 : chercher dans les documents', () => {
  let db: CockpitDB
  let laos = ''
  let thai = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = new CockpitDB(`idx-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    laos = (await importDocPdf(pdf(LAOS), 'Guide Laos.pdf', LAOS)).docId!
    thai = (await importDocPdf(pdf(THAI), 'Guide Thaïlande.pdf', THAI)).docId!
    await indexDocs()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const online = async (fn: (path: string, body: { texts?: string[]; messages?: Array<{ content: string }> }) => unknown) => {
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      const r = fn(new URL(u).pathname, JSON.parse(String(init.body)))
      return r === null ? new Response('non', { status: 503 }) : new Response(JSON.stringify(r), { status: 200 })
    }))
  }
  const vecs = (texts: string[]) => ({ vecs: texts.map((t) => btoa(/argent|dollars/i.test(t) ? '\x7f\x01' : '\x01\x7f')) })

  it('rend le bon document et la bonne page', async () => {
    const [hit] = await searchPassages('combien coûte le visa dans le PDF du Laos ?', { now: NOW })
    expect(hit).toMatchObject({ docId: laos, page: 2 })
    expect(hit.text).toContain('40 dollars')
    expect((await searchPassages('le visa d’après le guide Thailande', { now: NOW })).every((h) => h.docId === thai)).toBe(true)
    expect(await indexStatus(laos)).toMatchObject({ pages: 3 })
  })

  it('ne refait que ce qui a changé, et oublie un document supprimé', async () => {
    expect(await indexDocs()).toBe(0)
    await db.attachments.update(thai, { text: 'Texte relu' })
    expect(await indexDocs()).toBe(1)
    const note = (await db.notes.filter((n) => n.attachmentIds.includes(laos)).first())!
    await A.deleteNote(note.id)
    await indexDocs()
    expect((await getIndex())[laos]).toBeUndefined()
    expect(await db.passages.where('docId').equals(laos).count()).toBe(0)
  })

  it('le sens : « argent liquide » trouve « dollars », et un document verrouillé ne sort jamais', async () => {
    await patchDoc(thai, { locked: true }, NOW)
    const sent: string[] = []
    await online((_p, b) => { sent.push(...b.texts!); return vecs(b.texts!) })
    await embedDocs()
    expect(sent.length).toBeGreaterThan(2)
    expect(sent.join(' ')).not.toContain('Bangkok')
    expect((await searchPassages('il faut combien d’argent liquide', { sense: true, now: NOW }))[0].text).toContain('40 dollars')
    expect((await searchPassages('visa gratuit Bangkok', { forAi: true, now: NOW })).every((h) => h.docId !== thai)).toBe(true)
    expect((await searchPassages('visa gratuit Bangkok', { now: NOW }))[0].docId).toBe(thai)
  })

  it('le Worker ne sait pas encore faire : les mots suffisent, et on n’insiste pas', async () => {
    let n = 0
    await online(() => { n++; return null })
    await embedDocs(); await embedDocs()
    expect(n).toBe(1)
    expect((await searchPassages('visa Laos dollars', { sense: true, now: NOW }))[0].docId).toBe(laos)
  })

  it('une citation vraie donne sa page, une fausse est signalée', async () => {
    expect(await findQuote(laos, 'le visa se paie 40 dollars')).toEqual({ page: 2 })
    expect(await findQuote(laos, 'le visa se paie 90 dollars')).toBeNull()
    let quote = 'Le visa se paie 40 dollars en espèces'
    let seen = ''
    await online((p, b) => { if (p !== '/ai/chat') return null; seen = b.messages!.map((m) => m.content).join('\n'); const d = /(D\d+) « Guide Laos »/.exec(seen)?.[1]; return { content: JSON.stringify({ answer: '40 dollars.', refs: [], sources: [{ doc: d, page: 7, quote }], actions: [] }) } })
    const a = await answerQuestion('le visa du Laos coûte combien selon le guide ?', { now: NOW, preferAi: true })
    expect(seen).toMatch(/Passages des documents[\s\S]*« Guide Laos », page 2/)
    expect(a.items[0]).toMatchObject({ detail: 'page 2', doc: { id: laos, page: 2 } })
    quote = 'Le visa se paie 90 dollars'
    expect((await answerQuestion('le visa du Laos coûte combien selon le guide ?', { now: NOW, preferAi: true })).text).toContain('pas retrouvé')
  })

  it('sans IA : le passage lui-même, avec sa page', async () => {
    const a = await answerQuestion('quel prix en dollars pour le visa de Huay Xai ?', { now: NOW })
    expect(a.text).toContain('page 2')
    expect(a.items[0].doc).toEqual({ id: laos, page: 2 })
  })
})

const TRIP = `Itinéraire Laos, 26 au 29 décembre 2026
du 26 au 29 décembre 2026
Version 2 du 20 décembre 2026

SAMEDI 26 DÉCEMBRE — Vers la frontière
• 14h · Bus Chiang Rai → Chiang Khong, 2h
On dort : Chiang Khong.

DIMANCHE 27 DÉCEMBRE — La frontière, puis le bateau
• 8h · Navette Chiang Khong → Huay Xai, 1h
• 11h · Bateau lent Huay Xai → Pakbeng, 6h
On dort : Pakbeng.

LUNDI 28 DÉCEMBRE — Repos à Luang Prabang
Une journée sans horaire, au bord du fleuve, à marcher dans la vieille ville et ses temples.
On dort : Luang Prabang.
`
describe('V0.72 : rappel à l’arrivée', () => {
  let db: CockpitDB
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = new CockpitDB(`arr-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await importTrip(parseTrip(TRIP)!, NOW)
  })
  afterEach(() => vi.useRealTimers())
  const made = async (said: string) => { const r = await runJarvis(said, { now: NOW }); return { r, t: r.touched ? await db.tasks.get(r.touched.id) : undefined } }

  it('comprend les tournures', () => {
    for (const s of ['rappelle moi de retirer de l’argent quand j’arrive dans la prochaine ville', "Rappelle-moi de retirer de l'argent dès que j'arrive à la prochaine étape", 'quand on arrive dans la prochaine ville, rappelle-moi de retirer de l’argent']) expect(parseArrival(s)).toEqual({ what: expect.stringMatching(/^retirer de l.argent$/) })
    expect(parseArrival('rappelle-moi d’acheter une carte SIM en arrivant à Luang Prabang')).toEqual({ what: 'acheter une carte SIM', place: 'Luang Prabang' })
    expect(parseArrival('rappelle-moi d’appeler maman demain à 9h')).toBeNull()
  })
  it('la prochaine ville : l’heure d’arrivée du bus', async () => {
    const { t } = await made('rappelle moi de retirer de l’argent quand j’arrive dans la prochaine ville')
    expect(t).toMatchObject({ title: expect.stringMatching(/^Retirer de l.argent \(Chiang Khong\)$/), dueAt: new Date(2026, 11, 26, 16, 0).toISOString() })
  })
  it('un billet au Calendrier passe devant le guide', async () => {
    await A.setMeta('calendarEvents', [])
    const { addEvent } = await import('./calendar')
    await addEvent({ title: 'Bus Chiang Rai → Chiang Khong', start: new Date(2026, 11, 26, 13, 0).toISOString(), end: new Date(2026, 11, 26, 15, 30).toISOString() }, NOW)
    const { t } = await made('rappelle-moi de retirer de l’argent quand j’arrive dans la prochaine ville')
    expect(t?.dueAt).toBe(new Date(2026, 11, 26, 15, 30).toISOString())
  })
  it('une ville nommée, avec ou sans heure écrite', async () => {
    expect((await made('rappelle-moi d’acheter de l’eau quand on arrive à Pakbeng')).t?.dueAt).toBe(new Date(2026, 11, 27, 17, 0).toISOString())
    const { t } = await made('rappelle-moi d’acheter une carte SIM en arrivant à Luang Prabang')
    expect(t?.dueAt).toBe(new Date(2026, 11, 28, 12, 0).toISOString())
    expect(t?.details).toContain('midi par défaut')
  })
})
