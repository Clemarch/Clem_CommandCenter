import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import * as A from '../actions'
import { amendProposal, lineCtx, partsOf, withSlot, type Slot } from './editable'
import { addJournal, getJournal } from './journal'
import { OPT_YES, OPT_NO, getLessons, runJarvis } from './run'
import type { Command, Ctx } from './parse'

const NOW = new Date(2026, 11, 27, 10, 0)
const text = (c: Command, ctx: Ctx, all?: Command[]) => partsOf(c, ctx, all).map((p) => (typeof p === 'string' ? p : `[${p.label}]`)).join('')

describe('V0.75 : corriger une proposition en touchant ses objets', () => {
  let db: CockpitDB
  let app: string, voyage: string, note: string, task: string
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    db = new CockpitDB(`edit-${Math.random()}`)
    A.useDb(db)
    app = await A.createProject({ name: 'Cockpit App' })
    voyage = await A.createProject({ name: 'Voyage' })
    note = (await A.saveNote({ title: 'Plugins', body: 'cinq plugins' })).id
    task = await A.createTask({ title: 'Installer les plugins' })
  })
  afterEach(() => vi.useRealTimers())

  const propose = async (commands: Command[], review?: string[], summary = review?.join(' + ') ?? '') => addJournal({
    id: 'j1', at: NOW.toISOString(), said: 'range', kind: 'command', ok: false, ai: true, reply: review ? `Je propose ${review.length} changements :\n${review.map((l) => `• ${l}`).join('\n')}` : `Je propose : ${summary}.`,
    clarify: { question: 'J’applique ?', options: [OPT_YES, OPT_NO], ...(review ? { review } : {}) }, pending: [{ summary, commands }],
  } as never)

  it('une phrase et ses objets', async () => {
    const ctx = await lineCtx()
    expect(text({ kind: 'noteEdit', noteId: note, projectId: app }, ctx)).toBe('Note [Plugins] rangée dans [Cockpit App]')
    expect(text({ kind: 'snooze', taskId: task, to: 'later' }, ctx)).toBe('Reporter [Installer les plugins] [de quelques jours]')
    expect(text({ kind: 'task', title: 'Payer', tags: [] }, ctx)).toBe('Tâche : [Payer] [＋ projet] [＋ date]')
    const plan: Command[] = [{ kind: 'project', name: 'Dessin' }, { kind: 'task', title: 'Croquis', tags: [], newProject: true }]
    expect(text(plan[1], ctx, plan)).toBe('Tâche : [Croquis] dans [Dessin (nouveau)] [＋ date]')
    // Une action sans objet corrigeable garde sa phrase
    expect(partsOf({ kind: 'tidy' }, ctx)).toEqual(['Ranger les doublons'])
  })

  it('chaque case change sa valeur et rien d’autre', () => {
    expect(withSlot({ kind: 'edit', taskId: 't', patch: { projectId: 'a', importance: 1 } }, 'projectId', 'b')).toEqual({ kind: 'edit', taskId: 't', patch: { projectId: 'b', importance: 1 } })
    expect(withSlot({ kind: 'task', title: 'x', tags: [], newProject: true, dueAt: 'd' }, 'projectId', 'b')).toEqual({ kind: 'task', title: 'x', tags: [], projectId: 'b', dueAt: 'd' })
    expect(withSlot({ kind: 'task', title: 'x', tags: [], dueAt: 'd' }, 'dueAt', null)).toEqual({ kind: 'task', title: 'x', tags: [] })
    expect(withSlot({ kind: 'listAdd', listId: 'l', items: ['a', 'b'] }, 'item:1', 'c')).toMatchObject({ items: ['a', 'c'] })
    // La fin d'un événement suit son début ; un titre vidé par erreur est ignoré
    expect(withSlot({ kind: 'event', title: 'x', start: '2026-12-28T02:00:00.000Z', end: '2026-12-28T03:00:00.000Z' }, 'start', '2026-12-29T05:00:00.000Z')).toMatchObject({ end: '2026-12-29T06:00:00.000Z' })
    expect(withSlot({ kind: 'note', title: 'x', body: '', tags: [] }, 'title', '  ')).toMatchObject({ title: 'x' })
  })

  it('toutes les cases d’une action savent être changées', async () => {
    const ctx = await lineCtx()
    const all: Command[] = [
      { kind: 'edit', taskId: task, patch: { title: 'a', projectId: app, dueAt: NOW.toISOString(), importance: 2, urgency: 1 } }, { kind: 'link', a: { type: 'note', id: note }, b: { type: 'project', id: app } },
      { kind: 'moveNote', noteId: note, projectId: app }, { kind: 'toList', taskId: task, listId: 'l' }, { kind: 'depend', taskId: task, on: 'x' }, { kind: 'delete', target: { type: 'task', id: task } }, { kind: 'increment', resolutionId: 'r', n: 1 },
      { kind: 'list', name: 'Courses', projectId: app }, { kind: 'complete', taskId: 'z' },
    ]
    for (const c of all) for (const s of partsOf(c, ctx).filter((p): p is Slot => typeof p !== 'string')) {
      const v = s.type === 'importance' || s.type === 'urgency' ? '0' : s.key === 'n' ? '3' : 'nouveau'
      const after = partsOf(withSlot(c, s.key, v), ctx).filter((p): p is Slot => typeof p !== 'string').find((p) => p.key === s.key)
      expect(after?.value, `${c.kind}.${s.key}`).toBe(v)
    }
  })

  it('dans la conversation : le projet corrigé est celui appliqué, et Jarvis retient la leçon', async () => {
    await propose([{ kind: 'noteEdit', noteId: note, projectId: app }, { kind: 'snooze', taskId: task, to: 'later' }], ['Note « Plugins » rangée dans Cockpit App', 'Reporter « Installer les plugins » de quelques jours'])
    await amendProposal({ journalId: 'j1' }, 0, 'projectId', voyage)
    const e = (await getJournal()).find((x) => x.id === 'j1')!
    expect(e.clarify!.review![0]).toBe('Note « Plugins » rangée dans Voyage')
    expect(e.reply).toContain('• Note « Plugins » rangée dans Voyage')
    expect((await getLessons())[0]).toMatchObject({ said: 'Plugins', right: 'Note « Plugins » rangée dans Voyage' })
    await runJarvis(OPT_YES, { answer: 'j1', keepIfMissed: false, pick: [0] })
    expect((await db.notes.get(note))!.projectId).toBe(voyage)
  })

  it('une seule action : la phrase et le plan suivent', async () => {
    await propose([{ kind: 'task', title: 'Payer', tags: [] }], undefined, 'Tâche : Payer')
    await amendProposal({ journalId: 'j1' }, 0, 'title', 'Payer le loyer')
    await amendProposal({ journalId: 'j1' }, 0, 'projectId', voyage)
    const e = (await getJournal()).find((x) => x.id === 'j1')!
    expect(e.reply).toBe('Je propose : Tâche : Payer le loyer.')
    await runJarvis(OPT_YES, { answer: 'j1', keepIfMissed: false })
    expect(await db.tasks.filter((t) => t.title === 'Payer le loyer').first()).toMatchObject({ projectId: voyage })
  })

  it('le projet à créer disparaît quand plus rien n’y va', async () => {
    await propose([{ kind: 'project', name: 'Dessin' }, { kind: 'task', title: 'Croquis', tags: [], newProject: true }, { kind: 'complete', taskId: task }], ['Projet : Dessin', 'Tâche : Croquis', 'Fait : Installer les plugins'])
    await amendProposal({ journalId: 'j1' }, 1, 'projectId', app)
    const e = (await getJournal()).find((x) => x.id === 'j1')!
    expect(e.clarify!.review).toEqual(['Tâche : Croquis', 'Fait : Installer les plugins'])
    expect(e.reply).toContain('Je propose 2 changements')
    expect((e.pending![0].commands as Command[]).map((c) => c.kind)).toEqual(['task', 'complete'])
  })

  it('dans l’Inbox : la proposition gardée est corrigée aussi', async () => {
    const id = await A.captureInbox({ kind: 'text', text: 'payer' })
    await db.inbox.update(id, { aiPlan: { commands: [{ kind: 'task', title: 'Payer', tags: [], projectId: app }], lines: ['Tâche : Payer'], summary: 'Tâche : Payer', confidence: 0.5 } as never })
    await amendProposal({ inboxId: id }, 0, 'title', 'Payer le dentiste')
    const plan = (await db.inbox.get(id))!.aiPlan!
    expect(plan.commands[0]).toMatchObject({ title: 'Payer le dentiste', projectId: app })
    expect(plan.changes![0].subject).toBe('Payer le dentiste')
  })
})
