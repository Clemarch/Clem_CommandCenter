import { beforeEach, describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { findDuplicates, findSituation, refsIn, similarTitles } from './duplicates'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { parseCommand } from '../jarvis/parse'
import { buildCtx, execute, runJarvis } from '../jarvis/run'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
let n = 0
const task = (p: Partial<Task>): Task => ({ id: `t${++n}`, kind: 'task', title: 'x', status: 'active', importance: 0, importanceSource: 'rule', urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(6, 10 + n), updatedAt: at(6, 10), ...p })

describe('doublons', () => {
  it('reconnaît les reformulations et les fautes de frappe', () => {
    expect(similarTitles('Mettre mes lentilles de vue', 'Mette lentilles de vue, rappel 5min après')).toBe(true)
    expect(similarTitles('Mettre lentilles de vue rappel 5min après', 'Mettre mes lentilles de vue')).toBe(true)
    expect(similarTitles('Appeler maman', 'Appeler le plombier')).toBe(false)
    expect(similarTitles('Payer les impôts', 'Payer le loyer')).toBe(false)
  })
  it('groupe par jour d’échéance, garde la première et reprend la relance', () => {
    const tasks = [
      task({ title: 'Mettre mes lentilles de vue', dueAt: at(8, 8, 30) }),
      task({ title: 'Mettre lentilles de vue rappel 5min après', dueAt: at(8, 8, 30) }),
      task({ title: 'Mette lentilles de vue', dueAt: at(8, 8, 25), followUpMin: 5 }),
      task({ title: 'Mettre mes lentilles de vue', dueAt: at(9, 8, 30) }),
      task({ title: 'Supprimer vidéo Osmo', dueAt: at(7, 9) }),
    ]
    const g = findDuplicates(tasks)
    expect(g).toHaveLength(1)
    expect(g[0].keep.title).toBe('Mettre mes lentilles de vue')
    expect(g[0].drop).toHaveLength(2)
    expect(g[0].merged.followUpMin).toBe(5)
  })
})

describe('Jarvis : ranger et modifier', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`dup-${Math.random()}`)
    A.useDb(db)
    await seed(db)
  })

  it('« corrige les rappels » : titres réparés, doublons retirés, un seul Annuler', async () => {
    const a = await A.createTask({ title: 'Mettre mes lentilles de vue', dueAt: at(8, 8, 30) })
    const b = await A.createTask({ title: 'Mettre lentilles de vue rappel 5min après', dueAt: at(8, 8, 30) })
    const c = await A.createTask({ title: 'Supprimer vidéo Osmo, rappel 10 min après', dueAt: at(7, 9) })
    const r = await runJarvis('corrige les rappels')
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/1 doublon retiré, 2 titres corrigés/)
    expect((await db.tasks.get(a))!.followUpMin).toBe(5)
    expect((await db.tasks.get(b))!.deletedAt).toBeTruthy()
    expect((await db.tasks.get(c))!).toMatchObject({ title: 'Supprimer vidéo Osmo', followUpMin: 10 })
    await r.undo!()
    expect((await db.tasks.get(b))!.deletedAt).toBeFalsy()
    expect((await db.tasks.get(c))!.title).toBe('Supprimer vidéo Osmo, rappel 10 min après')
  })

  it('ajoute une relance, une sonnerie, change les niveaux, renomme', async () => {
    const id = await A.createTask({ title: 'Mettre mes lentilles de vue', dueAt: at(8, 8, 30) })
    const ctx = await buildCtx()
    expect(parseCommand('ajoute une relance de 5 min à lentilles', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { followUpMin: 5 } })
    expect(parseCommand('mets une sonnerie sur les lentilles', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { alarm: true } })
    expect(parseCommand('enlève la relance des lentilles', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { followUpMin: null } })
    expect(parseCommand('mets lentilles en important', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { importance: 2 } })
    expect(parseCommand('lentilles c\'est urgent', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { urgency: 2 } })
    expect(parseCommand('renomme lentilles en Mettre les lentilles', ctx)).toEqual({ kind: 'edit', taskId: id, patch: { title: 'Mettre les lentilles' } })
    const r = await execute({ kind: 'edit', taskId: id, patch: { followUpMin: 5, alarm: true } })
    expect(r.message).toBe('Modifié : Mettre mes lentilles de vue · relance +5 min, sonnerie')
    expect((await db.tasks.get(id))!).toMatchObject({ followUpMin: 5, alarm: true })
    await r.undo!()
    expect((await db.tasks.get(id))!.followUpMin).toBeUndefined()
  })

  it('la barre : une phrase avec « rappel 5 min après » mais sans date garde un titre propre', async () => {
    const r = await runJarvis('Mette lentilles de vue, rappel 5min après', { fallback: 'task' })
    expect(r.message).toMatch(/^Tâche créée : Mette lentilles de vue · relance \+5 min/)
  })
})

describe('V0.31 : fil par situation', () => {
  const now = new Date(2026, 11, 13, 9)
  it('repère les références de colis ou de dossier, pas les dates ni les petits nombres', () => {
    expect(refsIn('Colis 6A12345678901 expédié, commande n° 4521-8870 du 20261212')).toEqual(['6A12345678901', '45218870'])
    expect(refsIn('RDV 14h30, 3 personnes, 2026')).toEqual([])
  })
  it('retrouve la tâche ouverte de la même situation', () => {
    const colis = task({ title: 'Retirer le colis Zalando', details: 'Suivi 6A12345678901', createdAt: now.toISOString() })
    const old = task({ title: 'Payer la facture EDF', createdAt: new Date(2026, 9, 1).toISOString() })
    const tasks = [colis, old, task({ title: 'Retirer colis', status: 'done', details: '6A12345678901' })]
    expect(findSituation(tasks, 'Colis en point relais', 'n° 6A12345678901', now)?.id).toBe(colis.id)
    expect(findSituation(tasks, 'Retirer le colis Zalando au relais', '', now)?.id).toBe(colis.id)
    expect(findSituation(tasks, 'Payer la facture EDF', '', now)).toBeUndefined()
    expect(findSituation(tasks, 'Appeler le plombier', '', now)).toBeUndefined()
  })
})
