import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { applyInboxPlan, runPendingJarvisInbox } from './run'

const NOW = new Date(2026, 11, 12, 10, 0)
const MAPS = 'Plans « 2 lieux » : Iso Puu Piha (Arts and Crafts Store, ouvert 10:00–18:00, Vanha Rauma) ; Ravintola Aino (Finnois Cuisine · €, ouvert 10:00–18:00, Vanha Rauma)'

/** IA simulée : /ai/read-image lit la photo, /read lit les pages, le reste répond avec le plan donné. */
function fakeAi(plan: unknown, pages: Record<string, unknown> = {}) {
  const sent: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push(url)
    if (url.endsWith('/ai/read-image')) return new Response(JSON.stringify({ text: MAPS }), { status: 200 })
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    if (url.endsWith('/read')) {
      const p = pages[String(body.url)]
      return p ? new Response(JSON.stringify(p), { status: 200 }) : new Response('illisible', { status: 422 })
    }
    return new Response(JSON.stringify({ content: JSON.stringify(plan) }), { status: 200 })
  }))
  return sent
}

const finnois = {
  confidence: 0.9,
  say: 'Deux adresses à Vanha Rauma : un village d’artisans et un restaurant de lohi keitto.',
  actions: [
    { type: 'list', name: 'recommandations Finlande' },
    { type: 'listAdd', list: 'NEW', items: [
      { text: 'Iso Puu Piha', kind: 'place', summary: 'Village d’artisans, ateliers et cafés.', address: 'Vanha Rauma', hours: '10:00–18:00' },
      { text: 'Ravintola Aino', kind: 'place', summary: 'Cuisine finnoise du Nord, petits prix.', price: '€', hours: '10:00–18:00' },
    ] },
    { type: 'task', title: 'Réserver une demi-journée à Iso Puu Piha' },
  ],
}

describe('V0.28 : photos lues, listes thématiques riches, plusieurs actions à cocher', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v28-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('capture d’écran dans l’Inbox : lue, puis proposée en plusieurs actions cochées, sans rien faire seule', async () => {
    const sent = fakeAi(finnois)
    const id = await A.captureInbox({ kind: 'photo', blob: new Blob(['x'], { type: 'image/png' }) })
    await runPendingJarvisInbox()
    expect(sent.some((u) => u.endsWith('/ai/read-image'))).toBe(true)
    const item = (await db.inbox.get(id))!
    expect(item.status).toBe('new')
    expect(item.aiPlan?.say).toMatch(/Vanha Rauma/)
    expect(item.aiPlan?.lines).toEqual([
      'Créer la liste « Recommandations Finlande »',
      'Dans la nouvelle liste : Iso Puu Piha, Ravintola Aino',
      'Tâche : Réserver une demi-journée à Iso Puu Piha',
    ])
    expect(await db.lists.filter((l) => l.name === 'Recommandations Finlande').count()).toBe(0)

    // Création de la liste décochée par erreur : elle est faite quand même, puisque l'ajout en dépend
    const r = await applyInboxPlan(id, [1])
    expect(r.ok).toBe(true)
    const list = (await db.lists.filter((l) => l.name === 'Recommandations Finlande').first())!
    const items = await db.listItems.where('listId').equals(list.id).toArray()
    expect(items.map((i) => i.text).sort()).toEqual(['Iso Puu Piha', 'Ravintola Aino'])
    const bkw = items.find((i) => i.text === 'Iso Puu Piha')!
    expect(bkw.kind).toBe('place')
    expect(bkw.summary).toMatch(/artisans/)
    expect(bkw.info).toEqual({ address: 'Vanha Rauma', hours: '10:00–18:00' })
    expect(bkw.attachmentId).toBe(item.attachmentId)
    // La tâche décochée n'est pas créée
    expect(await db.tasks.filter((t) => t.title.startsWith('Réserver une demi-journée')).count()).toBe(0)
    expect((await db.inbox.get(id))!.status).toBe('triaged')
  })

  it('lien seul arrivé par Rappels : lu, résumé et rangé dans une liste existante', async () => {
    const url = 'https://maps.app.goo.gl/abc'
    const L = (await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()).length
    const sent = fakeAi({ confidence: 0.9, say: 'Un resto de lohi keitto à Vanha Rauma.', actions: [
      { type: 'listAdd', list: `L${L}`, items: [{ text: 'Lohi Keitto Iso Anna', kind: 'place', url, summary: 'Le meilleur lohi keitto du quartier.' }] },
      { type: 'note', title: 'Lohi Keitto Iso Anna', body: 'Resto repéré pour Vanha Rauma.' },
    ] }, { [url]: { title: 'Lohi Keitto Iso Anna · Google Maps', text: 'Lohi Keitto Iso Anna, restaurant finnois, Vanha Rauma, ouvert 8h–16h. Avis : excellent lohi keitto, petits prix.' } })
    const id = await A.captureInbox({ kind: 'link', text: url, url, source: 'reminders' })
    await runPendingJarvisInbox()
    expect(sent.some((u) => u.endsWith('/read'))).toBe(true)
    const item = (await db.inbox.get(id))!
    // V0.81 : la note qui répète l'adresse entre dedans ; il reste une action sûre, faite aussitôt avec Annuler
    expect(item.status).toBe('triaged')
    const li = (await db.listItems.filter((i) => i.text === 'Lohi Keitto Iso Anna').first())!
    expect(li.url).toBe(url)
    expect(li.kind).toBe('place')
    expect(li.notes).toBe('Resto repéré pour Vanha Rauma.')
    expect(await db.notes.filter((n) => n.title === 'Lohi Keitto Iso Anna').count()).toBe(0)
  })
})
