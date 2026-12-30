import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { chooseNext, clashes, dropInvented, isIn, readFiche } from './fiche'
import { isRough } from './inbox'
import { PAGE_HEAD, pageAsContent, sourceName, type PageRead } from './link'
import type { Command } from './parse'
import { parseFound } from './places'
import { applyInboxPlan, runPendingJarvisInbox } from './run'

const NOW = new Date(2027, 0, 8, 10, 0)
const REEL = 'Légende : 3 cafés à Annecy, dont le Café Nong, 12 rue du Lac. Ouvert de 8h à 3 pm, menu à 14 €.'

describe('V0.76 : l’origine de chaque information est vérifiée', () => {
  it('« lu » n’est gardé que si c’est dans le contenu', () => {
    expect(isIn('12 rue du Lac', REEL)).toBe(true)
    expect(isIn('08:00–15:00', REEL)).toBe(true)
    expect(isIn('12 rue du Marché, 74000 Annecy', REEL)).toBe(false)
    const f = readFiche({ kind: 'lieu', title: 'Café Nong', why: 'Tu passes à Annecy (E3).', facts: [
      { label: 'Adresse', value: '12 rue du Lac', from: 'lu' }, { label: 'Prix', value: '18 €', from: 'lu' }, { label: 'Ville', value: 'Annecy', from: 'deduit' }, { label: 'Site', value: 'Annecy', from: 'web' }, { label: '', value: 'x' }, 'n’importe quoi',
    ] }, REEL, (s) => s.replace(' (E3)', ''))!
    expect(f.why).toBe('Tu passes à Annecy.')
    expect(f.facts.map((x) => x.from)).toEqual(['lu', 'deduit', 'deduit', 'lu'])
    expect(readFiche({ kind: 'inconnu', title: 'x' }, '')).toMatchObject({ kind: 'autre' })
    expect(readFiche({ facts: [] }, '')).toBeUndefined()
    expect(readFiche('texte', '')).toBeUndefined()
  })
  it('ce que le lecteur a trouvé par une recherche est dit « web »', () => {
    const f = readFiche({ facts: [{ label: 'Prix', value: '14 €', from: 'lu' }] }, 'D\'après le web : menu à 14 €')!
    expect(f.facts[0].from).toBe('web')
  })
  it('un numéro de rue ou un prix venu de nulle part n’entre pas dans une liste', () => {
    const [c] = dropInvented([{ kind: 'listAdd', listId: 'l', items: ['Café Nong', 'Autre'], rich: [{ kind: 'place', info: { address: '12 rue du Lac', price: '14 €' } }, { kind: 'place', info: { address: '99 rue Inventée', hours: 'tous les jours' } }] }], REEL) as Array<Extract<Command, { kind: 'listAdd' }>>
    expect(c.rich).toEqual([{ kind: 'place', info: { address: '12 rue du Lac', price: '14 €' } }, { kind: 'place', info: { hours: 'tous les jours' } }])
  })
})

describe('V0.76 : conflit d’agenda', () => {
  const at = (h: number) => new Date(2027, 1, 13, h).toISOString()
  const events = [{ id: 'e', title: 'Dîner avec Paul', start: at(19), end: at(22) }, { id: 'v', title: '📍 Annecy', start: at(0), end: at(23), allDay: true }] as never
  it('dit ce qui est déjà prévu, une seule fois, et jamais pour une ville du voyage', () => {
    const c = (h: number): Command[] => [{ kind: 'event', title: 'Concert', start: at(h), end: at(h + 2) }]
    expect(clashes(c(20), events)).toEqual(['« Concert » tombe en même temps que « Dîner avec Paul », déjà dans ton agenda.'])
    expect(clashes(c(20), events, ['Tu as déjà « Dîner avec Paul » ce soir-là.'])).toEqual([])
    expect(clashes(c(22), events)).toEqual([])
  })
})

describe('V0.76 : sources et notes en vrac', () => {
  it('chaque source garde son nom en tête du contenu, reconnu ensuite', () => {
    const p = (kind: PageRead['kind'], media?: PageRead['media']): PageRead => ({ url: 'https://x.fr/a', kind, title: 'T', text: 'contenu', ...(media ? { media } : {}) })
    for (const x of [p('web'), p('maps'), p('youtube', 'video'), p('tiktok', 'video'), p('tiktok', 'post'), p('instagram', 'reel'), p('instagram', 'post')]) expect(pageAsContent(x).match(PAGE_HEAD)?.[1], x.kind).toBe('https://x.fr/a')
    expect(['https://vm.tiktok.com/Z/', 'https://youtu.be/x', 'https://maps.app.goo.gl/x', 'https://www.lemonde.fr/x'].map(sourceName)).toEqual(['TikTok', 'YouTube', 'Google Maps', 'lemonde.fr'])
  })
  it('une note en vrac se distingue d’une liste de courses', () => {
    expect(isRough('idée : un carnet de croquis par ville\nappeler le garage pour les pneus\nest-ce que Camille vient en mars ?\nacheter un câble')).toBe(true)
    expect(isRough('lait\noeufs\npain\nbeurre\nriz')).toBe(false)
    expect(isRough('dîner chez Paul samedi 20h')).toBe(false)
  })
  it('la réponse de la recherche est relue champ par champ', () => {
    expect(parseFound('Voici : {"places":[{"name":"Café Nong","found":true,"address":"12 rue du Lac","url":"javascript:x"},{"found":true},null]}')).toEqual([{ name: 'Café Nong', found: true, address: '12 rue du Lac', hours: undefined }])
    expect(parseFound('rien')).toEqual([])
  })
})

describe('V0.76 : de la capture à la fiche', () => {
  let db: CockpitDB
  type Sent = { url: string; body: { feature?: string; search?: boolean; maxSearch?: number; images?: Array<{ type: string; data: string }>; messages?: Array<{ role: string; content: string }> } }
  const calls: Sent[] = []
  const net = (plan: unknown, more: { page?: unknown; places?: unknown; read?: string; inbound?: Record<string, unknown> } = {}) => {
    calls.length = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Sent['body'] : {}
      calls.push({ url: path, body })
      if (path === '/read') return more.page ? new Response(JSON.stringify(more.page)) : new Response('illisible', { status: 422 })
      if (path === '/ai/read-image') return new Response(JSON.stringify({ text: more.read ?? '' }))
      if (path === '/inbound') return new Response(JSON.stringify(more.inbound ? [more.inbound] : []))
      if (path.startsWith('/inbound/')) return new Response(path.endsWith('/ack') ? 'ok' : btoa('image'))
      if (path === '/ai/chat') return new Response(JSON.stringify({ content: JSON.stringify(body.search ? more.places ?? {} : plan) }))
      return new Response('', { status: 404 })
    }))
  }
  const chat = () => calls.filter((c) => c.url === '/ai/chat')
  const link = async (url: string) => { const id = await A.captureInbox({ kind: 'link', text: url, url }); await runPendingJarvisInbox(id); return (await db.inbox.get(id))! }
  beforeEach(async () => {
    db = new CockpitDB(`fiche-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const product = { confidence: 0.9, fiche: { kind: 'produit', title: 'Chaussures de marche', facts: [{ label: 'Prix', value: '120 €', from: 'lu' }] }, actions: [], choices: [
    { label: 'Envie', actions: [{ type: 'list', name: 'Envies' }, { type: 'listAdd', list: 'NEW', items: [{ text: 'Chaussures de marche', kind: 'product', price: '120 €' }] }] },
    { label: 'À acheter', actions: [{ type: 'task', title: 'Acheter les chaussures de marche' }] },
    { label: 'Vide', actions: [{ type: 'inconnu' }] },
  ] }
  const shop = { url: 'https://boutique.example/x', kind: 'web', title: 'Chaussures', text: 'Chaussures de marche imperméables, 120 €, livraison offerte dès aujourd’hui en France.' }

  it('plusieurs suites se valent : rien n’est fait, tu choisis, et une correction survit à l’aller-retour', async () => {
    net(product, { page: shop })
    let item = await link(shop.url)
    expect(item.status).toBe('new')
    expect(item.aiPlan!.choices!.map((c) => c.label)).toEqual(['Envie', 'À acheter'])
    expect(item.aiPlan!.fiche!.facts).toEqual([{ label: 'Prix', value: '120 €', from: 'lu' }])
    const { amendProposal } = await import('./editable')
    await amendProposal({ inboxId: item.id }, 0, 'name', 'Randonnée')
    await chooseNext(item.id, 1)
    item = (await db.inbox.get(item.id))!
    expect(item.aiPlan!.commands).toHaveLength(1)
    expect(item.aiPlan!.changes![0].action).toBe('Créer une tâche')
    await chooseNext(item.id, 0)
    expect(((await db.inbox.get(item.id))!.aiPlan!.commands[0] as { name: string }).name).toBe('Randonnée')
    await chooseNext(item.id, 1)
    expect((await applyInboxPlan(item.id)).ok).toBe(true)
    expect(await db.tasks.filter((t) => t.title === 'Acheter les chaussures de marche').count()).toBe(1)
    expect(await db.lists.filter((l) => l.name === 'Randonnée').count()).toBe(0)
  })

  const cafe = (info: object) => ({ confidence: 0.95, fiche: { kind: 'lieu', title: 'Café Nong', facts: [{ label: 'Ville', value: 'Annecy', from: 'lu' }] }, actions: [{ type: 'list', name: 'Lieux Annecy' }, { type: 'listAdd', list: 'NEW', items: [{ text: 'Café Nong', kind: 'place', summary: 'Café du lac.', ...info }] }] })
  const reel = { url: 'https://www.instagram.com/reel/C1abcDEF/', kind: 'instagram', media: 'reel', title: 'Reel', text: REEL }

  it('lieu sans horaires : une seule recherche, marquée « web », sans rien de personnel', async () => {
    net(cafe({ address: '12 rue du Lac' }), { page: reel, places: { places: [{ name: 'Café Nong', found: true, address: 'autre adresse', hours: 'mar–dim 8h–15h', url: 'https://cafe.example' }] } })
    const item = await link(reel.url)
    const search = chat().filter((c) => c.body.search)
    expect(search).toHaveLength(1)
    expect(search[0].body.maxSearch).toBe(1)
    expect(search[0].body.messages!.at(-1)!.content).toBe('- Café Nong, 12 rue du Lac (Café du lac.)\nVille ou région : Annecy')
    const add = item.aiPlan!.commands[1] as Extract<Command, { kind: 'listAdd' }>
    expect(add.rich![0].info).toEqual({ address: '12 rue du Lac', hours: 'mar–dim 8h–15h' })
    expect(item.aiPlan!.fiche!.facts.at(-1)).toEqual({ label: 'Horaires', value: 'mar–dim 8h–15h', from: 'web', url: 'https://cafe.example' })
  })
  it('lieu complet : aucune recherche ; lieu introuvable : un doute', async () => {
    net(cafe({ address: '12 rue du Lac', hours: '8h–15h' }), { page: reel })
    await link(reel.url)
    expect(chat().some((c) => c.body.search)).toBe(false)
    net(cafe({}), { page: reel, places: { places: [{ name: 'Café Nong', found: false }] } })
    expect((await link(reel.url)).aiPlan!.doubts).toEqual(['« Café Nong » n’a pas été trouvé sur le web : vérifie son nom.'])
  })

  it('lien refusé : Jarvis demande une capture d’écran, et garde l’entrée même sans action', async () => {
    net({ actions: [], confidence: 0.2, say: 'Une vidéo TikTok, je ne sais pas de quoi elle parle.' })
    const item = await link('https://vm.tiktok.com/ZMabc/')
    expect(item).toMatchObject({ status: 'new', autoTried: true })
    expect(item.aiPlan!.commands).toEqual([])
    expect(item.aiPlan!.doubts).toEqual(['TikTok n’a pas laissé lire ce lien. Envoie une capture d’écran, et je reprends.'])
  })

  it('photo : l’IA qui décide reçoit l’image avec le texte lu', async () => {
    net({ actions: [{ type: 'task', title: 'Appeler le garage' }], confidence: 0.5 }, { read: 'Garage du Lac' })
    const id = await A.captureInbox({ kind: 'photo', blob: new Blob(['image'], { type: 'image/png' }) })
    await runPendingJarvisInbox(id)
    expect(chat()[0].body.images).toEqual([{ type: 'image/png', data: btoa('image') }])
    expect(chat()[0].body.messages!.map((m) => m.content).join('\n')).toContain('Garage du Lac')
    expect(chat()[0].body.messages!.some((m) => m.content.includes('- FICHE (V0.76)'))).toBe(true)
  })

  it('image de la feuille de partage : relevée, montrée à l’IA, gardée, et sa ligne technique disparaît', async () => {
    const key = 'a'.repeat(24)
    net({ actions: [{ type: 'task', title: 'Appeler le garage' }], confidence: 0.5 }, { inbound: { id: key, type: 'image/jpeg', parts: 1, text: 'Garage du Lac' } })
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\nGarage du Lac, 04 50 00 00 00\n\n[image gardée : ${key}]` })
    await runPendingJarvisInbox(id)
    const item = (await db.inbox.get(id))!
    expect(item.text).toBe('Jarvis \n---\nGarage du Lac, 04 50 00 00 00')
    expect(await db.attachments.get(item.attachmentId!)).toMatchObject({ mime: 'image/jpeg' })
    expect(chat()[0].body.images).toHaveLength(1)
    expect(JSON.stringify(chat()[0].body.messages)).not.toContain('image gardée')
    expect(calls.some((c) => c.url === `/inbound/${key}/ack`)).toBe(true)
  })

  it('image déjà partie : le texte lu suffit', async () => {
    net({ actions: [{ type: 'task', title: 'Appeler le garage' }], confidence: 0.5 })
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\nGarage du Lac\n\n[image gardée : ${'b'.repeat(24)}]` })
    await runPendingJarvisInbox(id)
    const item = (await db.inbox.get(id))!
    expect(item.text).not.toContain('image gardée')
    expect(item.aiPlan!.commands).toHaveLength(1)
  })
})
