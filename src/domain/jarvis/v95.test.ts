import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { replyToInbox } from './reply'
import { runPendingJarvisInbox } from './run'
import { fitsTags } from './tags'

const MAIL = 'Jarvis trie cet e-mail\n---\nE-mail reçu\nDe : Agence <a@agence.example>\nObjet : Dossier incomplet\n\nIl manque votre attestation.'
let db: CockpitDB
let chats: string[]
const net = (plan: unknown) => {
  chats = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname !== '/ai/chat') return new Response('', { status: 404 })
    chats.push(init!.body as string)
    return new Response(JSON.stringify({ content: JSON.stringify(plan) }))
  }))
}
const mail = async (more = {}) => { const id = await A.captureInbox({ kind: 'text', text: MAIL }); await db.inbox.update(id, { autoTried: true, ...more }); return id }
const get = async (id: string) => (await db.inbox.get(id))!
const task = { type: 'task', title: 'Envoyer l’attestation' }
const titles = async () => (await db.tasks.filter((t) => !t.deletedAt).toArray()).map((t) => t.title)

beforeEach(async () => {
  db = new CockpitDB(`v95-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  await A.setMeta('syncUrl', 'https://box.example')
  await A.setMeta('syncToken', 'k')
})
afterEach(() => { vi.unstubAllGlobals() })

describe('V0.95 : dire quoi faire d’un e-mail', () => {
  it('sans proposition : ta phrase est faite tout de suite, et Annuler rend l’e-mail', async () => {
    net({ confidence: 0.9, say: 'Noté.', actions: [task] })
    const id = await mail()
    const r = await replyToInbox(id, 'il faut envoyer l’attestation')
    expect(r.ok).toBe(true)
    expect((await get(id)).status).toBe('triaged')
    expect(await titles()).toContain('Envoyer l\'attestation')
    expect(chats[0]).toContain('Il manque votre attestation')
    await r.undo!()
    expect((await get(id)).status).toBe('new')
    expect(await titles()).not.toContain('Envoyer l\'attestation')
  })

  it('un doute, un rangement ailleurs que le tag, ou une question : montré, rien n’est fait', async () => {
    net({ confidence: 0.9, doubts: ['Pour quel logement ?'], actions: [task] })
    const a = await mail()
    await replyToInbox(a, 'fais-en une tâche')
    expect((await get(a)).status).toBe('new')
    net({ confidence: 0.9, say: 'Noté.', actions: [task] })
    const b = await mail()
    await replyToInbox(b, 'garde la référence', fetch, [{ target: 'note' }])
    expect((await get(b)).status).toBe('new')
    expect((await get(b)).aiPlan?.thread).toEqual([{ said: 'Note : garde la référence', answer: 'Noté.' }])
    const c = await mail()
    await replyToInbox(c, 'je dois faire quoi ?')
    expect((await get(c)).status).toBe('new')
    expect(await titles()).not.toContain('Envoyer l\'attestation')
  })

  it('une suppression tirée de la phrase attend toujours l’accord', async () => {
    const t = await A.createTask({ title: 'Assurer l’appartement' })
    net({ confidence: 0.95, say: 'Retirée.', actions: [{ type: 'delete', task: 'T1' }] })
    const id = await mail()
    await replyToInbox(id, 'c’est réglé, enlève la tâche')
    expect((await get(id)).status).toBe('new')
    expect((await db.tasks.get(t))?.deletedAt).toBeUndefined()
  })

  it('« rien à faire » jette sans IA', async () => {
    net({})
    const id = await mail()
    expect((await replyToInbox(id, 'Rien à faire')).message).toBe('Jeté')
    expect(chats).toHaveLength(0)
  })

  it('l’alerte d’un e-mail sans action reste sur la carte', async () => {
    net({ confidence: 0.5, warning: 'Cet expéditeur demande tes identifiants : méfie-toi.', actions: [] })
    const id = await A.captureInbox({ kind: 'text', text: MAIL })
    const [r] = await runPendingJarvisInbox(id)
    expect(r.message).toContain('demande tes identifiants')
    expect((await get(id)).status).toBe('new')
    expect((await get(id)).aiPlan?.warning).toContain('identifiants')
  })

  it('les tags : la bonne liste, et rien d’oublié', () => {
    const add = { kind: 'listAdd' as const, listId: 'l1', items: ['x'] }
    expect(fitsTags([add], [{ target: 'list', refId: 'l1', name: 'Courses' }])).toBe(true)
    expect(fitsTags([add], [{ target: 'list', refId: 'l2', name: 'Cadeaux' }])).toBe(false)
    expect(fitsTags([add], [{ target: 'list', refId: 'l1' }, { target: 'note' }])).toBe(false)
  })
})
