import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { importDocPdf } from '../docPdf'
import { resetGraphCache } from '../network'
import { OPT_YES, runJarvis } from './run'
import { addJournal, clearJournal, getJournal, type JournalEntry } from './journal'
import { setPdfReader } from './noteText'
import { gatherContext } from './context'
import { buildContext } from './ai'
import { getDrafts } from '../calendar'
import { getArchive, nearest, recallPast, vectorOf, cosine } from './recall'

const NOW = new Date(2026, 11, 12, 10, 0)
const ITI = `Itinéraire Thaïlande 2027
12/01 Arrivée à Bangkok, hôtel Chinatown
14/01 Train de nuit Bangkok → Chiang Mai
15/01 – 18/01 Chiang Mai (temples, cours de cuisine)
19/01 Bus Chiang Mai → Pai`

/** IA simulée : chaque appel reçoit sa réponse ; les corps envoyés sont gardés pour les vérifier. */
function fakeAi(answers: Array<(sent: string) => unknown>, pages: Record<string, unknown> = {}) {
  const sent: Array<{ url: string; body: Record<string, unknown>; all: string }> = []
  let i = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    const all = Array.isArray(body.messages) ? (body.messages as Array<{ content: string }>).map((m) => m.content).join('\n') : ''
    sent.push({ url, body, all })
    if (url.endsWith('/read')) {
      const p = pages[String(body.url)]
      return p ? new Response(JSON.stringify(p), { status: 200 }) : new Response('illisible', { status: 422 })
    }
    const make = answers[Math.min(i++, answers.length - 1)]
    return new Response(JSON.stringify({ content: JSON.stringify(make(all)) }), { status: 200 })
  }))
  return sent
}

describe('V0.26 : longs PDF suivis, Calendrier, mémoire longue et recherche hybride', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v26-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    setPdfReader(async () => ITI)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setPdfReader(null) })

  const allDay = { confidence: 0.85, actions: [
    { type: 'event', title: '📍 Bangkok', start: '2027-01-12T00:00', end: '2027-01-14T00:00', allDay: true },
    { type: 'event', title: 'Train de nuit Bangkok → Chiang Mai', start: '2027-01-14T00:00', allDay: true },
    { type: 'event', title: '📍 Chiang Mai', start: '2027-01-15T00:00', end: '2027-01-19T00:00', allDay: true },
    { type: 'event', title: 'Bus Chiang Mai → Pai', start: '2027-01-19T00:00', allDay: true },
  ] }

  it('commentaire sur une proposition tirée d’un long PDF : le PDF est relu en entier et la proposition précédente est fournie', async () => {
    const note = await importDocPdf(new Blob(['x'], { type: 'application/pdf' }), 'Itinéraire Thaïlande.pdf', ITI)
    const sent = fakeAi([() => allDay, () => ({ ...allDay, actions: allDay.actions.map((a, i) => (i === 1 ? { ...a, start: '2027-01-14T19:30', allDay: undefined } : a)) })])
    const r1 = await runJarvis('ajoute ça au calendrier', { now: NOW, fallback: 'ask', attached: { kind: 'pdf', label: 'PDF « Itinéraire Thaïlande »', text: ITI, noteId: note.noteId } })
    expect(r1.clarify?.review).toHaveLength(4)
    const r2 = await runJarvis('mets plutôt des horaires, pas des journées entières', { now: NOW, fallback: 'ask' })
    // Le second tour voit encore tout le document, et la proposition à corriger
    expect(sent[1].all).toContain('Bus Chiang Mai → Pai')
    expect(sent[1].all).toContain('19/01 Bus Chiang Mai → Pai')
    expect(sent[1].all).toContain('TA DERNIÈRE PROPOSITION, EN ATTENTE')
    expect(sent[1].all).toContain('AFFINER')
    expect(r2.clarify?.review?.[1]).toMatch(/Train de nuit.*19h30/)
    // L'ancienne proposition est close : « ok » ne l'applique plus
    const old = (await getJournal()).find((e) => e.id === r1.journalId)!
    expect(old.clarify?.answered).toBe('Remplacée par la version suivante')
  })

  it('événements validés dans la discussion : envoyés au Calendrier de l’iPhone même si « demander avant » est activé', async () => {
    await A.setMeta('calAsk', true)
    fakeAi([() => allDay])
    const r = await runJarvis('ajoute ça au calendrier', { now: NOW, fallback: 'ask', attached: { kind: 'pdf', label: 'PDF', text: ITI } })
    const ok = await runJarvis(OPT_YES, { now: NOW, answer: r.journalId })
    expect(ok.ok).toBe(true)
    const drafts = await getDrafts()
    expect(drafts.length).toBe(4)
    expect(drafts.every((d) => d.status === 'pending')).toBe(true)
  })

  it('vecteurs locaux : une faute de frappe ou une autre forme du mot retrouve le bon texte', () => {
    expect(cosine(vectorOf('temples de Chang Mai'), vectorOf('Temples de Chiang Mai'))).toBeGreaterThan(0.5)
    expect(cosine(vectorOf('réservation du ferry'), vectorOf('réserver le ferry'))).toBeGreaterThan(0.4)
    expect(cosine(vectorOf('dentiste'), vectorOf('Temples de Chiang Mai'))).toBeLessThan(0.15)
    const items = [{ id: 'a', stamp: '1', text: 'Liste des restos à Chiang Mai' }, { id: 'b', stamp: '1', text: 'Assurance voiture' }]
    expect(nearest('restaurants chang mai', items).map((x) => x.item.id)).toEqual(['a'])
  })

  it('recherche hybride : une note retrouvée malgré la faute de frappe, sans IA', async () => {
    const n = await A.saveNote({ title: 'Massages Chiang Mai', body: 'Let’s Relax Nimman, 400 THB', projectId: undefined })
    resetGraphCache()
    const total = await gatherContext('trouve mes massajes à Chang Mai', { now: NOW })
    expect(total.related.map((o) => o.id)).toContain(n.id)
  })

  it('mémoire longue : les échanges sortis du fil sont gardés, et le plus proche revient dans le contexte', async () => {
    const at = (i: number) => new Date(2026, 10, 1, 9, i).toISOString()
    const e = (i: number, said: string, reply: string): JournalEntry => ({ id: `j${i}`, at: at(i), said, kind: 'command', reply, ok: true })
    await addJournal(e(0, 'le ferry pour Koh Tao on le prend à Chumphon pas à Surat Thani', 'Noté : ferry Lomprayah depuis Chumphon'))
    for (let i = 1; i <= 41; i++) await addJournal(e(i, `ajoute du pain ${i}`, 'Ajouté à Courses'))
    expect((await getJournal()).length).toBe(40)
    expect((await getArchive()).map((p) => p.said)).toContain('le ferry pour Koh Tao on le prend à Chumphon pas à Surat Thani')
    expect(await recallPast('réserve le ferry pour Koh Tao')).toEqual([expect.stringContaining('Chumphon')])
    const total = await gatherContext('réserve le ferry pour Koh Tao', { now: NOW, journal: await getJournal() })
    const ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [], total }
    expect(buildContext(ctx).text).toContain('Échanges passés liés à la demande')
    // « Effacer l’historique » vide la conversation, la mémoire longue garde les échanges
    await clearJournal()
    expect(await getJournal()).toEqual([])
    expect((await getArchive()).some((p) => p.said === 'ajoute du pain 41')).toBe(true)
  })

  it('lien « analyse et range » : contenu lu, projet créé au besoin et la note rangée dedans', async () => {
    const page = { url: 'https://www.instagram.com/reel/ABC/', kind: 'instagram', title: 'Reel de @chef.bkk', text: "D'après le web : @chef.bkk, recette du pad kra pao, street food de Bangkok (Soi 38).", media: 'reel' }
    const sent = fakeAi([() => ({ confidence: 0.9, say: 'C’est une recette de pad kra pao filmée à Bangkok : je la range dans un nouveau projet Cuisine thaïe.', actions: [
      { type: 'project', name: 'Cuisine thaïe' },
      { type: 'note', title: 'Pad kra pao — @chef.bkk', body: 'Quoi : recette\nSource : @chef.bkk', project: 'NEW' },
    ] })], { 'https://www.instagram.com/reel/ABC/': page })
    const r = await runJarvis('analyse et range https://www.instagram.com/reel/ABC/', { now: NOW, fallback: 'ask' })
    expect(sent[1].all).toContain('pad kra pao')
    expect(sent[1].all).toContain('"say" OBLIGATOIRE')
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/^C’est une recette de pad kra pao/)
    const p = (await db.projects.toArray()).find((x) => x.name === 'Cuisine thaïe')!
    const n = (await db.notes.toArray()).find((x) => x.title === 'Pad kra pao — @chef.bkk')!
    expect(n.projectId).toBe(p.id)
  })

  it('lien illisible à analyser : l’IA est prévenue (« contenu non lu ») au lieu de deviner', async () => {
    const sent = fakeAi([() => ({ confidence: 0.3, say: 'Instagram ne m’a pas laissé lire ce Reel. De quoi parle-t-il ?', actions: [] })])
    const r = await runJarvis('analyse et range https://www.instagram.com/reel/XYZ/', { now: NOW, fallback: 'ask' })
    expect(sent[1].all).toContain('contenu non lu')
    expect(r.message).toContain('Instagram ne m’a pas laissé lire')
  })
})
