import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import type { Task } from '../../db/types'
import { execute, runJarvis, replanNow, watchConflicts } from './run'
import { focusOfDay } from '../rules/dashboard'
import { planDay, replanConflicts } from '../rules/plan'
import { deepInvasions, deepWindow, parseDeepWork, suggestDeepWindow, DEEP_DEFAULT } from './deepwork'
import * as C from '../calendar'
import { parseAiReply } from './ai'
import { getJournal } from './journal'

const NOW = new Date(2026, 11, 8, 10, 0) // mardi
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

describe('V0.22 : étapes, dépendances, agenda', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v22-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('découpe une tâche en étapes ordonnées ; la dernière cochée termine la tâche', async () => {
    const pid = await A.createProject({ name: 'Voyage' })
    const parent = await A.createTask({ title: 'Préparer le voyage', projectId: pid, dueAt: at(9, 9) })
    const r = await execute({ kind: 'breakdown', taskId: parent, steps: [{ title: 'Comparer les ferries', durationMin: 30 }, { title: 'Réserver le bateau', durationMin: 15 }] })
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/2 étapes \(45 min en tout\)/)
    const steps = (await db.tasks.filter((t) => t.parentId === parent).toArray()).sort((a, b) => a.step! - b.step!)
    expect(steps.map((s) => [s.title, s.step, s.projectId, s.durationMin])).toEqual([['Comparer les ferries', 1, pid, 30], ['Réserver le bateau', 2, pid, 15]])
    expect(steps[1].blockedBy).toEqual([steps[0].id])
    expect(steps[0].dueAt).toBe(at(9, 9))
    await A.completeTask(steps[0].id)
    const last = await A.completeTask(steps[1].id)
    expect(last.parentDone).toBe('Préparer le voyage')
    expect((await db.tasks.get(parent))?.status).toBe('done')
    // Annuler la dernière étape rouvre la tâche
    await last.undo()
    expect((await db.tasks.get(parent))?.status).toBe('active')
  })

  it('dépendances : refuse une boucle ; la tâche qui attend sort du focus, celle qui débloque monte', async () => {
    const a = await A.createTask({ title: 'Obtenir le devis', dueAt: at(8, 9) })
    const b = await A.createTask({ title: 'Signer le devis', dueAt: at(8, 9), importance: 3 })
    const r = await execute({ kind: 'depend', taskId: b, on: a })
    expect(r.ok).toBe(true)
    expect((await execute({ kind: 'depend', taskId: a, on: b })).message).toMatch(/boucle/)
    const tasks = await db.tasks.toArray()
    const f = focusOfDay(tasks, NOW).map((t) => t.title)
    expect(f).toContain('Obtenir le devis')
    expect(f).not.toContain('Signer le devis')
    await r.undo!()
    expect((await db.tasks.get(b))?.blockedBy).toBeUndefined()
  })

  it('l’IA sait découper, lier et toucher aux événements', () => {
    const refs = { L: [], I: [], R: [], P: [], T: ['t1', 't2'], N: [], E: ['ev1'] }
    const plan = parseAiReply(JSON.stringify({ actions: [
      { type: 'breakdown', task: 'T1', steps: [{ title: 'appeler', durationMin: 15 }, 'écrire'] },
      { type: 'depend', task: 'T2', on: 'T1' },
      { type: 'eventEdit', event: 'E1', start: '2026-12-09T15:00' },
      { type: 'eventDelete', event: 'E1' },
      { type: 'planDay', day: 'tomorrow' },
      { type: 'deepWork', start: '09:00', end: '11:30' },
    ], confidence: 0.9 }), refs, NOW)
    expect(plan.commands.map((c) => c.kind)).toEqual(['breakdown', 'depend', 'eventEdit', 'eventDelete', 'planDay', 'deepWork'])
    expect(plan.commands[0]).toMatchObject({ steps: [{ title: 'Appeler', durationMin: 15 }, { title: 'Écrire' }] })
  })

  it('modifie et retire un événement de ton Calendrier (script à jour), sinon le dit', async () => {
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'IOS1', title: 'Dentiste', start: at(9, 14), end: at(9, 15), calendar: 'Perso' }] })
    expect((await execute({ kind: 'eventEdit', eventId: 'IOS1', start: at(9, 16) })).message).toMatch(/mets à jour le script/)
    await C.applyCalendarBack(`${C.CALS_HEADER}\n${JSON.stringify({ v: 'V0.22', cals: [{ id: 'C1', t: 'Perso' }] })}`, NOW)
    const r = await execute({ kind: 'eventEdit', eventId: 'IOS1', start: at(9, 16) })
    expect(r.ok).toBe(true)
    const ops = C.opsOf(await C.getDrafts())
    expect(ops).toEqual([expect.objectContaining({ op: 'save', k: 1, ios: 'IOS1', s: at(9, 16), e: at(9, 17), cal: 'Perso' })])
    expect(ops[0].n).toBeUndefined()
    expect((await C.knownEvents()).find((e) => e.id === 'IOS1')?.start).toBe(at(9, 16))
    await r.undo!()
    expect((await C.knownEvents()).find((e) => e.id === 'IOS1')?.start).toBe(at(9, 14))
    const d = await execute({ kind: 'eventDelete', eventId: 'IOS1' })
    expect(d.ok).toBe(true)
    expect(C.opsOf(await C.getDrafts())).toEqual([expect.objectContaining({ op: 'remove', ios: 'IOS1' })])
    expect(await C.knownEvents()).toEqual([])
  })

  it('« organise ma journée » cale les tâches avec heure et durée ; le deep work garde le travail de fond', async () => {
    await A.setMeta('deepWork', { ...DEEP_DEFAULT, on: true, start: '10:00', end: '12:00' })
    const deepId = await A.createTask({ title: 'Rédiger le rapport', dueAt: at(8, 9), importance: 2 })
    await A.updateTask(deepId, { durationMin: 90 })
    await A.createTask({ title: 'Appeler la banque', dueAt: at(8, 9) })
    const r = await runJarvis('organise ma journée', { now: NOW })
    expect(r.ok).toBe(true)
    const deep = await db.tasks.get(deepId)
    expect(deep).toMatchObject({ timed: true, durationMin: 90 })
    expect(new Date(deep!.dueAt!).getHours()).toBe(10)
    const call = (await db.tasks.toArray()).find((t) => t.title === 'Appeler la banque')!
    expect(call.timed).toBe(true)
    expect(new Date(call.dueAt!).getHours()).toBeGreaterThanOrEqual(12)
  })

  it('imprévu : un rendez-vous tombe sur une tâche calée → décalée au prochain trou ; proposé une seule fois', async () => {
    const id = await A.createTask({ title: 'Faire les comptes', dueAt: at(8, 14) })
    await A.updateTask(id, { timed: true, durationMin: 60 })
    const tasks = await db.tasks.toArray()
    const moves = replanConflicts(tasks, [{ id: 'e', title: 'Réunion', start: at(8, 13, 30), end: at(8, 15) }], NOW)
    expect(moves).toEqual([expect.objectContaining({ taskId: id, why: 'conflit' })])
    expect(moves[0].to.getHours()).toBe(15)
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'e', title: 'Réunion', start: at(8, 13, 30), end: at(8, 15) }] })
    const w = await watchConflicts(NOW)
    expect(w?.message).toMatch(/je la décale/)
    // V0.42 : 10 min de marge après la réunion (15 h), arrondi au quart d’heure
    expect((await getJournal()).at(-1)?.reply).toMatch(/prévue à 14h00, tombe sur un rendez-vous\) : je propose 15h15/)
    expect((await getJournal()).at(-1)?.clarify?.options).toEqual(['Décaler', 'Laisser'])
    expect(await watchConflicts(NOW)).toBeNull()
    const r = await replanNow(NOW)
    expect(r.message).toMatch(/15h15/)
    expect(new Date((await db.tasks.get(id))!.dueAt!).getHours()).toBe(15)
  })

  it('créneau passé sans être fait → replanifié plus tard dans la journée', () => {
    const t = { id: 'x', kind: 'task', title: 'Courses', status: 'active', importance: 1, importanceSource: 'user', urgency: 1, urgencySource: 'user', snoozeCount: 0, tags: [], dueAt: at(8, 8), timed: true, durationMin: 30, createdAt: at(7, 9), updatedAt: at(7, 9) } as Task
    const m = replanConflicts([t], [], NOW)
    expect(m[0]).toMatchObject({ why: 'passé' })
    expect(m[0].to.getHours()).toBe(10)
  })

  it('capture : la durée dite part dans la tâche, pas dans le titre', async () => {
    const { parseCommand } = await import('./parse')
    const { buildCtx } = await import('./run')
    const ctx = await buildCtx(NOW)
    expect(parseCommand('rédiger le rapport demain 14h (2h)', ctx, NOW)).toMatchObject({ kind: 'task', title: 'Rédiger le rapport', durationMin: 120 })
    expect(parseCommand('ranger le garage samedi pendant 1h30', ctx, NOW)).toMatchObject({ title: 'Ranger le garage', durationMin: 90 })
    expect(parseCommand('appeler maman à 18h', ctx, NOW)).not.toHaveProperty('durationMin')
  })

  it('deep work : phrase, plage du jour, rendez-vous qui empiètent, suggestion', () => {
    expect(parseDeepWork('protège mes matinées de 9h à 11h30')).toEqual({ on: true, start: '09:00', end: '11:30' })
    expect(parseDeepWork('deep work le mardi et jeudi de 14h à 16h dans le calendrier')).toEqual({ on: true, start: '14:00', end: '16:00', days: [2, 4], toCalendar: true })
    expect(parseDeepWork('arrête le deep work')).toEqual({ on: false })
    expect(parseDeepWork('ajoute du lait')).toBeNull()
    const conf = { ...DEEP_DEFAULT, on: true }
    expect(deepWindow(conf, new Date(2026, 11, 13))).toBeNull() // dimanche
    expect(deepInvasions(conf, [{ id: 'r', title: 'Call', start: at(9, 10), end: at(9, 11) }], NOW)).toHaveLength(1)
    const s = suggestDeepWindow([{ id: 'r', title: 'Point', start: at(9, 9), end: at(9, 10) }], NOW)
    expect(s?.start).toBeDefined()
    expect(planDay([], NOW).blocks).toEqual([])
  })
})
