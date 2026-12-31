import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import type { ListItem } from '../../db/types'
import { airList } from '../../lib/text'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { compareTasks } from '../rules/matrix'
import { alsoActs, planFromAdvice } from './advice'
import { asksAdvice, refinesAdvice } from './adviceAsk'
import { answerQuestion, isQuestion, isQuestionFor } from './answer'
import { getJournal, undoJournal, addJournal } from './journal'
import { runJarvis } from './run'

describe('V1.02 : reconnaître une demande de conseil', () => {
  it.each([
    'Je veux me mettre à la guitare. Par quoi tu me conseilles de commencer ? Tu as des recos de morceaux, et dans quel ordre ?',
    'Je veux me mettre à la guitare. Par quoi je commence ?',
    'comment débuter la poterie avec mes réels',
    'J’aimerais cuisiner plus, tu me conseilles quoi dans mes recettes',
    'quel film regarder ce soir ?',
    'je sais pas quoi regarder',
    'qu’est-ce que je peux cuisiner ce soir avec mes recettes ?',
    'on mange quoi demain soir ?',
    'propose-moi un programme pour apprendre la photo',
    'crée-moi un programme de sport pour la semaine',
    'aide-moi à choisir un cadeau pour Camille',
    'je veux lire plus, tu commencerais par quel livre',
    'conseille-moi un resto pour samedi',
    'Dans quel ordre visiter les lieux de ma liste Finlande ?',
    'peux-tu me conseiller un podcast ?',
    'tu me recommandes quoi comme livre',
    'j’ai envie de me mettre au yoga, une idée de par où commencer',
    'des idées de sorties pour ce week-end',
    'donne-moi des idées cadeaux pour Paul',
    'il me faut un conseil pour le potager',
    'que faire à Lyon ?',
    'que visiter au Maroc',
    'Jarvis, quel livre lire en vacances',
    'fais-moi un menu pour la semaine avec mes recettes',
    'je voudrais apprendre le finnois, comment m’y prendre ?',
    'range mes réels de poterie du plus facile au plus difficile',
    't’aurais pas une recette rapide ?',
    'quelle est la meilleure façon d’apprendre le piano ?',
  ])('conseil : %s', (t) => { expect(asksAdvice(t)).toBe(true) })

  it.each([
    'ajoute Past Lives à mes recos de films',
    'Paul me conseille de lire Les Années',
    'Karim m’a donné des conseils pour la guitare',
    'idée cadeau pour Paul : un tablier de cuisine',
    'j’ai une idée de cadeau pour Camille : une lampe',
    'note : conseils de Karim pour le potager',
    'crée une liste Recommandations poterie',
    'par quoi je commence ?',
    'dans quel ordre je fais mes tâches ?',
    'tu me conseilles quoi aujourd’hui ?',
    'organise ma journée',
    'fais-moi un plan pour demain',
    'que faire si on rate le bus ?',
    'pourquoi tu me conseilles la guitare ?',
    'faut que je voie Drive My Car',
    'commencer le dossier demain à 9h',
    'choisir la couleur des façades',
    'j’ai quoi demain ?',
    'j’ai regardé quoi hier ?',
    'acheter le livre que Nora recommande',
    'quel train prendre pour Lyon ?',
    'fais une tâche pour réserver le resto',
    'trouve-moi 1h demain',
    'rappelle-moi de commencer la guitare lundi',
    'range https://insta.example/reel tu me conseilles quoi',
    'découpe la tâche des devis en étapes',
  ])('pas un conseil : %s', (t) => { expect(asksAdvice(t)).toBe(false) })
})

const NOW = new Date(2027, 2, 10, 10, 0)
const stamp = { createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }
let db: CockpitDB
let bodies: Array<{ tier?: string; messages: Array<{ role: string; content: string }> }>
/** La réponse de l'IA ; `r` retrouve la référence (I3, N1…) sous laquelle un objet lui a été montré. */
let ai: (r: (label: string) => string, n: number) => unknown

const LISTS: Record<string, Array<Partial<ListItem> & { text: string }>> = {
  'Recommandations guitare': [
    { text: 'Solo de blues avancé', url: 'https://www.instagram.com/reel/GuitSolo/', summary: 'Bends et vibrato rapides.', kind: 'video' },
    { text: 'Trois accords faciles', url: 'https://www.instagram.com/reel/GuitAcc/', summary: 'Mi mineur, sol, do, pour débuter.', kind: 'video' },
    { text: 'Rythmique main droite', summary: 'Battements simples à 60 bpm.', kind: 'video' },
  ],
  Recettes: [{ text: 'Dahl de lentilles', kind: 'recipe', summary: '30 minutes, sans viande.' }, { text: 'Lasagnes', kind: 'recipe' }, { text: 'Soupe miso', kind: 'recipe', done: true }],
  'Films à voir': [{ text: 'Perfect Days', summary: '2 h 04, calme.' }, { text: 'Past Lives' }, { text: 'Le Règne animal' }],
  'Idées cadeaux': [{ text: 'Lampe de lecture', info: { price: '39 €' } }],
  'Lieux Finlande': [{ text: 'Phare de Porkkala', kind: 'place' }, { text: 'Sauna Löyly', kind: 'place' }],
  Courses: [{ text: 'Riz' }],
}

beforeEach(async () => {
  db = new CockpitDB(`advice-${Math.random()}`)
  A.useDb(db)
  resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  let n = 0
  for (const [name, items] of Object.entries(LISTS)) {
    const listId = `l${n++}`
    await db.lists.add({ ...stamp, id: listId, name, slug: listId, order: n, builtIn: false, mirrorToReminders: false })
    await db.listItems.bulkAdd(items.map((x, i) => ({ ...stamp, done: false, order: i, ...x, id: `${listId}-${i}`, listId })))
  }
  await db.notes.add({ ...stamp, id: 'n1', title: 'Accordage guitare', body: 'Mi la ré sol si mi. Accorder avant chaque séance.', tags: [], attachmentIds: [], keywords: [] })
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
  bodies = []
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)) as (typeof bodies)[number]
    bodies.push(b)
    const all = b.messages.map((m) => m.content).join('\n')
    const out = ai((label) => all.match(new RegExp(`\\b([A-Z]\\d+)(?:=| (?:\\[coché[^\\]]*\\] )?(?:note |tâche |liste )?(?:« )?)${label}`))?.[1] ?? 'I999', bodies.length)
    return out instanceof Response ? out : new Response(JSON.stringify({ content: JSON.stringify(out) }), { headers: { 'content-type': 'application/json' } })
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const counts = async () => Object.fromEntries(await Promise.all((['tasks', 'lists', 'listItems', 'notes', 'projects'] as const).map(async (t) => [t, await db.table(t).count()])))
const sent = () => bodies.at(-1)!.messages.map((m) => m.content).join('\n')
const GUITAR = 'Je veux me mettre à la guitare. Par quoi tu me conseilles de commencer, et dans quel ordre ?'
const guitar = (r: (l: string) => string) => ({
  answer: 'Commence par les accords.',
  advice: {
    kind: 'parcours', title: 'Débuter la guitare', now: 'Joue le mi mineur 10 minutes.', aside: 'Rien.',
    steps: [
      { ref: r('Trois accords'), title: 'Jouer trois accords', why: 'Tu accompagnes déjà une chanson.', level: 1, min: 15 },
      { ref: r('Solo de blues'), title: 'Apprendre un solo', why: 'Il faut les doigts déliés.', level: 5, min: 30 },
      { ref: r('Rythmique'), title: 'Tenir un rythme', why: 'La main droite fait la chanson.', level: 2, min: 15 },
    ],
    ask: { question: 'Tu as déjà joué ?', options: ['Jamais', 'Un peu'] },
  },
  // Ce que Jarvis faisait à tort : ranger de lui-même
  actions: [{ type: 'listAdd', list: r('Recommandations guitare'), items: ['Trois accords faciles'] }],
})

describe('V1.02 : la réponse à une demande de conseil', () => {
  it('le « ? » final compte, mais une demande polie reste une demande d’agir', () => {
    expect(isQuestion('la guitare, c’est dur ?')).toBe(true)
    expect(isQuestion('tu peux réunir mes notes sur le potager ?')).toBe(false)
  })

  it('remet dans l’ordre, relie à ce qui est gardé, et ne touche à rien', async () => {
    ai = guitar
    expect(await isQuestionFor(GUITAR)).toBe(true)
    const before = await counts()
    const a = await answerQuestion(GUITAR, { now: NOW })
    expect(a.advice!.steps.map((s) => s.title)).toEqual(['Jouer trois accords', 'Tenir un rythme', 'Apprendre un solo'])
    expect(a.advice!.steps[0].kept).toMatchObject({ type: 'listItem', url: 'https://www.instagram.com/reel/GuitAcc/' })
    expect(a.actions).toEqual([])
    expect(await counts()).toEqual(before)
    // L'IA a reçu la liste entière, avec ses résumés, et la consigne ; 12 messages au plus pour le Worker
    expect(sent()).toContain('Bends et vibrato rapides')
    expect(sent()).toContain('Accorder avant chaque séance')
    expect(bodies[0].tier).toBe('heavy')
    expect(bodies[0].messages.length).toBeLessThanOrEqual(10)
  })

  it.each([
    ['qu’est-ce que je peux cuisiner ce soir ?', 'Dahl de lentilles'],
    ['quel film regarder ce soir ?', 'Perfect Days'],
    ['donne-moi des idées cadeaux pour Camille', 'Lampe de lecture'],
    ['que visiter en Finlande ?', 'Phare de Porkkala'],
  ])('autre sujet : « %s » lit la bonne liste', async (said, label) => {
    ai = (r) => ({ answer: `Je prendrais ${label}.`, advice: { kind: 'choix', title: 'Mon choix', steps: [{ ref: r(label), title: label, why: 'Parce que.' }] }, actions: [] })
    const a = await answerQuestion(said, { now: NOW })
    expect(sent().split('Maintenant :')[0]).toContain(label)
    expect(sent().split('Maintenant :')[0]).not.toContain('Riz')
    expect(a.advice!.steps[0].kept?.label).toBe(label)
  })

  it('référence inventée, doublon, catalogue : corrigés', async () => {
    ai = (r) => ({ answer: 'Celui-ci.', advice: { kind: 'choix', title: 'Films', steps: [
      { ref: r('Perfect Days'), title: 'Perfect Days', why: 'Calme.' }, { ref: r('Perfect Days'), title: 'Encore', why: 'x' }, { ref: 'I950', title: 'Paterson', why: 'Même douceur.' },
      { ref: r('Past Lives'), title: 'Past Lives', why: 'Émouvant.' }, { ref: r('Le Règne animal'), title: 'Le Règne animal', why: 'x' },
    ] }, actions: [] })
    const { advice } = await answerQuestion('quel film regarder ce soir ?', { now: NOW })
    expect(advice!.steps.map((s) => s.title)).toEqual(['Perfect Days', 'Paterson', 'Past Lives'])
    expect(advice!.steps[1].kept).toBeUndefined()
  })

  it('« et mets-le samedi » : l’action demandée est proposée, pas faite', async () => {
    ai = (r) => ({ answer: 'Perfect Days.', advice: { kind: 'choix', title: 'Film', steps: [{ ref: r('Perfect Days'), title: 'Perfect Days', why: 'Calme.' }] }, actions: [{ type: 'event', title: 'Perfect Days', start: '2027-03-13T20:00', end: '2027-03-13T22:00' }] })
    const a = await answerQuestion('quel film regarder ce soir ? et mets-le samedi à 20h', { now: NOW })
    expect(a.actions).toHaveLength(1)
    expect(alsoActs('tu me conseilles quoi à cuisiner ?')).toBe(false)
    expect(alsoActs('par quoi commencer dans ce que j’ai gardé et mes notes ?')).toBe(false)
    expect(alsoActs('conseille-moi un resto, et réserve-moi une heure samedi')).toBe(true)
  })

  it('réponse sans étapes : le texte reste lisible, une ligne par point', async () => {
    ai = () => ({ answer: 'Cet ordre : 1) les accords ; 2) le rythme ; 3) le solo.', actions: [] })
    const a = await answerQuestion(GUITAR, { now: NOW })
    expect(a.text).toBe('Cet ordre :\n1) les accords\n2) le rythme\n3) le solo.')
    expect(airList('Arrivée le 3. Départ le 5. Prix 12 €')).toBe('Arrivée le 3. Départ le 5. Prix 12 €')
  })

  it('par Siri ou un raccourci aussi : aucune action, puis la réponse choisie affine le conseil', async () => {
    ai = guitar
    const before = await counts()
    const r = await runJarvis(GUITAR, { source: 'shortcut', keepIfMissed: false })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('1. Jouer trois accords')
    expect(await counts()).toEqual(before)
    const e = (await getJournal()).at(-1)!
    expect(e).toMatchObject({ kind: 'question', clarify: { options: ['Jamais', 'Un peu'] } })
    const again = await runJarvis('Un peu', { answer: e.id, keepIfMissed: false })
    expect(sent()).toContain('(précision : Un peu')
    expect(again.advice!.ask).toBeUndefined()
    expect(await counts()).toEqual(before)
  })

  it('l’IA reconnaît un conseil que les mots ne disaient pas', async () => {
    ai = (r, n) => (n === 1 ? { actions: [], advice: true, confidence: 0.9 } : guitar(r))
    const r = await runJarvis('la guitare me tente bien, je suis un peu perdu dans mes vidéos', { fallback: 'ask' })
    expect(r.advice?.steps).toHaveLength(3)
    expect(await db.tasks.count()).toBe(0)
  })

  it('même chose pour une question que les mots ne disaient pas', async () => {
    ai = (r, n) => (n === 1 ? { advice: true } : { answer: 'Perfect Days.', advice: { kind: 'choix', title: 'Film', steps: [{ ref: r('Perfect Days'), title: 'Perfect Days', why: 'Calme.' }] } })
    expect((await answerQuestion('un bon film pour dimanche ?', { now: NOW })).advice?.steps[0].kept?.label).toBe('Perfect Days')
    expect(bodies).toHaveLength(2)
  })

  it('l’IA ne répond pas : la raison, et rien de changé', async () => {
    ai = () => new Response('', { status: 503 })
    const before = await counts()
    const r = await runJarvis(GUITAR, { source: 'shortcut', keepIfMissed: false })
    expect(r.ok).toBe(false)
    expect(await counts()).toEqual(before)
  })

  it('en faire un plan : une tâche, ses étapes dans l’ordre, une seule fois, et tout s’annule', async () => {
    ai = guitar
    await runJarvis(GUITAR, { source: 'app' })
    const id = (await getJournal()).at(-1)!.id
    const r = await planFromAdvice(id)
    expect(r.ok).toBe(true)
    await planFromAdvice(id)
    const [project, ...more] = await db.projects.toArray()
    expect(more).toEqual([])
    expect(project).toMatchObject({ name: 'Débuter la guitare', status: 'active' })
    const steps = (await db.tasks.toArray()).sort(compareTasks)
    // Le but lui-même n'est jamais une tâche, et la page du projet garde l'ordre des étapes
    expect(steps.every((t) => t.projectId === project.id && !t.parentId)).toBe(true)
    expect(steps.map((t) => t.title)).toEqual(['Jouer trois accords', 'Tenir un rythme', 'Apprendre un solo'])
    expect(steps[0].details).toContain('https://www.instagram.com/reel/GuitAcc/')
    expect(steps[1].blockedBy).toEqual([steps[0].id])
    await undoJournal((await getJournal()).find((e) => e.touched?.id === project.id)!.id)
    expect([await db.tasks.count(), await db.projects.count()]).toEqual([0, 0])
  })

  it('le projet du sujet existe déjà : les étapes le rejoignent', async () => {
    const id = await A.createProject({ name: 'Guitare' })
    ai = guitar
    await runJarvis(GUITAR, { source: 'app' })
    const r = await planFromAdvice((await getJournal()).at(-1)!.id)
    expect(r.message).toBe('3 étapes ajoutées à ton projet Guitare')
    expect(await db.projects.count()).toBe(1)
    expect((await db.tasks.toArray()).every((t) => t.projectId === id)).toBe(true)
  })

  it.each([
    ['Menu de la semaine', false, 'task'], ['Préparer un marathon', false, 'project'], ['Refaire le balcon', true, 'project'],
  ] as const)('un plan « %s » (long : %s) devient : %s', async (title, project, kind) => {
    ai = () => ({ answer: 'Dans cet ordre.', advice: { kind: 'plan', title, ...(project ? { project } : {}), steps: [{ title: 'Première étape', why: 'x' }, { title: 'Deuxième étape', why: 'y' }] }, actions: [] })
    await runJarvis('propose-moi un programme pour apprendre la photo', { source: 'app' })
    const r = await planFromAdvice((await getJournal()).at(-1)!.id)
    expect(r.ok && 'screen' in r && r.screen?.kind).toBe(kind)
  })

  it('la suite d’un conseil, sans avaler une nouvelle demande', async () => {
    await addJournal({ id: 'e', at: NOW.toISOString(), said: GUITAR, kind: 'question', reply: 'x', ok: true, clarify: { question: 'Tu as déjà joué ?', options: ['Jamais', 'Un peu'] }, advice: { kind: 'parcours', title: 'Débuter la guitare', steps: [] } })
    const last = (await getJournal()).at(-1)
    for (const t of ['plutôt plus court', 'jamais joué, 20 min par jour', 'j’ai déjà fait la 2', 'et si j’ai que 10 minutes ?']) expect(refinesAdvice(t, last, NOW), t).toBe(true)
    for (const t of ['ajoute du lait aux courses', 'appeler le plombier', 'et rappelle-moi le pain', 'j’ai quoi comme rdv demain ?', 'il faut réserver le train']) expect(refinesAdvice(t, last, NOW), t).toBe(false)
    expect(refinesAdvice('plutôt plus court', last, new Date(NOW.getTime() + 3600_000))).toBe(false)
    ai = guitar
    const a = await answerQuestion('plutôt plus court', { now: NOW, history: [{ role: 'user', content: GUITAR }] })
    expect(sent()).toContain('Bends et vibrato rapides')
    expect(a.advice!.ask).toBeUndefined()
  })
})
