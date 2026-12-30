import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { aiChat, AiError, partialAnswer } from './aiNet'
import { answerQuestion } from './answer'
import { getJournal } from './journal'
import { allRules, systemFor, topicsFor } from './prompt'
import { flushJarvisQueue, getJarvisQueue, OPT_RETRY, runJarvis, shortReply } from './run'

const ep = { url: 'https://box.example', token: 'k' }
const ask = { messages: [{ role: 'user', content: 'bonjour' }] }
const ok = (content: string) => new Response(JSON.stringify({ content }), { headers: { 'Content-Type': 'application/json' } })
const cut = () => { throw new TypeError('Failed to fetch') }

describe('V0.75 : un seul appel à l’IA, un seul délai', () => {
  it('le délai de l’app est dit au serveur, un peu plus court', async () => {
    const f = vi.fn(async (_u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)); expect(b.deadline).toBeGreaterThan(56_000); expect(b.deadline).toBeLessThanOrEqual(57_000); return ok('salut') })
    expect(await aiChat(ep, ask, { fetchImpl: f as never })).toBe('salut')
  })
  it('coupure ou panne : une relance ; réglage ou quota : aucune', async () => {
    let n = 0
    expect(await aiChat(ep, ask, { fetchImpl: (async () => (n++ ? ok('oui') : cut())) as never })).toBe('oui')
    const down = vi.fn(async () => new Response('', { status: 502 }))
    await expect(aiChat(ep, ask, { fetchImpl: down as never })).rejects.toMatchObject({ why: 'server', status: 502 })
    expect(down).toHaveBeenCalledTimes(2)
    const quota = vi.fn(async () => new Response('', { status: 429 }))
    await expect(aiChat(ep, ask, { fetchImpl: quota as never })).rejects.toMatchObject({ why: 'refused' })
    expect(quota).toHaveBeenCalledTimes(1)
  })
  it('trop lent n’est pas « hors ligne », et ne double pas l’attente', async () => {
    const slow = vi.fn((_u: string, i: RequestInit) => new Promise<Response>((_, no) => i.signal!.addEventListener('abort', () => no(new DOMException('x', 'AbortError')))))
    await expect(aiChat(ep, ask, { fetchImpl: slow as never, timeout: 30 })).rejects.toMatchObject({ why: 'timeout', message: 'L’IA a mis trop de temps à répondre' })
    expect(slow).toHaveBeenCalledTimes(1)
    await expect(aiChat(ep, ask, { fetchImpl: (async () => new Response('', { status: 504 })) as never })).rejects.toMatchObject({ why: 'timeout' })
  })
  const lines = (...l: unknown[]) => new Response(new ReadableStream({ start(c) { const all = new TextEncoder().encode(l.map((x) => JSON.stringify(x)).join('\n') + '\n'); for (let i = 0; i < all.length; i += 7) c.enqueue(all.slice(i, i + 7)); c.close() } }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  it('réponse au fil de l’écriture, reprise par Sonnet, coupure en plein milieu', async () => {
    const seen: string[] = []
    const f = async () => lines({ t: '' }, { t: 'élé' }, { t: 'phant' }, { restart: true }, { t: 'ok' }, { content: 'ok !', model: 'm' })
    expect(await aiChat(ep, ask, { fetchImpl: f as never, onText: (t) => seen.push(t) })).toBe('ok !')
    expect(seen).toEqual(['élé', 'éléphant', '', 'ok'])
    await expect(aiChat(ep, ask, { fetchImpl: (async () => lines({ t: 'moit' })) as never, onText: () => {} })).rejects.toMatchObject({ why: 'network' })
    await expect(aiChat(ep, ask, { fetchImpl: (async () => lines({ error: 'IA (Claude) : réponse trop lente', status: 504 })) as never, onText: () => {} })).rejects.toBeInstanceOf(AiError)
  })
  it('le texte de « answer » se lit avant la fin du JSON', () => {
    expect(partialAnswer('{"ans')).toBe('')
    expect(partialAnswer('{"answer":"Le bus est à 9h.\\n- L\\"arr')).toBe('Le bus est à 9h.\n- L"arr')
    expect(partialAnswer('{"answer":"caf\\u00')).toBe('caf')
    expect(partialAnswer('{"answer":"fini\\\\","refs":["T1"]}')).toBe('fini\\')
  })
})

describe('V0.75 : dire non ne défait rien', () => {
  it.each(['non', 'non laisse tomber', 'Non, laisse tomber.', 'oublie', 'en fait non', 'non merci', 'non non', 'laisse, tant pis', 'non ne change rien', 'n’annule rien', 'rien, merci', 'non c’est bon'])('« %s »', (t) => expect(shortReply(t)).toBe('no'))
  it.each(['annule', 'non, plutôt jeudi', 'laisse-moi une note pour Paul', 'oublie pas le pain', 'non lundi', 'rien à voir avec le plombier'])('« %s » n’est pas un simple refus', (t) => expect(shortReply(t)).not.toBe('no'))
})

describe('V0.75 : la consigne découpée', () => {
  const sys = (t: string, attached?: string) => systemFor(topicsFor(t, {}, attached)).map((m) => m.content).join('\n')
  it('une demande simple ne relit que le socle ; le socle ne change jamais', () => {
    expect(topicsFor('rappelle-moi le pain demain', {})).toEqual([])
    expect(systemFor([])[0]).toEqual(systemFor(allRules())[0])
    expect(sys('rappelle-moi le pain demain').length).toBeLessThan(14_000)
  })
  it('chaque sujet amène ses règles', () => {
    expect(sys('dîner samedi 20h chez Léa')).toContain('event (Calendrier)')
    expect(sys('mets le calendrier à jour avec la v16')).toContain('"tripSync"')
    expect(sys('on ne passe plus par Oulu')).toContain('"tripPlace"')
    expect(sys('récupérer le colis avant samedi')).toContain('"pickup"')
    expect(sys('lance une session de concentration')).toContain('"focus"')
    expect(sys('fusionne mes notes sur la Finlande')).toContain('"mergeNotes"')
    expect(sys('garde ça', 'instagram.com/reel/x')).toContain('REEL OU PUBLICATION')
    expect(sys('', 'De : Zalando')).toContain('MESSAGES REÇUS')
    expect(sys('compte rendu du point avec Paul')).toContain('COMPTE RENDU')
    expect(topicsFor('supprime', { focus: [{ type: 'task', id: 'x', label: 'y' }] })).toContain('cites')
  })
  it('rien ne s’est perdu : la seconde lecture a toutes les actions', () => {
    const all = systemFor(allRules()).map((m) => m.content).join('\n')
    for (const t of ['task', 'listAdd', 'list', 'listCheck', 'complete', 'snooze', 'increment', 'session', 'note', 'project', 'edit', 'delete', 'toNote', 'toList', 'moveItem', 'cancel', 'focus', 'focusStop', 'focusExtend', 'focusAllow', 'focusProfile', 'formatNotes', 'event', 'tidy', 'resolution', 'noteEdit', 'projectEdit', 'link', 'breakdown', 'depend', 'eventEdit', 'eventDelete', 'docEdit', 'tripSync', 'tripPlace', 'docDates', 'planDay', 'deepWork', 'noteSynth', 'extractTasks', 'replan', 'remember', 'mergeNotes', 'pickup', 'ask']) expect(all, t).toContain(`"type":"${t}"`)
  })
})

describe('V0.75 : l’IA échoue, la demande n’est pas perdue', () => {
  let db: CockpitDB
  let answer: () => Response | Promise<Response>
  beforeEach(async () => {
    db = new CockpitDB(`net-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.endsWith('/health') ? new Response('ok') : answer())))
  })
  afterEach(() => vi.unstubAllGlobals())
  const plan = () => ok(JSON.stringify({ confidence: 0.95, actions: [{ type: 'project', name: 'Potager' }] }))

  it('trop lente : elle le dit, ne change rien, et « Réessayer » refait la même demande', async () => {
    answer = () => new Response('', { status: 504 })
    const r = await runJarvis('mets sur pied un potager puis ajoute des graines', { fallback: 'ask' })
    expect(r).toMatchObject({ ok: false, message: 'L’IA a mis trop de temps à répondre. Je n’ai rien changé.', clarify: { options: [OPT_RETRY, 'Non'] } })
    answer = plan
    const e = (await getJournal()).at(-1)!
    expect((await runJarvis(OPT_RETRY, { answer: e.id })).ok).toBe(true)
    expect(await db.projects.filter((p) => p.name === 'Potager').count()).toBe(1)
  })
  it('réseau coupé : la demande est gardée, puis rejouée une fois quand la boîte répond', async () => {
    answer = cut
    const r = await runJarvis('mets sur pied un potager puis ajoute des graines', { fallback: 'ask' })
    expect(r).toMatchObject({ queued: true, message: 'Connexion coupée : je garde ta demande et je réessaie tout seul' })
    expect(await getJarvisQueue()).toHaveLength(1)
    answer = plan
    expect(await flushJarvisQueue()).toHaveLength(1)
    expect(await getJarvisQueue()).toHaveLength(0)
    expect(await db.projects.filter((p) => p.name === 'Potager').count()).toBe(1)
  })
  it('une question : la vraie raison, et de quoi redemander', async () => {
    answer = () => new Response('', { status: 504 })
    expect(await answerQuestion('pourquoi le ciel est-il bleu ?')).toMatchObject({ failed: 'L’IA a mis trop de temps à répondre', text: expect.stringMatching(/^L’IA a mis trop de temps/) })
  })
})
