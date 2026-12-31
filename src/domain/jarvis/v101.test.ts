import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { knownEvents } from '../calendar'
import { resetGraphCache } from '../network'
import { buildContext, summarize } from './ai'
import { amendProposal } from './editable'
import { retargetInboxPlan } from './inbox'
import { liveProposal } from './linked'
import type { Command } from './parse'
import { applyInboxPlan, buildCtx, executePlan, inboxPlan } from './run'
import { nameKey } from './sameList'

let db: CockpitDB
let n = 0
const NAME = 'Jeux à tester'
const wait = async (commands: Command[]) => {
  const id = await A.captureInbox({ kind: 'text', text: `Contenu ${++n}` })
  const ctx = await buildCtx()
  const lines = commands.map((c) => summarize([c], ctx))
  await db.inbox.update(id, { autoTried: true, createdAt: `2026-01-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`, aiPlan: inboxPlan({ commands, lines, summary: lines.join(' + '), confidence: 0.6, dropped: 0 }, ctx) })
  return id
}
const into = (item: string, list: Partial<Extract<Command, { kind: 'list' }>> = {}): Command[] => [{ kind: 'list', name: NAME, ...list }, { kind: 'listAdd', listId: '', newList: true, items: [item] }]
const see = async (id: string) => {
  const v = await liveProposal((await db.inbox.get(id))!.aiPlan!, id)
  return { ...v, said: v.shown.map((i) => v.changes[i].action) }
}
const lists = () => db.lists.filter((l) => !l.deletedAt && nameKey(l.name) === nameKey(NAME)).toArray()
const projects = (name: string) => db.projects.filter((p) => !p.deletedAt && p.name === name).toArray()
const items = async (listId: string) => (await db.listItems.filter((i) => i.listId === listId && !i.deletedAt).toArray()).map((i) => i.text).sort()
const cmds = async (id: string) => (await db.inbox.get(id))!.aiPlan!.commands as Command[]

beforeEach(async () => {
  n = 0
  db = new CockpitDB(`v101-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
})

describe('V1.01 : deux propositions pour une même nouvelle liste', () => {
  it('seule la première propose de la créer ; jetée, la suivante prend le relais', async () => {
    const [a, b] = [await wait(into('Un')), await wait(into('Deux', { name: 'Jeu à tester' }))]
    expect((await see(a)).said).toEqual(['Créer la liste « Jeux à tester »', 'Ajouter à la nouvelle liste'])
    const second = await see(b)
    expect(second.said).toEqual(['Ajouter à la nouvelle liste'])
    expect(second.notes).toEqual(['La liste « Jeu à tester » est déjà proposée avec « Un » : elle ne sera créée qu’une fois.'])
    await A.dismissInbox(a)
    expect((await see(b)).said).toHaveLength(2)
  })
  it('acceptée, l’autre s’y rattache ; annulée, elle propose de nouveau la création', async () => {
    const [a, b] = [await wait(into('Un')), await wait(into('Deux'))]
    const r = await applyInboxPlan(a)
    expect((await see(b)).said).toEqual([`Ajouter à ${NAME}`])
    await r.undo!()
    expect((await see(a)).said).toHaveLength(2)
    await A.dismissInbox(a)
    expect((await see(b)).said).toHaveLength(2)
    await applyInboxPlan(b)
    expect(await items((await lists())[0].id)).toEqual(['Deux'])
  })
  it('la seconde acceptée d’abord, sans sa ligne cachée, crée la liste', async () => {
    const [a, b] = [await wait(into('Un')), await wait(into('Deux'))]
    await applyInboxPlan(b, (await see(b)).shown)
    await applyInboxPlan(a, (await see(a)).shown)
    const all = await lists()
    expect(all).toHaveLength(1)
    expect(await items(all[0].id)).toEqual(['Deux', 'Un'])
  })
  it('la liste renommée ou déplacée après coup reste la bonne', async () => {
    const [a, b] = [await wait(into('Un')), await wait(into('Deux'))]
    await applyInboxPlan(a)
    const [l] = await lists()
    await A.renameList(l.id, 'Soirées')
    await A.setListProject(l.id, await A.createProject({ name: 'Finlande' }))
    expect((await see(b)).said).toEqual(['Ajouter à Soirées'])
    await applyInboxPlan(b)
    expect(await lists()).toHaveLength(0)
    expect(await items(l.id)).toEqual(['Deux', 'Un'])
  })
  it('corriger son nom ou son projet corrige aussi les propositions liées', async () => {
    const [a, b] = [await wait(into('Un')), await wait(into('Deux'))]
    await amendProposal({ inboxId: a }, 0, 'name', 'Jeux de Camille')
    expect((await cmds(b))[0]).toMatchObject({ name: 'Jeux de Camille' })
    const p = await A.createProject({ name: 'Maroc' })
    await retargetInboxPlan(a, { newName: 'Soirées jeux' })
    expect((await cmds(b))[0]).toEqual({ kind: 'project', name: 'Soirées jeux' })
    await amendProposal({ inboxId: a }, (await cmds(a)).findIndex((c) => c.kind === 'list'), 'projectId', p)
    expect((await cmds(b)).find((c) => c.kind === 'list')).toMatchObject({ projectId: p })
    expect(await cmds(b)).toHaveLength(2)
    for (const id of [a, b]) await applyInboxPlan(id)
    expect(await db.lists.filter((l) => l.name === 'Jeux de Camille').count()).toBe(1)
  })
  it('une proposition arrivée après la création retrouve la liste si celle-ci est annulée', async () => {
    const a = await wait(into('Un'))
    const r = await applyInboxPlan(a)
    const b = await wait([{ kind: 'listAdd', listId: (await lists())[0].id, items: ['Deux'] }])
    await r.undo!()
    await A.dismissInbox(a)
    expect((await see(b)).said).toEqual(['Ajouter à la nouvelle liste'])
    expect((await applyInboxPlan(b)).ok).toBe(true)
    expect(await items((await lists())[0].id)).toEqual(['Deux'])
  })
  it('deux projets différents gardent chacun leur liste', async () => {
    const [p, q] = [await A.createProject({ name: 'Finlande' }), await A.createProject({ name: 'Maroc' })]
    const [a, b] = [await wait(into('Un', { projectId: p })), await wait(into('Deux', { projectId: q }))]
    expect((await see(b)).said).toHaveLength(2)
    for (const id of [a, b]) await applyInboxPlan(id)
    expect(await lists()).toHaveLength(2)
  })
  it('Jarvis connaît les créations en attente', async () => {
    await wait([{ kind: 'project', name: 'Poterie' }, ...into('Un', { newProject: true })])
    const { text } = buildContext(await buildCtx())
    expect(text).toContain('projet « Poterie » ; liste « Jeux à tester » dans le nouveau projet « Poterie »')
  })
})

describe('V1.01 : les situations voisines', () => {
  it('un nouveau projet partagé, avec sa liste, n’est créé qu’une fois', async () => {
    const plan = (x: string): Command[] => [{ kind: 'project', name: 'Poterie' }, ...into(x, { newProject: true })]
    const [a, b] = [await wait(plan('Un')), await wait(plan('Deux'))]
    expect((await see(b)).said).toEqual(['Ajouter à la nouvelle liste'])
    await applyInboxPlan(a)
    expect((await see(b)).said).toEqual([`Ajouter à ${NAME}`])
    const r = await applyInboxPlan(b)
    expect(await projects('Poterie')).toHaveLength(1)
    expect(await lists()).toHaveLength(1)
    await r.undo!()
    expect(await projects('Poterie')).toHaveLength(1)
    expect(await items((await lists())[0].id)).toEqual(['Un'])
  })
  it('un projet terminé du même nom ne sert pas', async () => {
    const old = await A.createProject({ name: 'Poterie' })
    await A.updateProject(old, { status: 'done' })
    await executePlan({ commands: [{ kind: 'project', name: 'Poterie' }] })
    expect(await projects('Poterie')).toHaveLength(2)
  })
  it('deux notes de même titre : la seconde complète la première, et s’annule seule', async () => {
    const note = (body: string): Command[] => [{ kind: 'note', title: 'Astuces photo', body, tags: [] }]
    const [a, b] = [await wait(note('Régler la lumière.')), await wait(note('Poser le trépied.'))]
    await applyInboxPlan(a)
    expect((await see(b)).said).toEqual(['Compléter la note'])
    const r = await applyInboxPlan(b)
    const all = await db.notes.filter((x) => x.title === 'Astuces photo').toArray()
    expect(all.map((x) => x.body)).toEqual(['Régler la lumière.\n\nPoser le trépied.'])
    await r.undo!()
    expect((await db.notes.get(all[0].id))!.body).toBe('Régler la lumière.')
  })
  it('une note plus ancienne du même titre n’est pas touchée', async () => {
    await A.saveNote({ title: 'Réunion', body: 'Avec Paul' })
    await applyInboxPlan(await wait([{ kind: 'note', title: 'Réunion', body: 'Avec Karim', tags: [] }]))
    expect(await db.notes.filter((x) => x.title === 'Réunion').count()).toBe(2)
  })
  it('le même élément n’est pas ajouté deux fois : il garde les deux liens', async () => {
    const add = (url: string): Command[] => [{ kind: 'list', name: NAME }, { kind: 'listAdd', listId: '', newList: true, items: ['Le Phare'], rich: [{ url, summary: 'Coopératif' }] }]
    const [a, b] = [await wait(add('https://a.example/1')), await wait(add('https://b.example/2'))]
    await applyInboxPlan(a)
    const r = await applyInboxPlan(b)
    expect(r.message).toContain('Déjà dans')
    const [only, ...more] = await db.listItems.filter((i) => i.text === 'Le Phare').toArray()
    expect(more).toEqual([])
    expect(only).toMatchObject({ url: 'https://a.example/1', notes: 'Autre lien : https://b.example/2' })
    await r.undo!()
    expect((await db.listItems.get(only.id))!.notes).toBeUndefined()
  })
  it('le même événement et la même tâche ne sont pas doublés', async () => {
    const start = new Date(Date.now() + 5 * 864e5).toISOString()
    const plan: Command[] = [{ kind: 'event', title: 'Concert au lac', start }, { kind: 'task', title: 'Prendre les places du concert', tags: [] }]
    const [a, b] = [await wait(plan), await wait(plan)]
    await applyInboxPlan(a)
    const r = await applyInboxPlan(b)
    const events = async () => (await knownEvents()).filter((e) => e.title === 'Concert au lac').length
    expect(await events()).toBe(1)
    expect(await db.tasks.filter((t) => !t.deletedAt && t.title === 'Prendre les places du concert').count()).toBe(1)
    await r.undo!()
    expect(await events()).toBe(1)
  })
})
