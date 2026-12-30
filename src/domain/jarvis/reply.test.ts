import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { answerRule, getChoiceRules, removeChoiceRule, saveChoiceRule } from './choices'
import { alreadyKept, embedKept, keptLike, keptThings } from './kin'
import type { Command } from './parse'
import { mergeFiche, replyToInbox } from './reply'
import { applyInboxPlan, buildCtx, runPendingJarvisInbox } from './run'

const NOW = new Date(2027, 0, 8, 10, 0)
const AFFICHE = 'Concert Les Nuits du Lac à Annecy, vendredi 15 janvier 2027 à 20h30, 28 €.'
let db: CockpitDB
type Body = { images?: unknown[]; messages?: Array<{ role: string; content: string }>; texts?: string[] }
const calls: Array<{ path: string; body: Body }> = []
const net = (plan: unknown, embed?: (t: string) => number[]) => {
  calls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Body : {}
    calls.push({ path, body })
    if (path === '/ai/chat') return new Response(JSON.stringify({ content: JSON.stringify(plan) }))
    if (path === '/ai/embed' && embed) return new Response(JSON.stringify({ vecs: body.texts!.map((t) => btoa(String.fromCharCode(...embed(t).map((x) => x & 255)))) }))
    return new Response('', { status: 404 })
  }))
}
const sent = () => calls.filter((c) => c.path === '/ai/chat').at(-1)!.body.messages!.map((m) => m.content).join('\n')
const concert = (start: string, more: object = {}) => ({ confidence: 0.6, fiche: { kind: 'evenement', title: 'Les Nuits du Lac', facts: [{ label: 'Prix', value: '28 €', from: 'lu' }] }, actions: [{ type: 'event', title: 'Les Nuits du Lac', start }], ...more })
const share = async (text = AFFICHE) => { const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${text}` }); await runPendingJarvisInbox(id); return id }
const get = async (id: string) => (await db.inbox.get(id))!

beforeEach(async () => {
  db = new CockpitDB(`reply-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('V0.77 : répondre sur la fiche', () => {
  it('« plutôt samedi soir » corrige sur place, garde le contenu, et s’annule', async () => {
    net(concert('2027-01-15T20:30'))
    const id = await share()
    net(concert('2027-01-16T20:30', { say: 'Je l’ai mis samedi.', fiche: { kind: 'evenement', title: 'Les Nuits du Lac', facts: [{ label: 'Jour', value: 'samedi soir', from: 'lu' }] } }))
    const r = await replyToInbox(id, 'plutôt samedi soir')
    expect(r).toMatchObject({ ok: true, message: 'Je l’ai mis samedi.' })
    expect(sent()).toContain(AFFICHE)
    expect(sent()).toContain('RÉPONSE SUR LA FICHE')
    expect(sent()).toMatch(/TA DERNIÈRE PROPOSITION, EN ATTENTE[\s\S]*Prix : 28 €/)
    let item = await get(id)
    expect(item.status).toBe('new')
    expect(item.text).toContain(AFFICHE)
    expect((item.aiPlan!.commands[0] as { start: string }).start).toBe(new Date(2027, 0, 16, 20, 30).toISOString())
    expect(item.aiPlan!.thread).toEqual([{ said: 'plutôt samedi soir', answer: 'Je l’ai mis samedi.' }])
    expect(item.aiPlan!.fiche!.facts[0]).toEqual({ label: 'Jour', value: 'samedi soir', from: 'toi' })
    // La réponse d'après connaît la première
    await replyToInbox(id, 'à 21h')
    expect(sent()).toContain('Lui : plutôt samedi soir')
    await r.undo!()
    item = await get(id)
    expect((item.aiPlan!.commands[0] as { start: string }).start).toBe(new Date(2027, 0, 15, 20, 30).toISOString())
    expect(item.aiPlan!.thread).toBeUndefined()
  })
  it('une question garde la proposition ; une panne garde tout', async () => {
    net(concert('2027-01-15T20:30'))
    const id = await share()
    const before = (await get(id)).aiPlan!
    net({ actions: [], confidence: 0.9, say: 'Il est moins cher que l’autre.' })
    await replyToInbox(id, 'compare avec l’autre concert')
    const after = (await get(id)).aiPlan!
    expect(after.commands).toEqual(before.commands)
    expect(after.fiche).toEqual(before.fiche)
    expect(after.thread!.at(-1)!.answer).toBe('Il est moins cher que l’autre.')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    expect((await replyToInbox(id, 'et le parking ?')).ok).toBe(false)
    expect((await get(id)).aiPlan).toEqual(after)
  })
  it('oui, un choix nommé et « laisse tomber » se passent d’IA', async () => {
    const two = { confidence: 0.9, fiche: { kind: 'produit', title: 'Chaussures', facts: [] }, actions: [], choices: [
      { label: 'Envie', actions: [{ type: 'note', title: 'Chaussures', body: 'à voir' }] }, { label: 'À acheter', actions: [{ type: 'task', title: 'Acheter les chaussures' }] }] }
    net(two)
    const id = await share('Chaussures de marche')
    const other = await share('Chaussures de ville')
    calls.length = 0
    expect((await replyToInbox(id, 'À acheter')).ok).toBe(true)
    expect((await get(id)).aiPlan!.choice).toBe(1)
    expect((await replyToInbox(id, 'Oui, vas-y !')).ok).toBe(true)
    expect((await get(id)).status).toBe('triaged')
    expect(await db.tasks.filter((t) => t.title === 'Acheter les chaussures').count()).toBe(1)
    const r = await replyToInbox(other, 'laisse tomber')
    expect((await get(other)).status).toBe('dismissed')
    await r.undo!()
    expect((await get(other)).status).toBe('new')
    expect(calls.filter((c) => c.path === '/ai/chat')).toEqual([])
  })
  it('« oui mais samedi » n’est pas un oui', async () => {
    net(concert('2027-01-15T20:30'))
    const id = await share()
    net(concert('2027-01-16T20:30'))
    await replyToInbox(id, 'oui mais plutôt samedi')
    expect((await get(id)).status).toBe('new')
    expect((await get(id)).aiPlan!.thread).toHaveLength(1)
  })
  it('ce que le web avait trouvé reste, avec sa page, sauf si ta réponse le remplace', () => {
    const web = { label: 'Horaires', value: '8h–15h', from: 'web' as const, url: 'https://cafe.example' }
    const f = (facts: object[]) => ({ kind: 'lieu' as const, facts: facts as never })
    expect(mergeFiche(f([web]), f([{ label: 'Prix', value: '14 €', from: 'lu' }]))!.facts).toEqual([{ label: 'Prix', value: '14 €', from: 'lu' }, web])
    expect(mergeFiche(f([web]), f([{ label: 'Horaires', value: '8h–15h', from: 'deduit' }]))!.facts).toEqual([web])
    expect(mergeFiche(f([web]), f([{ label: 'Horaires', value: '9h–18h', from: 'toi' }]))!.facts.map((x) => x.value)).toEqual(['9h–18h'])
  })
})

describe('V0.77 : ce que tu as déjà gardé', () => {
  const lieux = async () => {
    const list = await A.createList('Lieux Annecy')
    const id = typeof list === 'string' ? list : (list as { id: string }).id
    await A.addListItem(id, 'Café Nong', { url: 'https://cafe.example/?utm=1' })
    await A.addListItem(id, 'Boulangerie du Pont')
    return id
  }
  it('relié par l’IA, mais seulement à ce qui existe', async () => {
    const list = await lieux()
    net({ ...concert('2027-01-15T20:30'), fiche: { kind: 'lieu', title: 'Café du Lac', links: ['G1', 'G99', 'G1', 'L1', 4], facts: [] } })
    const item = await get(await share('Un café à Annecy, le Café du Lac'))
    expect(sent()).toMatch(/Déjà gardé[^\n]*\n- G1 Café Nong \(liste Lieux Annecy\)/)
    expect(item.aiPlan!.fiche!.links).toEqual([{ type: 'listItem', id: expect.any(String), label: 'Café Nong', where: 'Lieux Annecy', listId: list }])
  })
  it('le sens rattrape ce que les mots ratent, et n’est recalculé que si l’objet change', async () => {
    await lieux()
    const embed = (t: string) => (/nong|expresso/i.test(t) ? [100, 5] : [5, 100])
    net({}, embed)
    await embedKept()
    const n = calls.length
    expect(n).toBeGreaterThan(0)
    await embedKept()
    expect(calls.length).toBe(n)
    expect((await keptLike('un bon expresso'))[0].label).toBe('Café Nong')
  })
  it('aucune note quand tu ne les partages pas avec l’IA', async () => {
    await A.saveNote({ title: 'Idées de cadres', body: 'bois clair', attachmentIds: [] })
    expect((await keptThings()).some((k) => k.type === 'note')).toBe(true)
    await A.setMeta('aiReadNotes', false)
    expect((await keptThings()).some((k) => k.type === 'note')).toBe(false)
  })
  it('un doublon est dit : même lien ou même nom', async () => {
    await lieux()
    const things = await keptThings()
    const add = (item: string): Command[] => [{ kind: 'listAdd', listId: 'x', items: [item] }]
    expect(alreadyKept(add('café nong'), things)).toHaveLength(1)
    expect(alreadyKept(add('Autre'), things, 'https://cafe.example')).toHaveLength(1)
    expect(alreadyKept(add('Autre'), things, 'https://autre.example')).toEqual([])
  })
})

describe('V0.77 : apprendre de tes choix', () => {
  const two = { confidence: 0.9, fiche: { kind: 'produit', title: 'Chaussures', facts: [] }, actions: [], choices: [
    { label: 'À acheter', actions: [{ type: 'task', title: 'Acheter' }] }, { label: 'Envie', actions: [{ type: 'note', title: 'Envie', body: 'x' }] }] }
  const pickNote = async (n: number) => { net(two); const id = await share(`Produit numéro ${n}`); await replyToInbox(id, 'Envie'); return applyInboxPlan(id) }
  it('trois fois pareil : une règle est proposée, une seule fois, et l’IA la reçoit après ton oui', async () => {
    const { ruleToAsk, LOG, NO } = await import('./choices')
    const ask = async () => ruleToAsk((await A.getMeta<never[]>(LOG)) ?? [], (await A.getMeta<string[]>(NO)) ?? [])
    await pickNote(1); await pickNote(2)
    const undone = await pickNote(3)
    expect(undone.message).toContain('une règle t’attend')
    await undone.undo!()
    expect(await ask()).toBeNull()
    await pickNote(4)
    expect(await ask()).toEqual({ key: 'produit:une note', text: 'Un produit va dans une note' })
    expect(await getChoiceRules()).toEqual([])
    await answerRule((await ask())!, true)
    expect(await ask()).toBeNull()
    expect((await buildCtx()).choiceRules).toEqual(['Un produit va dans une note'])
    net(two); await share('Produit numéro 5')
    expect(sent()).toMatch(/RÈGLES APPRISES DE SES CHOIX[^\n]*\n- Un produit va dans une note/)
    const [rule] = await getChoiceRules()
    await saveChoiceRule('Un produit va dans les tâches', rule.id)
    expect((await getChoiceRules())[0].text).toBe('Un produit va dans les tâches')
    await removeChoiceRule(rule.id)
    expect(await getChoiceRules()).toEqual([])
  })
  it('Jarvis avait bien deviné : il n’y a rien à apprendre', async () => {
    const { ruleToAsk, LOG } = await import('./choices')
    for (let i = 0; i < 3; i++) { net(concert('2027-01-15T20:30')); await applyInboxPlan(await share(`${AFFICHE} ${i}`)) }
    const log = (await A.getMeta<Array<{ taught: boolean }>>(LOG)) ?? []
    expect(log.map((c) => c.taught)).toEqual([false, false, false])
    expect(ruleToAsk(log as never, [])).toBeNull()
  })
})
