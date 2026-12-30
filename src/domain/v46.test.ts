import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { titleUntitledNotes } from './notes/autoTitle'
import { isSafeFix, runHygiene, splitFixes, getDismissed, openReview, tameFixes, repairV046, liveHygieneSteps } from './jarvis/hygiene'
import { addJournal } from './jarvis/journal'
import { runJarvis, runPendingJarvisInbox, OPT_NO, OPT_YES } from './jarvis/run'
import { checkData } from './rules/checkups'
import type { Command } from './jarvis/parse'

const NOW = new Date(2026, 11, 19, 10, 0)
const old = new Date(2026, 11, 1, 9, 0).toISOString()

describe('V0.46 : qui fait quoi', () => {
  it('la forme est corrigée seule, le fond attend ton accord', () => {
    const lv: Command = { kind: 'edit', taskId: 't', patch: { importance: 2, urgency: 1 } }
    const title: Command = { kind: 'edit', taskId: 't', patch: { title: 'Court', addDetails: 'le reste' } }
    const move: Command = { kind: 'edit', taskId: 't', patch: { projectId: 'p' } }
    const date: Command = { kind: 'edit', taskId: 't', patch: { dueAt: NOW.toISOString() } }
    const rename: Command = { kind: 'noteEdit', noteId: 'n', title: 'Titre' }
    const file: Command = { kind: 'noteEdit', noteId: 'n', projectId: 'p' }
    const steps: Command = { kind: 'breakdown', taskId: 't', steps: [{ title: 'a' }, { title: 'b' }] }
    const del: Command = { kind: 'delete', target: { type: 'task', id: 't' } }
    expect([lv, title, rename].every(isSafeFix)).toBe(true)
    expect([move, date, file, steps, del].some(isSafeFix)).toBe(false)
    const all = [lv, move, steps, del]
    expect(splitFixes(all, 'balanced')).toEqual({ auto: [lv], review: [move, steps, del] })
    expect(splitFixes(all, 'suggest')).toEqual({ auto: [], review: all })
    // Autonome : tout, sauf les suppressions
    expect(splitFixes(all, 'auto')).toEqual({ auto: [lv, move, steps], review: [del] })
  })
  it('V0.46.2 : urgence selon la date, critique à valider, aucun découpage', () => {
    const in1 = new Date(NOW.getTime() + 864e5).toISOString()
    const in5 = new Date(NOW.getTime() + 5 * 864e5).toISOString()
    const tasks = [{ id: 'a', dueAt: in1 }, { id: 'b', dueAt: in5 }, { id: 'c' }]
    const urg = (id: string): Command => ({ kind: 'edit', taskId: id, patch: { urgency: 3 } })
    const cut = (id: string): Command => ({ kind: 'breakdown', taskId: id, steps: Array.from({ length: 8 }, (_, i) => ({ title: `s${i}` })) })
    const out = tameFixes([urg('a'), urg('b'), urg('c'), cut('a'), cut('b'), cut('c')], tasks, NOW)
    expect(out.slice(0, 3).map((c) => (c as Extract<Command, { kind: 'edit' }>).patch.urgency)).toEqual([3, 2, 1])
    expect(out.filter((c) => c.kind === 'breakdown')).toHaveLength(0)
    // Les grosses tâches et les reports ne partent plus à l'IA pour être découpés
    const big = checkData({ tasks: [{ id: 'g', kind: 'task', title: 'Gros', status: 'active', importance: 2, importanceSource: 'user', urgency: 1, urgencySource: 'user', snoozeCount: 4, durationMin: 240, tags: [], createdAt: old, updatedAt: old }] as never, notes: [], projects: [] }, NOW)
    expect(big.filter((f) => f.id === 'bigTaskNoSteps' || f.id === 'snoozedOften').every((f) => f.fix === 'manual')).toBe(true)
    expect(isSafeFix({ kind: 'edit', taskId: 'a', patch: { importance: 3 } })).toBe(false)
  })
  it('Suivi compte les notes sans titre', () => {
    const note = { id: 'n', title: '', body: 'Idée de cadeau pour Inès', projectId: undefined, tags: [], attachmentIds: [], createdAt: old, updatedAt: old } as never
    const f = checkData({ tasks: [], notes: [note], projects: [] }, NOW).find((x) => x.id === 'noteNoTitle')
    expect(f?.items[0].label).toBe('Idée de cadeau pour Inès')
  })
})

describe('V0.46 : en base', () => {
  let db: CockpitDB
  let calls: Array<{ url: string; body: { feature?: string; messages?: Array<{ content: string }> } }>
  let reply: (body: { feature?: string; messages?: Array<{ content: string }> }) => unknown
  const refOf = (body: { messages?: Array<{ content: string }> }, label: string) => {
    const all = (body.messages ?? []).map((m) => m.content).join('\n')
    return new RegExp(`([TNP]\\d+)=${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(all)?.[1]
  }
  beforeEach(async () => {
    db = new CockpitDB(`v46-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
    await db.meta.put({ key: 'syncToken', value: 'k' })
    calls = []
    reply = () => ({ actions: [], confidence: 0.9 })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      calls.push({ url, body })
      return new Response(JSON.stringify({ content: JSON.stringify(reply(body)) }))
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('les anciennes notes sans titre en reçoivent un (Haiku, ou les mots eux-mêmes), pas celle qu’on écrit', async () => {
    const long = await A.saveNote({ title: '', body: 'Pour le diaporama de Oslo il faudrait filmer Vigeland Park au lever du soleil' })
    const short = await A.saveNote({ title: '', body: 'Code portail' })
    const fresh = await A.saveNote({ title: '', body: 'Une note que je suis en train d’écrire en ce moment' })
    const empty = await A.saveNote({ title: '', body: '' })
    await db.notes.bulkUpdate([long, short, empty].map((n) => ({ key: n.id, changes: { updatedAt: old } })))
    await db.notes.update(fresh.id, { updatedAt: new Date(NOW.getTime() - 30_000).toISOString() })
    reply = (b) => (b.feature === 'titre-note' ? { title: 'Diaporama Oslo : Vigeland Park' } : {})
    const r = await titleUntitledNotes({ now: NOW })
    expect(r.titles.sort()).toEqual(['Code portail', 'Diaporama Oslo : Vigeland Park'])
    expect(calls.filter((c) => c.body.feature === 'titre-note')).toHaveLength(1)
    expect((await db.notes.get(fresh.id))!.title).toBe('')
    expect((await db.notes.get(empty.id))!.title).toBe('')
    await r.undo()
    expect((await db.notes.get(long.id))!.title).toBe('')
  })

  it('sans IA, une longue note attend Haiku (pas de première phrase en titre définitif)', async () => {
    const n = await A.saveNote({ title: '', body: 'Pour le diaporama de Oslo il faudrait filmer Vigeland Park au lever du soleil' })
    await db.notes.update(n.id, { updatedAt: old })
    const r = await titleUntitledNotes({ ep: null, now: NOW })
    expect(r.titles).toEqual([])
    expect((await db.notes.get(n.id))!.title).toBe('')
  })

  it('hygiène : niveaux corrigés seuls, rangement proposé ; refusé, il n’est plus reproposé', async () => {
    const p = await A.createProject({ name: 'Maison' })
    const t = await A.createTask({ title: 'Appeler le plombier' })
    reply = (b) => {
      const T = refOf(b, 'Appeler le plombier')
      const P = refOf(b, 'Maison')
      return { confidence: 0.9, actions: [{ type: 'edit', task: T, importance: 2, urgency: 1 }, { type: 'edit', task: T, project: P }] }
    }
    const h = await runHygiene({ now: NOW, autonomy: 'balanced' })
    expect(calls.find((c) => c.url.endsWith('/ai/chat'))?.body.feature).toBe('hygiene')
    const task = (await db.tasks.get(t))!
    expect(task.importance).toBe(2)
    expect(task.projectId).toBeUndefined()
    expect(h.proposed).toBe(1)
    expect(h.message).toMatch(/Fait seul/)
    const open = await openReview()
    expect(open?.lines[0]).toMatch(/Maison/)
    // « Rien » : pas rangé, et plus reproposé pendant 14 jours
    await runJarvis(OPT_NO, { answer: open!.journalId, keepIfMissed: false })
    expect((await db.tasks.get(t))!.projectId).toBeUndefined()
    expect((await getDismissed(NOW)).has(t)).toBe(true)
    expect(await openReview()).toBeNull()
    calls = []
    await runHygiene({ now: NOW, autonomy: 'balanced' })
    // La tâche écartée n'est plus citée à l'IA (le projet sans prochaine action, lui, reste à traiter)
    const asked = calls.filter((c) => c.url.endsWith('/ai/chat')).map((c) => c.body.messages!.at(-1)!.content)
    expect(asked.every((m) => !/OBJETS CITÉS.*plombier/.test(m))).toBe(true)
    expect(asked.join()).not.toMatch(/range chaque tâche sans projet/)
    void p
  })

  it('hygiène : accepter applique ce qui est coché', async () => {
    await A.createProject({ name: 'Maison' })
    const t = await A.createTask({ title: 'Appeler le plombier', importance: 2, urgency: 1 })
    await db.tasks.update(t, { urgencySource: 'user' })
    reply = (b) => ({ confidence: 0.9, actions: [{ type: 'edit', task: refOf(b, 'Appeler le plombier'), project: refOf(b, 'Maison') }] })
    await runHygiene({ now: NOW, autonomy: 'balanced' })
    const open = await openReview()
    await runJarvis(OPT_YES, { answer: open!.journalId, keepIfMissed: false })
    expect((await db.tasks.get(t))!.projectId).toBeTruthy()
  })

  it('V0.46.2 : découper ne rend plus chaque étape critique', async () => {
    const t = await A.createTask({ title: 'Préparer l’itinéraire du Népal', importance: 2, urgency: 3 })
    const { ids } = await A.breakdownTask(t, [{ title: 'Lister les villes' }, { title: 'Réserver la camionnette' }, { title: 'Comparer les jeeps' }])
    const steps = await Promise.all(ids.map((id) => db.tasks.get(id)))
    expect(steps.map((x) => [x!.importance, x!.urgency, x!.urgencySource])).toEqual([[2, 3, 'rule'], [2, 1, 'rule'], [2, 1, 'rule']])
    // Les étapes ne sont pas signalées « sans importance ni urgence »
    expect(checkData({ tasks: await db.tasks.toArray(), notes: [], projects: [] }, NOW).find((f) => f.id === 'taskNoLevels')?.items.map((i) => i.id) ?? []).not.toContain(ids[1])
  })

  it('V0.46.2 : réparation des étapes critiques et des niveaux estimés trop haut, étapes à retirer sur demande', async () => {
    const parent = await A.createTask({ title: 'Préparer l’itinéraire du Népal', importance: 2, urgency: 3 })
    const ids = await Promise.all(['Lister les villes', 'Réserver la camionnette'].map((title) => A.createTask({ title, importance: 2, urgency: 3 })))
    for (const [i, id] of ids.entries()) await db.tasks.update(id, { parentId: parent, step: i + 1, createdAt: NOW.toISOString() })
    const other = await A.createTask({ title: 'Réserver la jeep' })
    const before = (await db.tasks.get(other))!
    await db.tasks.update(other, { importance: 3, urgency: 3, importanceSource: 'user', urgencySource: 'user' })
    const after = (await db.tasks.get(other))!
    await addJournal({ id: 'h', at: NOW.toISOString(), said: 'Hygiène des données (fait seul)', kind: 'command', reply: '', ok: true, source: 'auto', snapshots: [{ table: 'tasks', id: other, before, after }] })
    const r = await repairV046(NOW)
    expect(r?.message).toMatch(/^Santé des données réparée : 2 étapes remises à un niveau normal .*, 1 importance ou urgence estimée trop haut remise comme avant\. Garder les 2 étapes/)
    expect((await db.tasks.get(ids[0]))!.urgency).toBe(3)
    expect((await db.tasks.get(ids[1]))!.urgency).toBe(1)
    expect((await db.tasks.get(other))!.urgency).toBe(before.urgency)
    expect(await liveHygieneSteps()).toHaveLength(2)
    const rm = await r!.choices![0].apply()
    expect((await db.tasks.get(ids[0]))!.deletedAt).toBeTruthy()
    expect(await liveHygieneSteps()).toHaveLength(0)
    expect((await db.tasks.get(parent))!.deletedAt).toBeUndefined()
    await rm.undo!()
    expect((await db.tasks.get(ids[0]))!.deletedAt).toBeUndefined()
    await r!.undo!()
    expect((await db.tasks.get(ids[1]))!.urgency).toBe(3)
    expect(await repairV046(NOW).then((x) => x?.message ?? null)).not.toBeNull()
  })

  it('un e-mail ne devient jamais une note sans ton accord', async () => {
    reply = () => ({ confidence: 0.95, actions: [{ type: 'note', title: 'Résumé : newsletter Decathlon', body: 'Les soldes commencent demain dans tous les magasins. '.repeat(6) }] })
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis trie cet e-mail\n---\nE-mail reçu\nDe : Decathlon\nObjet : Les soldes\n\nLes soldes commencent demain.' })
    const [r] = await runPendingJarvisInbox()
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^E-mail · à valider dans l’Inbox/)
    expect(await db.notes.count()).toBe(0)
    expect((await db.inbox.get(id))!.aiPlan).toBeTruthy()
  })

  it('V0.65 : une information courte d’un e-mail est dite, sans note ni proposition', async () => {
    reply = () => ({ confidence: 0.95, actions: [{ type: 'note', title: 'Colis', body: 'Expédié ce matin.' }] })
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis trie cet e-mail\n---\nE-mail reçu\nDe : Boutique\nObjet : Votre colis\n\nExpédié ce matin.' })
    const [r] = await runPendingJarvisInbox()
    expect(r).toMatchObject({ ok: true })
    expect(r.message).toContain('Expédié ce matin')
    expect(await db.notes.count()).toBe(0)
    expect((await db.inbox.get(id))!.status).toBe('triaged')
  })
})
