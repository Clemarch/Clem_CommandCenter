import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { comicTitle } from './comics'
import type { Command } from './parse'
import { appliesToo, replyToInbox } from './reply'

const REEL = '[Reel Instagram : https://www.instagram.com/reel/abc]\n@compte_test\nDeux BD à offrir : Le Phare et Les Marées'
const SAID = 'Oui applique les 2, mais mets plutôt « BD : titre + auteur » pour chaque élément'
const PLAN = [{ kind: 'list', name: 'Liste surprise' }, { kind: 'listAdd', listId: '', newList: true, items: ['Le Phare', 'Les Marées'], rich: [{ kind: 'book' }, { kind: 'book' }] }]
const list = { type: 'list', name: 'Liste surprise' }
const add = (to: unknown = 'NEW') => ({ type: 'listAdd', list: to, items: [{ text: 'BD : Le Phare', kind: 'book' }, { text: 'BD : Les Marées', kind: 'book' }] })
const AUTHORS = { comics: [{ name: 'Le Phare', found: true, authors: 'Auteur Un', url: 'https://bd.example/1' }, { name: 'Les Marées', found: true, authors: 'Auteur Deux' }] }
let db: CockpitDB
let chats: Array<{ tier?: string; search?: boolean; messages: Array<{ content: string }> }>
/** Les réponses de l'IA dans l'ordre (la dernière se répète) ; `web` : la recherche des auteurs. */
const net = (plans: unknown[], web: unknown = AUTHORS) => {
  chats = []
  let n = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname !== '/ai/chat') return new Response('', { status: 404 })
    const body = JSON.parse(init!.body as string) as (typeof chats)[number]
    chats.push(body)
    const out = body.search ? web : plans[Math.min(n++, plans.length - 1)]
    return new Response(JSON.stringify({ content: typeof out === 'string' ? out : JSON.stringify(out) }))
  }))
}
const waiting = async () => {
  const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${REEL}` })
  await db.inbox.update(id, { autoTried: true, aiPlan: { commands: PLAN, summary: 'Cadeaux', confidence: 0.6, first: '', fiche: { kind: 'produit', title: 'BD', facts: [] } } })
  return id
}
const get = async (id: string) => (await db.inbox.get(id))!
const items = async () => (await db.listItems.toArray()).filter((i) => /Le Phare|Marées/.test(i.text)).map((i) => i.text).sort()

beforeEach(async () => {
  db = new CockpitDB(`v94-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
})
afterEach(() => { vi.unstubAllGlobals() })

describe('V0.94 : « oui applique les 2, mais… »', () => {
  it('corrige, cherche les auteurs, range, et Annuler rend la proposition corrigée', async () => {
    net([{ confidence: 0.9, say: 'C’est noté.', actions: [list, add()] }])
    const id = await waiting()
    const r = await replyToInbox(id, SAID)
    expect(r.ok).toBe(true)
    expect((await get(id)).status).toBe('triaged')
    expect(await items()).toEqual(['BD : Le Phare — Auteur Un', 'BD : Les Marées — Auteur Deux'])
    // Seuls les titres partent à la recherche
    const search = chats.filter((c) => c.search)
    expect(search).toHaveLength(1)
    expect(search[0].messages.at(-1)!.content).toBe('- Le Phare\n- Les Marées')
    await r.undo!()
    expect((await get(id)).status).toBe('new')
    expect((await get(id)).aiPlan!.thread).toHaveLength(1)
  })
  it('auteurs introuvables : corrigé, dit, et rien n’est rangé sans toi', async () => {
    net([{ confidence: 0.9, actions: [list, add()] }], { comics: [] })
    const id = await waiting()
    await replyToInbox(id, SAID)
    const { status, aiPlan } = await get(id)
    expect(status).toBe('new')
    expect((aiPlan!.commands[1] as Extract<Command, { kind: 'listAdd' }>).items).toEqual(['BD : Le Phare', 'BD : Les Marées'])
    expect(aiPlan!.doubts!.join()).toContain('Auteurs non trouvés')
  })
  it('des actions qui ne sont plus les mêmes attendent ton accord', async () => {
    net([{ confidence: 0.9, actions: [list, add(), { type: 'task', title: 'Commander les BD' }] }])
    const id = await waiting()
    await replyToInbox(id, SAID)
    expect((await get(id)).status).toBe('new')
  })
  it('la liste désignée par son nom, ou oubliée, garde ses éléments', async () => {
    for (const actions of [[list, add('Liste surprise (nouvelle)')], [add()]]) {
      net([{ confidence: 0.9, actions }])
      const id = await waiting()
      await replyToInbox(id, 'mets plutôt BD devant')
      expect((await get(id)).aiPlan!.commands.map((c) => (c as Command).kind)).toEqual(['list', 'listAdd'])
    }
  })
  it('une réponse illisible est relue par Sonnet ; deux fois illisible, rien ne change et c’est dit', async () => {
    net(['{"actions":[{"ty', { confidence: 0.9, actions: [list, add()] }])
    const id = await waiting()
    expect((await replyToInbox(id, SAID)).ok).toBe(true)
    expect(chats.filter((c) => !c.search).map((c) => c.tier)).toEqual(['fast', 'heavy'])
    net([{ say: 'C’est fait !', actions: [{ type: 'listAdd', list: 'L99', items: ['x'] }] }])
    const other = await waiting()
    const before = (await get(other)).aiPlan
    expect((await replyToInbox(other, SAID)).ok).toBe(false)
    expect((await get(other)).aiPlan).toEqual(before)
  })
  it('une panne ou une pause dit pourquoi', async () => {
    const id = await waiting()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })))
    expect((await replyToInbox(id, SAID)).message).toContain('trop de demandes')
    expect((await replyToInbox(id, SAID)).message).toMatch(/en pause jusqu’à .*Trop de demandes/)
  })
  it('« oui applique les 2 » se passe d’IA ; un autre nombre, non', async () => {
    net([{ actions: [], say: 'Lesquelles ?' }])
    const id = await waiting()
    await replyToInbox(id, 'applique les 3')
    expect((await get(id)).status).toBe('new')
    chats = []
    await replyToInbox(id, 'Oui applique les 2')
    expect((await get(id)).status).toBe('triaged')
    expect(chats).toEqual([])
    expect(['oui mais plutôt samedi', 'applique pas encore mais note', 'applique les 2, mais pourquoi ?'].map(appliesToo)).toEqual([false, false, false])
  })
})

it('V0.94 : « BD : Titre — Auteurs », sans rien écrire deux fois ni prendre le compte pour l’auteur', () => {
  expect(comicTitle('Le Phare', 'Auteur Un')).toBe('BD : Le Phare — Auteur Un')
  expect(comicTitle('BD : Le Phare — Auteur Un', 'Auteur Un')).toBe('BD : Le Phare — Auteur Un')
  expect(comicTitle('bd - Le Phare', '@compte_test')).toBe('BD : Le Phare')
})
