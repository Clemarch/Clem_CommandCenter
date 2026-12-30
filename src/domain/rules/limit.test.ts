import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { selectForExport } from '../../bridge/remindersBridge'
import { contextLine } from '../../features/cockpit/TaskCard'
import * as A from '../actions'
import { planBark } from '../bark'
import { limitAlerts, limitWarning } from './limit'

const NOW = new Date(2026, 11, 24, 12)
const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString()
const task = (p: Partial<Task>): Task => ({ id: 't', kind: 'task', title: 'Payer la facture', status: 'active', importance: 2, importanceSource: 'rule', urgency: 2, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p } as Task)
const rings = (p: Partial<Task>) => planBark([task(p)], [], NOW).map((x) => x.at)
const reminder = (p: Partial<Task>, now = NOW) => selectForExport({ tasks: [task(p)], lists: [], listItems: [] }, now)[0].dueAt

describe('V0.69 : la date limite sonne avant l’heure', () => {
  it('9 h les jours d’avant et le jour même, 2 h avant, puis à l’heure', () => {
    expect(limitAlerts({ hardDeadline: at(26, 18) }).map((d) => d.toISOString())).toEqual([at(24, 9), at(25, 9), at(26, 9), at(26, 16), at(26, 18)])
    // Limite à 10 h : pas de 9 h ce jour-là, 8 h suffit
    expect(limitAlerts({ hardDeadline: at(26, 10) }).map((d) => d.toISOString())).toEqual([at(24, 9), at(25, 9), at(26, 8), at(26, 10)])
  })

  it('Bark : chaque relance une seule fois, même quand la date prévue est passée', () => {
    expect(rings({ hardDeadline: at(26, 18) })).toEqual([at(25, 9), at(26, 9), at(26, 16), at(26, 18)])
    const late = rings({ dueAt: at(23, 18), hardDeadline: at(26, 18) })
    expect(new Set(late).size).toBe(late.length)
    expect(late).toEqual(expect.arrayContaining([at(26, 16), at(26, 18)]))
  })

  it('un report choisi avant la limite est respecté, et la limite sonne ensuite', () => {
    expect(rings({ dueAt: at(26, 12), hardDeadline: at(26, 18) })).toEqual([at(26, 12), at(26, 16), at(26, 18)])
    expect(rings({ dueAt: at(28, 9), hardDeadline: at(26, 18) })).toEqual([at(28, 9)])
  })

  it('Rappels : la prochaine relance, pas l’heure de la limite ; sans limite, rien ne change', () => {
    expect(reminder({ hardDeadline: at(26, 18) })).toBe(at(25, 9))
    expect(reminder({ hardDeadline: at(26, 18) }, new Date(2026, 11, 26, 10))).toBe(at(26, 16))
    expect(reminder({ hardDeadline: at(26, 18) }, new Date(2026, 11, 26, 17))).toBe(at(26, 18))
    expect(reminder({ hardDeadline: at(26, 18) }, new Date(2026, 11, 27, 10))).toBe(at(26, 18))
    expect(reminder({ dueAt: at(26, 18) })).toBe(at(26, 18))
  })
})

describe('V0.69 : la limite reste visible et prévient', () => {
  it('la carte montre le retour et la limite', () => {
    expect(contextLine(task({ dueAt: at(27, 9), hardDeadline: at(29, 18) }), NOW)).toMatch(/^Revient dimanche 09:00 · limite mardi 18:00$/)
    expect(contextLine(task({ dueAt: at(27, 9), hardDeadline: at(23, 18) }), NOW)).toContain('limite passée')
    expect(contextLine(task({ dueAt: at(27, 9) }), NOW)).toBe('Revient dimanche 09:00')
    expect(contextLine(task({ dueAt: at(27, 9), hardDeadline: at(27, 9) }), NOW)).toBe('Limite dimanche 09:00')
  })

  it('avertit seulement quand la nouvelle date dépasse une limite à venir', () => {
    const t = { hardDeadline: at(26, 18) }
    expect(limitWarning(t, at(28, 9), NOW)).toBe('après la date limite (samedi 18:00)')
    expect(limitWarning(t, at(25, 9), NOW)).toBeUndefined()
    expect(limitWarning({ hardDeadline: at(23, 18) }, at(28, 9), NOW)).toBeUndefined()
    expect(limitWarning({}, at(28, 9), NOW)).toBeUndefined()
  })

  it('un report garde la limite et le dit', async () => {
    const limit = new Date(Date.now() + 5 * 36e5).toISOString()
    const id = await A.createTask({ title: 'Payer la facture', hardDeadline: limit })
    expect((await A.snoozeTask(id, '+1h')).warning).toBeUndefined()
    expect((await A.snoozeTask(id, 'later')).warning).toContain('après la date limite')
    expect((await A.currentDb().tasks.get(id))!.hardDeadline).toBe(limit)
  })
})
