import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { parseAiReply } from './ai'
import { isComic, isComicRoundup } from './comics'
import { tidyComics } from './comicsTidy'
import type { Command } from './parse'
import { applyInboxPlan, runPendingJarvisInbox } from './run'
import { mergeTwinLists, reuseLists } from './sameList'

let db: CockpitDB
let searches: string[]
/** `web` : la réponse de la recherche ; null : panne. */
const net = (plan: unknown, web: unknown) => {
  searches = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname !== '/ai/chat') return new Response('', { status: 404 })
    const body = JSON.parse(init!.body as string) as { search?: boolean; messages: Array<{ content: string }> }
    if (!body.search) return new Response(JSON.stringify({ content: JSON.stringify(plan) }))
    searches.push(body.messages.at(-1)!.content)
    return web === null ? new Response('', { status: 402 }) : new Response(JSON.stringify({ content: JSON.stringify(web) }))
  }))
}
const share = async (text: string) => { const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${text}` }); await runPendingJarvisInbox(id); return (await db.inbox.get(id))! }
const lists = async (name: string) => (await db.lists.filter((l) => !l.deletedAt && l.name === name).toArray())
const texts = async (listId: string) => (await db.listItems.filter((i) => i.listId === listId && !i.deletedAt).toArray()).map((i) => i.text).sort()

beforeEach(async () => {
  db = new CockpitDB(`v98-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
})
afterEach(() => { vi.unstubAllGlobals() })

describe('V0.98 : une seule liste par nom', () => {
  const plan = (item: string): Command[] => [{ kind: 'list', name: 'Liste surprise' }, { kind: 'listAdd', listId: '', newList: true, items: [item] }]
  it('deux propositions en attente qui créent la même liste n’en font qu’une ; Annuler la seconde garde la première', async () => {
    const ids = await Promise.all(['Un', 'Deux'].map((t) => A.captureInbox({ kind: 'text', text: t })))
    for (const [i, id] of ids.entries()) await db.inbox.update(id, { autoTried: true, aiPlan: { commands: plan(`Objet ${i}`), summary: 'x', confidence: 0.6 } })
    await applyInboxPlan(ids[0])
    const second = await applyInboxPlan(ids[1])
    const [only, ...more] = await lists('Liste surprise')
    expect(more).toEqual([])
    expect(await texts(only.id)).toEqual(['Objet 0', 'Objet 1'])
    await second.undo!()
    expect(await lists('Liste surprise')).toHaveLength(1)
    expect(await texts(only.id)).toEqual(['Objet 0'])
  })
  it('la proposition le montre d’avance ; un autre projet garde sa propre liste', () => {
    const have = [{ id: 'a', name: 'liste  Surprise' }]
    expect(reuseLists(plan('X'), have)).toEqual([{ kind: 'listAdd', listId: 'a', items: ['X'], made: { name: 'Liste surprise' } }])
    expect(reuseLists([{ kind: 'list', name: '🎁' }, plan('X')[1]], [{ id: 'b', name: '📚' }])).toHaveLength(2)
    expect(reuseLists([{ ...plan('X')[0], projectId: 'p1' } as Command, plan('X')[1]], [{ ...have[0], projectId: 'p2' }])).toHaveLength(2)
  })
  it('les doublons déjà là sont réunis sans rien perdre, et Annuler remet tout', async () => {
    const [a, b] = [await A.createList('Liste surprise'), await A.createList('Liste surprise')]
    await A.addListItem(a, 'Un'); await A.addListItem(b, 'Deux'); await A.addListItem(b, 'Trois')
    const r = await mergeTwinLists()
    expect(r.names).toEqual(['Liste surprise'])
    const [keep, ...more] = await lists('Liste surprise')
    expect(more).toEqual([])
    expect(await texts(keep.id)).toEqual(['Deux', 'Trois', 'Un'])
    await r.undo()
    expect(await lists('Liste surprise')).toHaveLength(2)
    expect(await texts(b)).toEqual(['Deux', 'Trois'])
  })
})

describe('V0.98 : une sélection de BD sans ses titres', () => {
  const TOP = 'Top 3 BD de la librairie'
  const seen = { confidence: 0.9, fiche: { kind: 'reco', title: TOP, facts: [] }, actions: [{ type: 'list', name: 'Liste surprise' }, { type: 'listAdd', list: 'NEW', items: [{ text: TOP, kind: 'book', summary: 'Trois bandes dessinées, sans leurs titres.', details: '- Vu en boutique\n- Ton avis : à compléter avec les titres' }] }] }
  const add = (p: { commands: unknown[] }) => p.commands.find((c) => (c as Command).kind === 'listAdd') as Extract<Command, { kind: 'listAdd' }>
  it('se distingue d’une BD', () => {
    expect([TOP, '5 albums à offrir', 'Sélection de Noël'].map((t) => isComicRoundup(t, { summary: 'Des BD à lire' }))).toEqual([true, true, true])
    expect(isComic(TOP, { kind: 'book', summary: 'Des BD' })).toBe(false)
    expect(isComic('Le Phare', { kind: 'book', summary: 'BD finaliste d’un prix' })).toBe(true)
    expect(isComicRoundup('BD : Top secret', {})).toBe(false)
  })
  it('titres trouvés : un élément chacun, à vérifier', async () => {
    net(seen, { found: true, url: 'https://bd.example/top', comics: [{ title: 'Le Phare', authors: 'Auteur Un' }, { title: 'Les Marées', authors: 'Auteur Deux' }] })
    const plan = (await share('Trois BD à découvrir en boutique')).aiPlan!
    expect(add(plan).items).toEqual(['BD : Le Phare — Auteur Un', 'BD : Les Marées — Auteur Deux'])
    expect(plan.doubts!.join()).toContain('viennent du web')
    expect(searches).toHaveLength(1)
  })
  it('introuvables : Jarvis les demande, sans ligne « à compléter »', async () => {
    net(seen, { found: false, comics: [{ title: 'Autre chose' }] })
    const plan = (await share('Trois BD à découvrir en boutique')).aiPlan!
    expect(add(plan).items).toEqual([TOP])
    expect(add(plan).rich![0].notes).toBe('- Vu en boutique')
    expect(plan.doubts!.join()).toContain('Dis-les-moi')
  })
  it('« à compléter » disparaît aussi d’une description réduite à cette ligne', () => {
    const p = parseAiReply(JSON.stringify({ actions: [{ type: 'listAdd', list: 'NEW', items: [{ text: 'X', details: '- À compléter' }] }] }), { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, new Date())
    expect(add(p).rich).toBeUndefined()
  })
})

describe('V0.98 : les BD déjà rangées', () => {
  const put = async () => {
    const list = await A.createList('Liste surprise')
    const bd = await A.addListItem(list, 'Le Phare', { kind: 'book', summary: 'BD finaliste d’un prix.', info: { author: '@compte_test' }, notes: 'Mon avis' })
    const novel = await A.addListItem(list, 'Un roman', { kind: 'book', summary: 'Un roman noir.' })
    return { bd, novel }
  }
  it('prennent leur titre et leurs auteurs, une seule fois, avec Annuler', async () => {
    net({}, { comics: [{ name: 'Le Phare', found: true, authors: 'Auteur Un' }] })
    const { bd, novel } = await put()
    const r = await tidyComics()
    expect(await db.listItems.get(bd)).toMatchObject({ text: 'BD : Le Phare — Auteur Un', info: { author: 'Auteur Un' }, notes: 'Mon avis' })
    expect((await db.listItems.get(novel))!.text).toBe('Un roman')
    expect(searches).toEqual(['- Le Phare'])
    await r!.undo!()
    expect(await db.listItems.get(bd)).toMatchObject({ text: 'Le Phare', info: { author: '@compte_test' } })
    expect(await tidyComics()).toBeNull()
    expect(searches).toHaveLength(1)
  })
  it('une panne ne compte pas : c’est refait plus tard', async () => {
    net({}, null)
    const { bd } = await put()
    expect(await tidyComics()).toBeNull()
    expect((await db.listItems.get(bd))!.text).toBe('Le Phare')
    expect(await A.getMeta('comicsDone')).toBeUndefined()
  })
  it('une sélection garde sa description, et reçoit les titres trouvés', async () => {
    net({}, { found: true, url: 'https://bd.example/top', comics: [{ title: 'Le Phare', authors: 'Auteur Un' }] })
    const id = await A.addListItem(await A.createList('Liste surprise'), 'Top 3 BD', { kind: 'book', notes: '- Vu en boutique\n- Ton avis : à compléter' })
    await tidyComics()
    const it2 = (await db.listItems.get(id))!
    expect(it2.text).toBe('Top 3 BD')
    expect(it2.notes).toBe('- Vu en boutique\n\nTitres trouvés sur le web, à vérifier (https://bd.example/top) :\n- BD : Le Phare — Auteur Un')
  })
})
