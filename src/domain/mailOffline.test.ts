import { afterEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { actMail, flushMailQueue, keepRead, queuedIds, readMail, withoutQueued, type MailList, type MailMsg, type MailRead } from './mail'

const msg = (id: string): MailMsg => ({ id, acc: 'b', box: 'Boîte', at: '2026-12-15T08:00:00Z', from: 'A <a@x>', sender: 'a@x', subject: `Objet ${id}`, snippet: '', kind: 'aside', cat: 'personne', seen: false, state: 'new' })
const read = (id: string, html?: string): MailRead => ({ ...msg(id), text: `Texte ${id}`, html })

async function freshDb() {
  const db = new CockpitDB(`mo-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
}
const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))

describe('V0.41 : hors ligne sans faille (e-mails)', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('garde les 40 dernières lectures, sans la version d’origine trop lourde', () => {
    let c = keepRead([], read('1', '<p>ok</p>'))
    c = keepRead(c, read('2', 'x'.repeat(90_000)))
    c = keepRead(c, read('1', '<p>ok</p>'))
    expect(c.map((x) => x.id)).toEqual(['1', '2'])
    expect(c[1].r.html).toBeUndefined()
    for (let i = 0; i < 50; i++) c = keepRead(c, read(`n${i}`))
    expect(c).toHaveLength(40)
  })

  it('relit un e-mail déjà ouvert sans réseau', async () => {
    await freshDb()
    vi.stubGlobal('fetch', vi.fn(() => ok(read('m1'))))
    expect((await readMail('m1')).text).toBe('Texte m1')
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Load failed'))))
    const r = await readMail('m1')
    expect(r.offline).toBe(true)
    expect(r.text).toBe('Texte m1')
    await expect(readMail('m2')).rejects.toThrow(/Hors ligne/)
  })

  it('garde une action faite sans réseau et la rejoue au retour, dans l’ordre', async () => {
    await freshDb()
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Load failed'))))
    expect(await actMail(['m1'], 'spam')).toEqual({ done: [], failed: [], queued: true })
    await actMail(['m2', 'm3'], 'archive')
    expect([...(await queuedIds())]).toEqual(['m1', 'm2', 'm3'])
    const list = { messages: [msg('m1'), msg('m4')] } as unknown as MailList
    expect(withoutQueued(list, await queuedIds()).messages.map((m) => m.id)).toEqual(['m4'])

    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => { const b = JSON.parse(String(init.body)) as { ids: string[]; action: string }; sent.push(b.action); return ok({ done: b.ids, failed: [] }) }))
    const [a, b] = await Promise.all([flushMailQueue(), flushMailQueue()])
    expect(a).toEqual({ sent: 2, failed: 0, left: 0 })
    expect(b).toBe(a)
    expect(sent).toEqual(['spam', 'archive'])
    expect((await queuedIds()).size).toBe(0)
  })

  it('une erreur du serveur n’est pas gardée pour plus tard', async () => {
    await freshDb()
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('', { status: 500 }))))
    await expect(actMail(['m1'], 'trash')).rejects.toThrow('Erreur 500')
    expect((await queuedIds()).size).toBe(0)
  })
})
