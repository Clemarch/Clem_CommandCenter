import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../../db/schema'
import { seed } from '../../../db/seed'
import * as A from '../../actions'
import { getJournal } from '../journal'
import { runJarvis } from '../run'
import { BASE_CASES, BENCH_NOW, ENTRIES, PHRASES, type BenchCase } from './cases'
import { factsOf, namesOf, sayFacts, score } from './facts'
import { benchCost, getMyCases, keepExchange, keepInbox, removeMyCase, summarizeRun } from './index'
import { copyMine, guardedFetch, runCase, type LaneFail, type LaneOpts } from './lane'

const cfg = { url: 'https://box.example', token: 'k' }
const byId = (id: string) => BASE_CASES.find((c) => c.id === id)!

describe('V0.75 : banc d’essai par le vrai chemin de l’app', () => {
  let db: CockpitDB
  let seen: { ai: number; fail?: LaneFail }
  let current: BenchCase | null
  let bodies: Array<Record<string, unknown>>
  /** La réponse de l'IA pour le cas en cours ; `ref` retrouve la référence (T1, L2…) donnée au modèle. */
  let ai: (ref: (label: string) => string | undefined) => unknown
  const opts: LaneOpts = { cfg, engine: 'auto', clock: (at) => { vi.setSystemTime(at ? new Date(at) : BENCH_NOW()) } }

  beforeEach(async () => {
    db = new CockpitDB(`bench-${Math.random()}`)
    A.useDb(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(BENCH_NOW())
    seen = { ai: 0 }
    bodies = []
    current = null
    vi.stubGlobal('fetch', guardedFetch((async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> }
      bodies.push(b)
      const all = b.messages.map((m) => m.content).join('\n')
      const out = ai((label) => all.match(new RegExp(`([A-Z]+\\d+)\\s*[=:]\\s*[«"]?\\s*${label}`))?.[1])
      return out instanceof Response ? out : new Response(JSON.stringify({ content: JSON.stringify(out) }))
    }) as never, () => current, seen))
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const go = (c: BenchCase) => { current = c; return runCase(c, opts, seen) }

  it('jeu de base : inventé, assez large, identifiants uniques', () => {
    expect(PHRASES.length + ENTRIES.length).toBe(75)
    expect(new Set(BASE_CASES.map((c) => c.id)).size).toBe(BASE_CASES.length)
    expect(benchCost('sonnet', 10)).toBeGreaterThan(benchCost('auto', 10))
  })

  it('sans IA : les phrases simples suivent les règles de l’app, rien n’est écrit', async () => {
    ai = () => new Response('', { status: 500 })
    for (const id of ['non', 'merci', 'journee', 'imprevu', 'protege', 'retiens', 'bilan']) { const r = await go(byId(id)); expect(r, id + JSON.stringify(r)).toMatchObject({ action: true }) }
    const r = await go(byId('courses'))
    expect(r).toMatchObject({ action: true, right: 2, asked: 2 })
    expect(await db.listItems.filter((i) => /lait/i.test(i.text)).count()).toBe(0)
  })

  it('avec l’IA : bonne action et détails notés à part, à la date de l’essai', async () => {
    ai = () => ({ confidence: 0.95, actions: [{ type: 'task', title: 'Appeler le plombier', due: '2027-03-11T10:00' }] })
    const r = await go(byId('plombier'))
    expect(r).toMatchObject({ action: true, right: 2, asked: 3, wrong: ['heure'], ai: 1 })
    expect(bodies[0]).toMatchObject({ bench: true, feature: 'commande' })
    expect(await db.tasks.filter((t) => /plombier/i.test(t.title)).count()).toBe(0)
  })

  it('un lien : la page inventée est lue, la proposition est jugée', async () => {
    ai = (ref) => ({ confidence: 0.9, summary: 'x', actions: [{ type: 'listAdd', list: ref('Restaurants à tester') ?? 'L4', items: [{ text: 'Brasserie Ondine', kind: 'place', summary: 'Poissons grillés, 14 quai des Brumes, Nantes' }] }] })
    const r = await go(byId('l-resto'))
    expect(r.got).toMatchObject([{ do: 'listAdd', list: 'Restaurants à tester' }])
    expect(r).toMatchObject({ action: true, wrong: [] })
    expect(JSON.stringify(bodies[0])).toContain('quai des Brumes')
  })

  it('un conseil : ordre, liens et absence d’action jugés', async () => {
    const answer = (labels: string[], actions: unknown[] = []) => (ref: (l: string) => string | undefined) => ({ answer: 'x', advice: { kind: 'plan', title: 'Guitare', steps: labels.map((l) => ({ ref: ref(l), title: l, why: 'x' })) }, actions })
    ai = answer(['Trois accords ouverts', 'Réussir le fa barré', 'Solo de blues rapide'])
    expect(await go(byId('conseil-ordre'))).toMatchObject({ action: true, right: 3, asked: 3, wrong: [] })
    ai = answer(['Solo de blues rapide', 'Trois accords ouverts', 'Réussir le fa barré'])
    expect(await go(byId('conseil-ordre'))).toMatchObject({ action: true, right: 2, wrong: ['ordre'] })
  })

  it('l’IA ne répond pas : à part, jamais compté comme une incompréhension', async () => {
    ai = () => new Response('', { status: 504 })
    const r = await go(byId('flou'))
    expect(r.fail).toBe('timeout')
    const run = summarizeRun(BASE_CASES, [r, { ...r, id: 'non', fail: undefined, action: true, asked: 0, right: 0, ai: 0 }], 'auto')
    expect(run).toMatchObject({ phrases: { n: 1, ok: 1 }, technical: { timeout: 1 }, failures: [] })
  })

  it('le réseau de l’essai ne laisse passer que l’IA', async () => {
    ai = () => ({})
    expect((await fetch('https://box.example/cal/push', { method: 'POST' })).status).toBe(404)
    expect((await fetch('https://box.example/box/to-cockpit')).status).toBe(404)
    expect(bodies).toHaveLength(0)
  })

  it('note : action en trop, action manquante, « NEW », libellés', () => {
    expect(score([{ do: 'task' }], [{ do: 'task' }, { do: 'note' }]).action).toBe(false)
    expect(score([{ do: 'task' }], [{ do: 'task' }, { do: 'note' }], ['note']).action).toBe(true)
    expect(score([], []).action).toBe(true)
    expect(score([{ do: 'task' }], []).action).toBe(false)
    expect(score([{ do: 'listAdd', items: ['oeuf'] }], [{ do: 'listAdd', items: ['Œufs'] }])).toMatchObject({ action: true, right: 1 })
    const f = factsOf([{ kind: 'project', name: 'Dessin' }, { kind: 'task', title: 'Acheter un carnet', tags: [], newProject: true }], { project: () => undefined, list: () => undefined, any: () => undefined })
    expect(f[1].project).toBe('Dessin')
    expect(sayFacts(f)).toBe('nouveau projet · « Dessin » + tâche · « Acheter un carnet » · projet Dessin')
  })

  it('« Garder comme exemple » : l’attendu est ce que tu as laissé, corrections comprises', async () => {
    await seed(db)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await runJarvis('ajoute du pain aux courses')
    const e = (await getJournal()).at(-1)!
    expect(await keepExchange(e)).toMatchObject({ ok: true })
    expect((await getMyCases())[0]).toMatchObject({ said: 'ajoute du pain aux courses', mine: true, via: 'bar', want: [{ do: 'listAdd', list: 'Courses', items: ['Pain'] }] })
    await keepExchange(e)
    expect(await getMyCases()).toHaveLength(1)

    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis garde ça\n---\nUn café rue des Archives' })
    const project = await A.createProject({ name: 'Paris' })
    await db.inbox.update(id, { aiPlan: { commands: [{ kind: 'note', title: 'Café', body: 'x', projectId: project, tags: [] }], summary: 's', confidence: 0.7 } })
    expect(await keepInbox((await db.inbox.get(id))!)).toMatchObject({ ok: true })
    const c = (await getMyCases())[0]
    expect(c).toMatchObject({ via: 'inbox', item: { kind: 'text' }, want: [{ do: 'note', like: 'Café', project: 'Paris' }] })
    await removeMyCase(c.id)
    expect(await getMyCases()).toHaveLength(1)
  })

  it('tes exemples : rejoués sur une copie, sans ce qui a été créé depuis', async () => {
    await seed(db)
    const p = await A.createProject({ name: 'Paris' })
    vi.setSystemTime(new Date(2027, 2, 12))
    await A.createProject({ name: 'Plus tard' })
    await A.setMeta('syncToken', 'secret')
    const to = new CockpitDB(`copy-${Math.random()}`)
    await copyMine(db, to, new Date(2027, 2, 11).toISOString())
    expect((await to.projects.toArray()).map((x) => x.id)).toEqual([p])
    expect(await to.meta.get('syncToken')).toBeUndefined()
    expect((await namesOf(to)).project(p)).toBe('Paris')
  })
})
