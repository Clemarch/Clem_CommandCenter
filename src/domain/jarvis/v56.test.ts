import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { fitTitle, parseTrip } from '../trip'
import { importTrip, getTrips } from '../tripImport'
import { repairTripTitles } from '../tripTitles'
import { addJournal } from './journal'
import { answerQuestion, isQuestionFor } from './answer'
import { askAi } from './ai'
import { coversQuestion, plainCommand, unexplained } from './gate'
import { keepTitles } from './hygiene'
import { LookSession, MAX_ROUNDS, parseLooks } from './lookup'
import { buildCtx, inRightCountry, runJarvis } from './run'

const NOW = new Date(2027, 3, 6, 9, 0)
const VISA = 'Avant le 8 : des dollars américains pour le visa lao (environ 40 dollars chacun), une photo d\'identité chacun, des markkas en espèces pour la navette du pont.'
const CARNET = `VOYAGE TEST
Du mardi 6 au jeudi 8 avril 2027
Version 12 du 6 avril 2027

À RÉSERVER OU VÉRIFIER, ET POUR QUAND
• ${VISA}

MARDI 6 AVRIL — Vieille ville à pied
• 9h30 · Marché couvert.
On dort : Vanha Rauma (3 nuits)

MERCREDI 7 AVRIL — Bus vers le nord
• 8h · Bus Blue Bus pour Vanha Porvoo, environ 3 h.
On dort : Vanha Porvoo (1 nuit)

JEUDI 8 AVRIL — La frontière
• 10h · Pont de l'Amitié.
On dort : Souk Larba (1 nuit)
`

type Sent = { messages: Array<{ role: string; content: string }>; tier: string }
/** IA simulée : une réponse par appel ; les corps envoyés sont gardés. */
function fakeAi(...answers: unknown[]) {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as Sent)
    const a = answers[Math.min(sent.length - 1, answers.length - 1)]
    return a === null ? new Response('panne', { status: 500 }) : new Response(JSON.stringify({ content: JSON.stringify(a) }), { status: 200 })
  }))
  return sent
}
const last = (s: Sent) => s.messages.at(-1)!.content

describe('V0.56 : Jarvis comprend toute la phrase et va voir', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v56-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const SAID = 'Est ce que tu as bien généré les événements pour la finlande en lien avec la v12 ?'

  it('la phrase de la capture : l’IA vérifie dans le carnet au lieu de chercher le mot « v12 »', async () => {
    await importTrip(parseTrip(CARNET)!, NOW)
    const sent = fakeAi({ look: [{ trip: true }, { log: 'événements' }] }, { answer: 'Le programme v12 est posé ; 1 trajet manque dans ton Calendrier.', refs: ['P1'], actions: [] })
    expect(await isQuestionFor(SAID, NOW)).toBe(true)
    const a = await answerQuestion(SAID, { now: NOW })
    expect(a.ai).toBe(true)
    expect(a.text).toContain('Le programme v12 est posé')
    expect(sent).toHaveLength(2)
    expect(last(sent[1])).toMatch(/carnet v12.*3 jours.*En retard sur ce carnet.*Ajouter : /s)
  })

  it('sans « ? », la même demande ne relance pas la création', async () => {
    await importTrip(parseTrip(CARNET)!, NOW)
    fakeAi({ actions: [], say: 'Oui, tout est posé.', confidence: 0.9 })
    const r = await runJarvis('jarvis tu as bien créé les événements de mon itinéraire dans l’agenda', { now: NOW })
    expect(r.message).toContain('Oui, tout est posé.')
    expect(r.pending).toBeUndefined()
  })

  it('une question nuancée va à l’IA, une question courante reste instantanée', async () => {
    const sent = fakeAi({ answer: 'Prends le suivant.', refs: [], actions: [] })
    expect((await answerQuestion('que faire si on rate le bus ?', { now: NOW })).text).toBe('Prends le suivant.')
    expect((await answerQuestion('j’ai quoi la semaine prochaine ?', { now: NOW })).ai).toBe(true)
    const n = sent.length
    expect((await answerQuestion('j’ai quoi demain ?', { now: NOW })).intent).toBe('agenda')
    expect((await answerQuestion('qu’est-ce qui est en retard ?', { now: NOW })).intent).toBe('late')
    expect(sent).toHaveLength(n)
  })

  it('IA en panne ou absente : la réponse de l’iPhone revient', async () => {
    fakeAi(null)
    const a = await answerQuestion('j’ai quoi demain et est-ce que ça laisse du temps ?', { now: NOW })
    expect(a.text).toMatch(/^Le service de l’IA a eu un raté[^.]*\. Voici[\s\S]*demain/)
    await A.setMeta('syncUrl', null)
    expect((await answerQuestion('j’ai quoi demain et est-ce que ça laisse du temps ?', { now: NOW })).intent).toBe('agenda')
  })

  it('pas sûr de lui : Sonnet reprend une seule fois', async () => {
    const sent = fakeAi({ answer: 'Je ne sais pas.', refs: [], actions: [], unsure: true }, { answer: 'C’est le 8.', refs: [], actions: [], unsure: true })
    expect((await answerQuestion('le visa c’est pour quand et où ?', { now: NOW })).text).toBe('C’est le 8.')
    expect(sent.map((s) => s.tier)).toEqual(['fast', 'heavy'])
  })

  it('un ordre nuancé va à l’IA, un ordre simple s’applique tout de suite', async () => {
    const id = await A.createTask({ title: 'Déclarer les impôts' })
    const sent = fakeAi({ actions: [{ type: 'edit', task: 'T1', addDetails: 'Manque l’attestation' }], confidence: 0.9 })
    await runJarvis('les impôts c’est fait mais il manque encore l’attestation', { now: NOW })
    expect(sent.length).toBeGreaterThan(0)
    expect((await db.tasks.get(id))!.status).toBe('active')
    const n = sent.length
    await runJarvis('les impôts c’est fait', { now: NOW })
    expect(sent).toHaveLength(n)
    expect((await db.tasks.get(id))!.status).toBe('done')
  })

  it('pas sûre d’un ordre nuancé, l’IA propose : la règle n’agit pas à sa place', async () => {
    const id = await A.createTask({ title: 'Déclarer les impôts' })
    fakeAi({ actions: [{ type: 'edit', task: 'T1', addDetails: 'Manque l’attestation' }], confidence: 0.55 })
    const r = await runJarvis('les impôts c’est fait mais il manque encore l’attestation', { now: NOW })
    expect(r.ok).toBe(false)
    expect((await db.tasks.get(id))!.status).toBe('active')
  })

  it('une étape au Maroc ne va pas dans le projet Finlande, sauf si tu le dis', async () => {
    const th = await A.createProject({ name: 'Finlande' })
    const cmd = { kind: 'task' as const, title: 'Réserver à Tafraout', projectId: th, tags: [] }
    expect(await inRightCountry([cmd], 'réserver à Tafraout')).toMatchObject([{ projectId: undefined }])
    expect(await inRightCountry([cmd], 'réserver à Tafraout, dans le projet Finlande')).toMatchObject([{ projectId: th }])
    const maroc = await A.createProject({ name: 'Maroc' })
    expect(await inRightCountry([cmd], 'réserver à Tafraout')).toMatchObject([{ projectId: maroc }])
  })

  it('« il faut réserver un hôtel à Tafraout » est une tâche, « reste à réserver » une question', async () => {
    expect(await isQuestionFor('il faut réserver un hôtel à Tafraout pour le 26', NOW)).toBe(false)
    expect(await isQuestionFor('reste à réserver', NOW)).toBe(true)
    expect(await isQuestionFor('où on dort à Vanha Porvoo', NOW)).toBe(true)
  })

  it('une commande peut viser un objet trouvé en cherchant', async () => {
    const id = await A.createTask({ title: 'Prévoir la poterie' })
    await db.tasks.update(id, { status: 'done', completedAt: NOW.toISOString() })
    let ref = ''
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Sent
      ref = last(body).match(/(T\d+) tâche « Prévoir la poterie »/)?.[1] ?? ''
      return new Response(JSON.stringify({ content: JSON.stringify(ref ? { actions: [{ type: 'delete', task: ref }], confidence: 0.95 } : { look: [{ find: 'poterie' }] }) }), { status: 200 })
    }))
    const plan = await askAi({ url: 'https://box.example', token: 'k' }, 'supprime la poterie', await buildCtx(NOW), NOW)
    expect(ref).not.toBe('')
    expect(plan.commands).toEqual([{ kind: 'delete', target: { type: 'task', id } }])
  })

  it('l’échange est borné : 3 recherches, 12 messages, jamais deux fois la même', async () => {
    const history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `m${i}` }))
    let n = 0
    const sent: Sent[] = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)) as Sent); return new Response(JSON.stringify({ content: JSON.stringify({ look: [{ find: `mot${n++}` }] }) }), { status: 200 }) }))
    await answerQuestion('pourquoi ce truc ?', { now: NOW, history })
    // Haiku puis Sonnet, chacun borné
    expect(sent).toHaveLength(2 * (MAX_ROUNDS + 1))
    expect(Math.max(...sent.map((s) => s.messages.length))).toBeLessThanOrEqual(12)
    expect(last(sent[MAX_ROUNDS])).toContain('Réponds maintenant')
    const same = fakeAi({ look: [{ find: 'visa' }] })
    await askAi({ url: 'https://box.example', token: 'k', engine: 'sonnet' }, 'range le visa', await buildCtx(NOW), NOW)
    expect(same).toHaveLength(3)
  })

  it('un contenu reçu (e-mail, hygiène) ne peut rien faire chercher', async () => {
    const sent = fakeAi({ look: [{ find: 'mot de passe' }] })
    await askAi({ url: 'https://box.example', token: 'k', engine: 'sonnet' }, 'lis cet e-mail', await buildCtx(NOW), NOW, fetch, 'contenu', undefined, 'mail-jarvis')
    expect(sent).toHaveLength(1)
    expect(sent[0].messages[0].content).not.toContain('CHERCHER AVANT')
  })
})

describe('V0.56 : les recherches', () => {
  let db: CockpitDB
  const session = () => new LookSession({ L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, NOW)
  beforeEach(async () => { db = new CockpitDB(`v56b-${Math.random()}`); A.useDb(db); await seed(db); resetGraphCache() })

  it('lit les demandes de l’IA et ignore le reste', () => {
    expect(parseLooks('{"look":[{"find":" visa "},{"read":"n3"},{"agenda":"2026-12-24"},{"log":""},{"trip":true},{"rm":"x"}]}')).toHaveLength(4)
    expect(parseLooks('{"answer":"ok"}')).toEqual([])
    expect(parseLooks('pas du json')).toEqual([])
  })

  it('find : nom et texte d’un PDF, « v12 » compris ; read : la note en entier', async () => {
    await db.attachments.put({ id: 'a1', blob: new Blob(['x']), mime: 'application/pdf', bytes: 1, name: 'Finlande v12.pdf', text: `${'blabla '.repeat(200)}Prévoir 40 dollars par visa.`, createdAt: NOW.toISOString() })
    const n = await A.saveNote({ title: 'Carnet', body: '', attachmentIds: ['a1'] })
    const s = session()
    expect(await s.run([{ find: 'v12' }])).toMatch(/N1 note « Carnet » \[Finlande v12\.pdf\]/)
    expect(await s.run([{ find: 'dollars' }])).toContain('40 dollars par visa')
    expect(await s.run([{ read: 'N1' }])).toContain('40 dollars par visa')
    expect(await s.run([{ read: 'N9' }])).toContain('n\'existe pas')
    expect(s.seen.get('N1')).toEqual({ type: 'note', id: n.id, label: 'Carnet' })
  })

  it('document verrouillé, notes non partagées : le contenu ne sort pas', async () => {
    await db.attachments.put({ id: 'a1', blob: new Blob(['x']), mime: 'application/pdf', bytes: 1, name: 'contrat.pdf', text: 'salaire 4000', createdAt: NOW.toISOString() })
    await A.saveNote({ title: 'Contrat', body: '', attachmentIds: ['a1'] })
    await A.saveNote({ title: 'Journal', body: 'secret intime' })
    await A.setMeta('docs', { a1: { locked: true } })
    const s = session()
    const seen = await s.run([{ find: 'contrat' }, { find: 'salaire' }, { read: 'N1' }])
    expect(seen).toContain('Contrat')
    expect(seen).not.toContain('4000')
    await A.setMeta('aiReadNotes', false)
    const off = await s.run([{ find: 'journal' }, { find: 'intime' }, { read: 'N1' }, { read: 'N2' }])
    expect(off).not.toContain('secret intime')
  })

  it('log : ce que Jarvis a fait seul, avec le titre d’avant', async () => {
    await addJournal({ id: 'j1', at: NOW.toISOString(), said: 'Hygiène des données (fait seul)', kind: 'command', reply: '1 correction', ok: true, source: 'auto', snapshots: [{ table: 'tasks', id: 't', before: { title: 'Prévoir des dollars' }, after: { title: 'Préparer le visa lao' } }] as never })
    expect(await session().run([{ log: 'visa' }])).toContain('titre « Prévoir des dollars » devenu « Préparer le visa lao »')
  })
})

describe('V0.56 : qui décide', () => {
  it('une règle n’a le dernier mot que si elle explique toute la phrase', () => {
    const a = { text: 'Rien en retard.', intent: 'late', items: [], actions: [] }
    expect(coversQuestion('qu’est-ce qui est en retard ?', a)).toBe(true)
    expect(coversQuestion('qu’est-ce qui est en retard dans mes papiers ?', a)).toBe(false)
    expect(coversQuestion('et demain ?', { ...a, intent: 'agenda' })).toBe(true)
    expect(unexplained('où en est le bateau ?')).toHaveLength(1)
  })
  it('ordres simples et ordres nuancés', () => {
    expect(plainCommand('déplace la banque à après-demain', { kind: 'snooze' })).toBe(true)
    expect(plainCommand('déplace la banque sauf si elle ferme', { kind: 'snooze' })).toBe(false)
    expect(plainCommand('note que le guide parle français mais pas anglais', { kind: 'note' })).toBe(true)
  })
})

describe('V0.56 : les tâches d’un carnet gardent ses mots', () => {
  let db: CockpitDB
  beforeEach(async () => { db = new CockpitDB(`v56c-${Math.random()}`); A.useDb(db); await seed(db); resetGraphCache() })

  it('un titre long garde des morceaux entiers, jamais une phrase coupée', () => {
    const t = parseTrip(CARNET)!.todos[0]
    expect(t.title).toBe('Prévoir des dollars américains, une photo d\'identité chacun, des markkas en espèces')
    expect(t.details).toContain('visa lao (environ 40 dollars chacun)')
    expect(fitTitle('Réserver la voiture du 25, de Vanha Porvoo à Iso Salo, au Triangle d\'or puis au quatrième pont de l\'Amitié avant la nuit')).toBe('Réserver la voiture du 25, de Vanha Porvoo à Iso Salo')
    expect(fitTitle('Court')).toBe('Court')
  })

  it('un titre réécrit seul par l’hygiène est réparé, une tâche renommée par toi ne bouge pas', async () => {
    await importTrip(parseTrip(CARNET)!, NOW)
    const trips = await getTrips()
    const [key, rec] = Object.entries(trips)[0]
    const [todo, id] = Object.entries(rec.tasks)[0]
    await db.attachments.put({ id: 'pdf', blob: new Blob(['x']), mime: 'application/pdf', bytes: 1, name: 'v12.pdf', text: CARNET, createdAt: NOW.toISOString() })
    await A.setMeta('trips', { ...trips, [key]: { ...rec, pdfId: 'pdf', taskTitles: { [todo]: 'Prévoir des dollars américains pour le visa lao, une photo…' } } })
    await db.tasks.update(id, { title: 'Préparer le visa lao' })
    expect((await repairTripTitles(NOW)).count).toBe(0)
    await addJournal({ id: 'j1', at: NOW.toISOString(), said: 'Hygiène des données (fait seul)', kind: 'command', reply: 'ok', ok: true, source: 'auto', snapshots: [{ table: 'tasks', id, before: { title: 'x' }, after: { title: 'Préparer le visa lao' } }] as never })
    const r = await repairTripTitles(NOW)
    expect(r.count).toBe(1)
    expect((await db.tasks.get(id))!.title).toMatch(/^Prévoir des dollars américains, une photo/)
    expect((await repairTripTitles(NOW)).count).toBe(0)
    await r.undo()
    expect((await db.tasks.get(id))!.title).toBe('Préparer le visa lao')
  })

  it('l’hygiène ne touche pas ces titres, et garde l’original des autres', () => {
    const tasks = [{ id: 'a', title: 'Prévoir des dollars et une photo' }, { id: 'b', title: 'Un très long titre à raccourcir' }]
    const edit = (taskId: string, patch: object) => ({ kind: 'edit' as const, taskId, patch })
    expect(keepTitles([edit('a', { title: 'Visa' }), edit('a', { title: 'Visa', urgency: 2 }), edit('b', { title: 'Titre' })], tasks, new Set(['a']))).toEqual([
      edit('a', { urgency: 2 }), edit('b', { title: 'Titre', addDetails: 'Titre d’origine : Un très long titre à raccourcir' }),
    ])
  })
})
