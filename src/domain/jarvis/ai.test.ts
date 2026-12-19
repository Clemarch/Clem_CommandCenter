import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { buildContext, buildMessages, dateOf, looksMulti, parseAiReply } from './ai'
import { buildCtx, runJarvis, runPendingJarvisInbox, applyInboxPlan, cachedAiBriefing } from './run'

const NOW = new Date(2026, 11, 6, 17, 0)

describe('Jarvis IA : validation de la réponse', () => {
  const ctx = {
    lists: [{ id: 'list-courses', name: 'Courses', slug: 'courses' }],
    listItems: [{ id: 'item-lait', listId: 'list-courses', text: 'Lait' }],
    resolutions: [{ id: 'res-sport', name: 'Sport', slug: 'sport', description: '' }],
    projects: [{ id: 'proj-1', name: 'Déménagement' }],
    tasks: [{ id: 'task-1', title: 'Appeler le plombier', kind: 'task' as const }],
  }
  const { refs, text } = buildContext(ctx)

  it('contexte compact avec identifiants courts, sans notes', () => {
    expect(text).toContain('L1=Courses')
    expect(text).toContain('T1=Appeler le plombier')
    const { messages } = buildMessages('truc', ctx, NOW)
    expect(messages[1].content).toContain('2026-12-06T17:00 (dimanche)')
  })

  it('hésitation : la seconde lecture est gardée à côté de la première', () => {
    const plan = parseAiReply(JSON.stringify({
      confidence: 0.55, actions: [{ type: 'snooze', task: 'T1', to: 'later' }],
      alt: { confidence: 0.4, actions: [{ type: 'delete', task: 'T1' }] },
    }), refs, NOW, ctx)
    expect(plan.commands[0].kind).toBe('snooze')
    expect(plan.alt?.commands[0]).toMatchObject({ kind: 'delete' })
    // Sûre d'elle : pas de seconde lecture
    const sure = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [{ type: 'complete', task: 'T1' }], alt: { actions: [{ type: 'delete', task: 'T1' }] } }), refs, NOW, ctx)
    expect(sure.alt).toBeUndefined()
  })

  it('plusieurs actions, identifiants traduits, dates locales', () => {
    const plan = parseAiReply(JSON.stringify({
      confidence: 0.9,
      actions: [
        { type: 'listAdd', list: 'L1', items: ['pain', 'beurre'] },
        { type: 'task', title: 'appeler maman', due: '2026-12-07T09:00', importance: 2, project: 'P1', followUpMin: 5, alarm: true },
        { type: 'complete', task: 'T1' },
        { type: 'increment', resolution: 'R1', n: 2 },
        { type: 'listCheck', item: 'I1' },
      ],
    }), refs, NOW, ctx)
    expect(plan.confidence).toBe(0.9)
    expect(plan.commands.map((c) => c.kind)).toEqual(['listAdd', 'task', 'complete', 'increment', 'listCheck'])
    const task = plan.commands[1] as Extract<typeof plan.commands[number], { kind: 'task' }>
    expect(task.title).toBe('Appeler maman')
    expect(task.projectId).toBe('proj-1')
    expect(new Date(task.dueAt!).getHours()).toBe(9)
    expect(task.followUpMin).toBe(5)
    expect(task.alarm).toBe(true)
    expect(plan.summary).toContain('Courses : pain, beurre')
    expect(plan.summary).toContain('Fait : Appeler le plombier')
  })

  it('identifiant inventé : action écartée et confiance plafonnée', () => {
    const plan = parseAiReply('voici : {"actions":[{"type":"complete","task":"T9"},{"type":"listAdd","list":"R1","items":["x"]},{"type":"task","title":"Ok"}],"confidence":0.95}', refs, NOW)
    expect(plan.commands).toHaveLength(1)
    expect(plan.dropped).toBe(2)
    expect(plan.confidence).toBe(0.5)
  })

  it('réponse illisible ou dates absurdes', () => {
    expect(parseAiReply('pas du json', refs, NOW).commands).toEqual([])
    expect(dateOf('2026-02-30T10:00', NOW)).toBeUndefined()
    expect(dateOf('1999-01-01', NOW)).toBeUndefined()
    expect(dateOf('demain', NOW)).toBeUndefined()
  })

  it('repère les phrases à plusieurs demandes', () => {
    expect(looksMulti('ajoute du pain aux courses et rappelle moi d’appeler maman demain')).toBe(true)
    expect(looksMulti("ajoute du pain aux courses et j'ai fait du sport")).toBe(true)
    expect(looksMulti('ajoute du lait et des œufs aux courses')).toBe(false)
  })
})

describe('Jarvis IA : dans l’app', () => {
  let db: CockpitDB
  let reply: unknown
  let calls: Array<{ url: string; body: unknown }>
  beforeEach(async () => {
    db = new CockpitDB(`ai-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
    await db.meta.put({ key: 'syncToken', value: 'k' })
    calls = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
      if (url.endsWith('/ai/read-image')) return new Response(JSON.stringify({ text: '# Colis disponible\nVotre colis Zalando vous attend au Relais Tabac jusqu’au 20/12.\n## Repères\n- Horaires : lun-sam 9h-19h' }), { status: 200 })
      if (url.endsWith('/ai/transcribe')) return new Response(JSON.stringify({ text: 'ajoute du pain aux courses' }), { status: 200 })
      if (reply instanceof Response) return reply
      return new Response(JSON.stringify({ content: JSON.stringify(reply) }), { status: 200 })
    }))
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  const courses = async () => (await db.lists.where('slug').equals('courses').first())!

  it('phrase locale claire : pas d’appel réseau', async () => {
    const r = await runJarvis('ajoute du lait aux courses')
    expect(r.ok).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('plusieurs demandes : exécutées ensemble, un seul Annuler', async () => {
    const ctx = await buildCtx()
    const L = ctx.lists.findIndex((l) => l.slug === 'courses') + 1
    reply = { confidence: 0.9, actions: [{ type: 'listAdd', list: `L${L}`, items: ['pain'] }, { type: 'task', title: 'Appeler maman', due: '2026-12-07T09:00' }] }
    const r = await runJarvis('ajoute du pain aux courses et rappelle moi d’appeler maman demain')
    expect(r.ok).toBe(true)
    expect(r.ai).toBe(true)
    expect(r.message).toMatch(/^Jarvis IA · 2 actions/)
    expect(await db.tasks.count()).toBe(1)
    expect(await db.listItems.where('listId').equals((await courses()).id).count()).toBe(1)
    const sent = calls[0].body as { messages: Array<{ content: string }> }
    expect(sent.messages[1].content).toContain('Courses')
    await r.undo!()
    expect(await db.tasks.count()).toBe(0)
    expect(await db.listItems.count()).toBe(0)
  })

  it('pas sûre : propose, garde dans l’Inbox, « Appliquer » exécute', async () => {
    reply = { confidence: 0.4, actions: [{ type: 'task', title: 'Prendre rendez-vous chez le dentiste' }] }
    const r = await runJarvis('le truc des dents là', { fallback: 'task' })
    expect(r.ok).toBe(false)
    expect(r.apply).toBeTypeOf('function')
    expect(await db.tasks.count()).toBe(0)
    const [item] = await db.inbox.toArray()
    expect(item.aiPlan?.summary).toBe('Tâche : Prendre rendez-vous chez le dentiste')
    const done = await r.apply!()
    expect(done.ok).toBe(true)
    expect(await db.tasks.count()).toBe(1)
    expect((await db.inbox.get(item.id))!.status).toBe('triaged')
  })

  it('IA non configurée côté Worker : repli local, puis pause', async () => {
    reply = new Response('IA non configurée', { status: 503 })
    const r = await runJarvis('le truc des dents là', { fallback: 'task' })
    expect(r.message).toMatch(/^Tâche créée/)
    expect((await db.meta.get('aiPausedUntil'))?.value).toBeTruthy()
    await runJarvis('autre chose floue', { fallback: 'task' })
    expect(calls).toHaveLength(1)
  })

  it('hors ligne : capture gardée et réessayée plus tard', async () => {
    reply = undefined
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await A.captureInbox({ kind: 'text', text: 'le truc des dents là', source: 'reminders' })
    expect(await runPendingJarvisInbox()).toEqual([])
    expect((await db.inbox.toArray())[0].autoTried).toBeFalsy()
  })

  it('mémo vocal : transcrit puis rangé', async () => {
    const ctx = await buildCtx()
    const L = ctx.lists.findIndex((l) => l.slug === 'courses') + 1
    reply = { confidence: 0.9, actions: [{ type: 'listAdd', list: `L${L}`, items: ['pain'] }] }
    const id = await A.captureInbox({ kind: 'audio', blob: new Blob(['x'], { type: 'audio/mp4' }) })
    const [r] = await runPendingJarvisInbox()
    // « ajoute du pain aux courses » est compris localement après transcription
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/^Rangé · Ajouté à Courses/)
    const item = (await db.inbox.get(id))!
    expect(item.text).toBe('ajoute du pain aux courses')
    expect(item.status).toBe('triaged')
  })

  it('capture Rappels incertaine : proposition dans l’Inbox', async () => {
    reply = { confidence: 0.5, actions: [{ type: 'note', title: 'Idée', body: 'appli de recettes' }] }
    const id = await A.captureInbox({ kind: 'text', text: 'idée appli de recettes', source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toMatch(/^À valider dans l’Inbox : Note : Idée/)
    expect((await db.inbox.get(id))!.status).toBe('new')
    const ok = await applyInboxPlan(id)
    expect(ok.ok).toBe(true)
    expect(await db.notes.count()).toBe(1)
    await ok.undo!()
    expect(await db.notes.count()).toBe(0)
    expect((await db.inbox.get(id))!.status).toBe('new')
  })

  it('V0.26 tri Inbox : colis sûr mais doute (horaires absents) = gardé avec l’alerte, jamais appliqué en silence', async () => {
    reply = { confidence: 0.95, warning: 'Aucune commande Zalando récente : possible hameçonnage.', actions: [{ type: 'pickup', what: 'le colis', place: 'Relais Tabac' }] }
    const id = await A.captureInbox({ kind: 'text', text: 'Votre colis vous attend au Relais Tabac, cliquez ici pour payer 1,99 €', source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toMatch(/^⚠️ À valider dans l’Inbox : Tâche : Retirer le colis \(Relais Tabac\)/)
    expect(r.message).toContain('hameçonnage')
    expect(await db.tasks.count()).toBe(0)
    const item = (await db.inbox.get(id))!
    expect(item.aiPlan?.warning).toContain('hameçonnage')
    expect(item.aiPlan?.doubts?.[0]).toMatch(/Horaires de Relais Tabac absents/)
  })

  it('V0.26 capture d’écran dans l’Inbox : lue, puis colis rangé en tâche de retrait calée sur les horaires', async () => {
    // Heure fixe : un mercredi matin, le relais est ouvert avant la limite du 20/12 (sinon le test dépend de l'heure où il tourne)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0))
    reply = { confidence: 0.9, actions: [{ type: 'pickup', what: 'le colis Zalando', place: 'Relais Tabac', hours: [{ days: [1, 2, 3, 4, 5, 6], open: '09:00', close: '19:00' }], until: '2026-12-20' }] }
    const id = await A.captureInbox({ kind: 'photo', blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }) })
    const [r] = await runPendingJarvisInbox()
    expect(r.ok).toBe(true)
    const [t] = await db.tasks.toArray()
    expect(t.title).toBe('Retirer le colis Zalando (Relais Tabac)')
    expect(t.details).toContain('lun-sam 09:00-19:00')
    const shared = calls.find((c) => c.url.endsWith('/ai/chat'))!.body as { messages: Array<{ content: string }> }
    expect(shared.messages[1].content).toContain('Relais Tabac jusqu’au 20/12')
    expect((await db.inbox.get(id))!.status).toBe('triaged')
  })

  it('V0.27 e-mail relevé : la situation est confiée à l’IA (jamais une tâche « Trier cet e-mail »), une simple info sort de l’Inbox', async () => {
    // Heure fixe : un mercredi matin, le relais est ouvert avant la limite du 20/12 (sinon le test dépend de l'heure où il tourne)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0))
    reply = { confidence: 0.9, actions: [{ type: 'pickup', what: 'le colis Zalando', place: 'Relais Tabac', hours: [{ days: [1, 2, 3, 4, 5, 6], open: '09:00', close: '19:00' }], until: '2026-12-20' }] }
    await A.captureInbox({ kind: 'text', text: 'Jarvis trie cet e-mail\n---\nE-mail reçu\nDe : Mondial Relay\nObjet : Votre colis vous attend\n\nVotre colis est au Relais Tabac.' })
    const [r] = await runPendingJarvisInbox()
    expect(r.ok).toBe(true)
    expect((await db.tasks.toArray()).map((t) => t.title)).toEqual(['Retirer le colis Zalando (Relais Tabac)'])
    reply = { confidence: 0.9, actions: [], say: 'Ta commande est expédiée, rien à faire.' }
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis trie cet e-mail\n---\nE-mail reçu\nObjet : Commande expédiée\n\nVotre commande est en route.' })
    const [r2] = await runPendingJarvisInbox()
    expect(r2.message).toBe('E-mail · Ta commande est expédiée, rien à faire.')
    expect((await db.inbox.get(id))!.status).toBe('triaged')
    expect(await db.notes.count()).toBe(0)
  })

  it('briefing IA : mêmes faits → même texte ; faits changés → texte local (null) jusqu’au prochain appel, sans IA → null', async () => {
    reply = new Response(JSON.stringify({ content: '« Trois choses comptent, commence par les impôts. »' }), { status: 200 })
    const t1 = await cachedAiBriefing('Focus : Impôts', 'morning', '2026-12-07')
    expect(t1).toBe('Trois choses comptent, commence par les impôts.')
    expect(await cachedAiBriefing('Focus : Impôts', 'morning', '2026-12-07')).toBe(t1)
    // Une tâche supprimée change les faits : plus l'ancien texte, le résumé local prend le relais
    expect(await cachedAiBriefing('Focus : autre', 'morning', '2026-12-07')).toBeNull()
    expect(calls).toHaveLength(1)
    await db.meta.put({ key: 'aiEnabled', value: false })
    expect(await cachedAiBriefing('x', 'evening', '2026-12-07')).toBeNull()
  })

  it('tout reporter à demain : un seul Annuler', async () => {
    const a = await A.createTask({ title: 'A', dueAt: new Date().toISOString() })
    const b = await A.createTask({ title: 'B', dueAt: new Date().toISOString() })
    const r = await A.snoozeMany([a, b])
    expect(r.count).toBe(2)
    expect((await db.tasks.get(a))!.snoozeCount).toBe(1)
    await r.undo()
    expect((await db.tasks.get(a))!.snoozeCount).toBe(0)
    expect((await db.tasks.get(b))!.snoozeCount).toBe(0)
  })
})
