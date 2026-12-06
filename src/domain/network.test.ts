import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { acceptAttach, loadGraph, refreshAiLinks, relatedTo, resetGraphCache } from './network'
import { keyOf, neighbors } from './rules/graph'

describe('réseau : liens de sens par l’IA', () => {
  let db: CockpitDB
  let reply: unknown
  let sent: string
  beforeEach(async () => {
    db = new CockpitDB(`net-${Math.random()}`)
    A.useDb(db)
    resetGraphCache()
    await seed(db)
    await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
    await db.meta.put({ key: 'syncToken', value: 'k' })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent = (JSON.parse(init.body as string) as { messages: Array<{ content: string }> }).messages[1].content
      return new Response(JSON.stringify({ content: JSON.stringify(reply) }), { status: 200 })
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('relie le visa au roadtrip, propose de rattacher, et le réseau en tient compte', async () => {
    const visa = await A.createTask({ title: 'Demander le visa Vietnam' })
    const pid = await A.createProject({ name: 'Roadtrip Asie' })
    await loadGraph()
    expect(neighbors(await loadGraph(), keyOf('task', visa)).map((n) => n.node.id)).not.toContain(pid)
    const ref = (label: string) => sent.split('\n').find((l) => l.includes(label))!.split(' ')[0]
    // Premier appel pour connaître les références envoyées
    reply = { links: [], attach: [] }
    await refreshAiLinks({ force: true })
    reply = { links: [{ a: ref('Demander le visa'), b: ref('Roadtrip'), w: 0.8, why: 'visa pour le voyage' }, { a: 'T99', b: 'P1', w: 1 }], attach: [{ item: ref('Demander le visa'), project: ref('Roadtrip'), why: 'étape du voyage' }] }
    const st = await refreshAiLinks({ force: true })
    expect(st!.links).toHaveLength(1)
    expect(st!.attach).toHaveLength(1)
    const rel = await relatedTo('task', visa)
    expect(rel[0]).toMatchObject({ id: pid, via: 'IA : visa pour le voyage' })
    // Pas de nouvel appel dans la journée
    const n = (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    await refreshAiLinks()
    expect((fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(n)
    const undo = await acceptAttach(keyOf('task', visa), pid)
    expect((await db.tasks.get(visa))!.projectId).toBe(pid)
    expect(((await db.meta.get('aiLinks'))!.value as { attach: unknown[] }).attach).toHaveLength(0)
    await undo()
    expect((await db.tasks.get(visa))!.projectId).toBeUndefined()
  })
})
