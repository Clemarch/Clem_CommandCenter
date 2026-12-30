import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runJarvis, shortReply, OPT_YES } from './run'
import { getJournal } from './journal'

const NOW = new Date(2026, 11, 8, 10, 0)

describe('V0.23 : « ok » répond à Jarvis, ne crée jamais de tâche', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v23-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  /** IA simulée : propose (confiance 0,5) de modifier deux tâches, retrouvées par leur titre dans le contexte. */
  const proposing = async () => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls++
      const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> }
      const all = body.messages.map((m) => m.content).join('\n')
      const ref = (title: string) => all.match(new RegExp(`(T\\d+)=${title}`))?.[1]
      return new Response(JSON.stringify({ content: JSON.stringify({ confidence: 0.5, actions: [
        { type: 'edit', task: ref('Diaporama Oslo'), importance: 3 },
        { type: 'edit', task: ref('Télécharger la vidéo'), project: 'P1', title: 'Télécharger la vidéo finale' },
      ] }) }), { status: 200 })
    }))
    return () => calls
  }

  it('reconnaît les réponses courtes', () => {
    for (const t of ['ok', 'OK !', 'oui', 'Ouais', 'vas-y', 'go', 'd’accord', 'ok vas-y', 'c’est bon', 'parfait', 'Jarvis, ok', '👍']) expect(shortReply(t), t).toBe('yes')
    for (const t of ['non', 'laisse tomber', 'Non.', 'non merci']) expect(shortReply(t), t).toBe('no')
    for (const t of ['merci', 'Merci beaucoup', 'top', 'super']) expect(shortReply(t), t).toBe('thanks')
    expect(shortReply('la 2')).toBe(2)
    expect(shortReply('la première')).toBe(1)
    for (const t of ['ok pour demain 9h appeler Paul', 'oui mais déplace-la à lundi', 'appeler le plombier', 'okra', 'annule', 'stop']) expect(shortReply(t), t).toBeNull()
  })

  it('« ok » sans rien en attente : aucune tâche, une réponse polie', async () => {
    const before = await db.tasks.count()
    const r = await runJarvis('ok', { fallback: 'task', now: NOW })
    expect(r.ok).toBe(true)
    expect(await db.tasks.count()).toBe(before)
    expect((await runJarvis('merci', { fallback: 'task', now: NOW })).message).toMatch(/plaisir/)
    expect(await db.tasks.count()).toBe(before)
  })

  it('proposition lisible, puis « ok » l’applique (une seule fois) et reste annulable', async () => {
    const diaporama = await A.createTask({ title: 'Diaporama Oslo' })
    const dl = await A.createTask({ title: 'Télécharger la vidéo' })
    const calls = await proposing()
    const p = await runJarvis('range mes tâches et donne-leur une importance', { fallback: 'task', now: NOW })
    expect(p.ok).toBe(false)
    expect(p.message).toMatch(/je propose 2 changements :\n• « Diaporama Oslo » : importance critique\n• « Télécharger la vidéo » : titre → « Télécharger la vidéo finale »/)
    expect((await getJournal()).at(-1)?.clarify?.options).toEqual([OPT_YES, 'Non'])
    const n = calls()
    const before = await db.tasks.count()
    const r = await runJarvis('ok', { fallback: 'task', now: NOW })
    expect(calls()).toBe(n) // pas de nouvel appel à l'IA
    expect(await db.tasks.count()).toBe(before) // pas de tâche « Ok »
    expect(r.ok).toBe(true)
    expect((await db.tasks.get(diaporama))?.importance).toBe(3)
    expect((await db.tasks.get(dl))?.title).toBe('Télécharger la vidéo finale')
    const j = await getJournal()
    expect(j.at(-2)?.clarify?.answered).toBe(OPT_YES)
    expect(j.at(-1)).toMatchObject({ said: 'ok', ok: true })
    // un second « ok » ne rejoue rien
    expect((await runJarvis('ok', { fallback: 'task', now: NOW })).message).toMatch(/rien en attente/)
    await r.undo!()
    expect((await db.tasks.get(dl))?.title).toBe('Télécharger la vidéo')
  })

  it('« non » écarte la proposition ; le bouton de la conversation suit le même chemin', async () => {
    const diaporama = await A.createTask({ title: 'Diaporama Oslo' })
    await A.createTask({ title: 'Télécharger la vidéo' })
    await proposing()
    await runJarvis('donne une importance à mes tâches', { fallback: 'task', now: NOW })
    const r = await runJarvis('non', { fallback: 'task', now: NOW })
    expect(r.message).toMatch(/je ne change rien/)
    expect((await db.tasks.get(diaporama))?.importance).toBe(0)
    await runJarvis('donne une importance à mes tâches', { fallback: 'task', now: NOW })
    const q = (await getJournal()).at(-1)!
    await runJarvis(OPT_YES, { answer: q.id, now: NOW })
    expect((await db.tasks.get(diaporama))?.importance).toBe(3)
  })
})
