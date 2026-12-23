import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { commandState, dedupe, loadReviewData, openReview, runHygiene, tameFixes } from './jarvis/hygiene'
import { summarize } from './jarvis/ai'
import { runJarvis, OPT_YES } from './jarvis/run'
import type { Command, Ctx } from './jarvis/parse'

const NOW = new Date(2026, 11, 23, 10, 0)

describe('V0.57 : santé des données lisible, sans doublon', () => {
  let db: CockpitDB
  let reply: (body: { messages?: Array<{ content: string }> }) => unknown
  const refOf = (body: { messages?: Array<{ content: string }> }, label: string) => {
    const all = (body.messages ?? []).map((m) => m.content).join('\n')
    return new RegExp(`([TNP]\\d+)=${label}`).exec(all)?.[1]
  }
  beforeEach(async () => {
    db = new CockpitDB(`v57h-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
    await db.meta.put({ key: 'syncToken', value: 'k' })
    reply = () => ({ actions: [], confidence: 0.9 })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(JSON.stringify({ content: JSON.stringify(reply(JSON.parse(String(init.body)))) }))))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('« Lier » dit quoi et à quoi ; « Reporter » dit quand', async () => {
    const p = await A.createProject({ name: 'Loisirs' })
    const n = await A.saveNote({ title: 'Dessin du requin', body: 'x' })
    const t = await A.createTask({ title: 'Organiser une soirée sushis' })
    const ctx = { tasks: await db.tasks.toArray(), notes: await db.notes.toArray(), projects: await db.projects.toArray() } as unknown as Ctx
    expect(summarize([{ kind: 'link', a: { type: 'note', id: n.id }, b: { type: 'project', id: p } }], ctx)).toBe('Ranger la note « Dessin du requin » dans Loisirs')
    expect(summarize([{ kind: 'link', a: { type: 'note', id: n.id }, b: { type: 'task', id: t } }], ctx)).toBe('Relier la note « Dessin du requin » à la tâche « Organiser une soirée sushis »')
    expect(summarize([{ kind: 'snooze', taskId: t, to: 'tomorrow' }], ctx)).toBe('Reporter « Organiser une soirée sushis » à demain')
  })

  it('déjà fait, supprimé, en double : reconnus', async () => {
    const p = await A.createProject({ name: 'Loisirs' })
    const n = await A.saveNote({ title: 'Dessin', body: 'x', projectId: p })
    const free = await A.saveNote({ title: 'Libre', body: 'y' })
    const t = await A.createTask({ title: 'Sushis' })
    await A.deleteTask(t)
    const d = await loadReviewData()
    const rangeN: Command = { kind: 'link', a: { type: 'note', id: n.id }, b: { type: 'project', id: p } }
    expect(commandState(rangeN, d)).toBe('done')
    expect(commandState({ kind: 'link', a: { type: 'note', id: free.id }, b: { type: 'project', id: p } }, d)).toBe('todo')
    expect(commandState({ kind: 'snooze', taskId: t, to: 'tomorrow' }, d)).toBe('gone')
    expect(commandState({ kind: 'project', name: 'loisirs' }, d)).toBe('done')
    expect(dedupe([rangeN, { ...rangeN }])).toHaveLength(1)
    // Relier deux objets n'est pas de l'hygiène
    expect(tameFixes([{ kind: 'link', a: { type: 'note', id: n.id }, b: { type: 'task', id: 'x' } }, rangeN], [], NOW)).toEqual([rangeN])
  })

  it('valider après coup n’applique pas deux fois ce qui est déjà fait', async () => {
    const p = await A.createProject({ name: 'Loisirs' })
    const a = await A.saveNote({ title: 'Dessin du requin', body: 'Le dessin du requin en quelques traits' })
    const b = await A.saveNote({ title: 'Safari iOS', body: 'Trois réglages Safari' })
    reply = (body) => ({ confidence: 0.9, actions: [
      { type: 'link', from: refOf(body, 'Dessin du requin'), to: refOf(body, 'Loisirs') },
      { type: 'link', from: refOf(body, 'Dessin du requin'), to: refOf(body, 'Loisirs') },
      { type: 'link', from: refOf(body, 'Safari iOS'), to: refOf(body, 'Loisirs') },
    ] })
    const h = await runHygiene({ now: NOW, autonomy: 'balanced' })
    // Le doublon est retiré à la source
    expect(h.proposed).toBe(2)
    const open = (await openReview())!
    expect(open.lines[0]).toBe('Ranger la note « Dessin du requin » dans Loisirs')
    // Entre-temps, une note est rangée à la main
    await A.setNoteMeta(a.id, { projectId: p })
    const r = await runJarvis(OPT_YES, { answer: open.journalId, keepIfMissed: false })
    expect(r.message).toMatch(/1 déjà fait/)
    expect((await db.notes.get(b.id))!.projectId).toBe(p)
  })
})
