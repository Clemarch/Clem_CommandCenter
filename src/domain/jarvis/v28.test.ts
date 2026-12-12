import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { applyInboxPlan, runPendingJarvisInbox } from './run'

const NOW = new Date(2026, 11, 12, 10, 0)
const MAPS = 'Plans « 2 lieux » : Baan Kang Wat (Arts and Crafts Store, ouvert 10:00–18:00, Chiang Mai) ; Yook Samai (Thai Cuisine · €, ouvert 10:00–18:00, Chiang Mai)'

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

const thai = {
  confidence: 0.9,
  say: 'Deux adresses à Chiang Mai : un village d’artisans et un restaurant de khao soi.',
  actions: [
    { type: 'list', name: 'recommandations Thaïlande' },
    { type: 'listAdd', list: 'NEW', items: [
      { text: 'Baan Kang Wat', kind: 'place', summary: 'Village d’artisans, ateliers et cafés.', address: 'Chiang Mai', hours: '10:00–18:00' },
      { text: 'Yook Samai', kind: 'place', summary: 'Cuisine thaïe du Nord, petits prix.', price: '€', hours: '10:00–18:00' },
    ] },
    { type: 'task', title: 'Réserver une demi-journée à Baan Kang Wat' },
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
    const sent = fakeAi(thai)
    const id = await A.captureInbox({ kind: 'photo', blob: new Blob(['x'], { type: 'image/png' }) })
    await runPendingJarvisInbox()
    expect(sent.some((u) => u.endsWith('/ai/read-image'))).toBe(true)
    const item = (await db.inbox.get(id))!
    expect(item.status).toBe('new')
    expect(item.aiPlan?.say).toMatch(/Chiang Mai/)
    expect(item.aiPlan?.lines).toEqual([
      'Créer la liste « Recommandations Thaïlande »',
      'Dans la nouvelle liste : Baan Kang Wat, Yook Samai',
      'Tâche : Réserver une demi-journée à Baan Kang Wat',
    ])
    expect(await db.lists.filter((l) => l.name === 'Recommandations Thaïlande').count()).toBe(0)

    // Création de la liste décochée par erreur : elle est faite quand même, puisque l'ajout en dépend
    const r = await applyInboxPlan(id, [1])
    expect(r.ok).toBe(true)
    const list = (await db.lists.filter((l) => l.name === 'Recommandations Thaïlande').first())!
    const items = await db.listItems.where('listId').equals(list.id).toArray()
    expect(items.map((i) => i.text).sort()).toEqual(['Baan Kang Wat', 'Yook Samai'])
    const bkw = items.find((i) => i.text === 'Baan Kang Wat')!
    expect(bkw.kind).toBe('place')
    expect(bkw.summary).toMatch(/artisans/)
    expect(bkw.info).toEqual({ address: 'Chiang Mai', hours: '10:00–18:00' })
    expect(bkw.attachmentId).toBe(item.attachmentId)
    // La tâche décochée n'est pas créée
    expect(await db.tasks.filter((t) => t.title.startsWith('Réserver une demi-journée')).count()).toBe(0)
    expect((await db.inbox.get(id))!.status).toBe('triaged')
  })

  it('lien seul arrivé par Rappels : lu, résumé et rangé dans une liste existante sur proposition', async () => {
    const url = 'https://maps.app.goo.gl/abc'
    const L = (await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()).length
    const sent = fakeAi({ confidence: 0.9, say: 'Un resto de khao soi à Chiang Mai.', actions: [
      { type: 'listAdd', list: `L${L}`, items: [{ text: 'Khao Soi Mae Sai', kind: 'place', url, summary: 'Le meilleur khao soi du quartier.' }] },
      { type: 'note', title: 'Khao Soi Mae Sai', body: 'Resto repéré pour Chiang Mai.' },
    ] }, { [url]: { title: 'Khao Soi Mae Sai · Google Maps', text: 'Khao Soi Mae Sai, restaurant thaï, Chiang Mai, ouvert 8h–16h. Avis : excellent khao soi, petits prix.' } })
    const id = await A.captureInbox({ kind: 'link', text: url, url, source: 'reminders' })
    await runPendingJarvisInbox()
    expect(sent.some((u) => u.endsWith('/read'))).toBe(true)
    const item = (await db.inbox.get(id))!
    expect(item.status).toBe('new')
    expect(item.aiPlan?.lines).toHaveLength(2)
    const r = await applyInboxPlan(id)
    expect(r.ok).toBe(true)
    const li = (await db.listItems.filter((i) => i.text === 'Khao Soi Mae Sai').first())!
    expect(li.url).toBe(url)
    expect(li.kind).toBe('place')
    expect(await db.notes.filter((n) => n.title === 'Khao Soi Mae Sai').count()).toBe(1)
  })
})
