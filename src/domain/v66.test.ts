import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '../db/types'
import { selectForExport, buildExportPacket } from '../bridge/remindersBridge'
import { prepareExport } from '../bridge/bridgeService'
import { barkKind, newBarkSecret, planBark, setBarkPrefs, getBarkPrefs } from './bark'
import { schedulePushes } from './push'
import * as A from './actions'

const NOW = new Date(2026, 11, 24, 12, 0)
const iso = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const task = (p: Partial<Task>): Task => ({ id: 't', kind: 'task', title: 'T', status: 'active', importance: 0, importanceSource: 'user', urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: iso(1, 9), updatedAt: iso(1, 9), ...p } as Task)

describe('V0.66 : relances confiées à Bark', () => {
  it('le genre suit l’importance, l’urgence et la nature de la tâche', () => {
    expect([
      task({ importance: 3, urgency: 3 }), task({ alarm: true }), task({ urgency: 2 }), task({ importance: 2 }),
      task({ waitingOn: { who: 'Paul', since: iso(1, 9), kind: 'reply' } }), task({}), task({ kind: 'thread' }),
    ].map(barkKind)).toEqual(['critique', 'alarme', 'urgente', 'importante', 'attente', 'rappel', 'fil'])
  })

  it('prévoit la relance à l’heure, puis le second rappel ; rien pour une tâche faite', () => {
    const t = task({ id: 'v', title: 'Visa', importance: 3, urgency: 3, dueAt: iso(24, 15), followUpMin: 10 })
    expect(planBark([t], [], NOW)).toMatchObject([
      { at: iso(24, 15), title: 'Visa', body: 'Critique · Immédiat', bark: 'critique' },
      { at: iso(24, 15, 10), title: 'Relance : Visa', bark: 'critique' },
    ])
    expect(planBark([{ ...t, status: 'done', remindersHash: 'x' }], [], NOW)).toEqual([])
  })

  it('les tâches importantes de 9 h tiennent en une notification, les urgentes restent séparées', () => {
    const imp = ['a', 'b', 'c'].map((id) => task({ id, title: id, importance: 2 }))
    expect(planBark(imp, [], NOW)[0]).toMatchObject({ at: iso(25, 9), title: '3 tâches importantes', body: '• a\n• b\n• c' })
    const urg = ['a', 'b', 'c'].map((id) => task({ id, title: id, urgency: 2, dueAt: iso(24, 15) }))
    expect(planBark(urg, [], NOW)).toHaveLength(3)
  })

  it('Rappels garde la tâche sans sonner, sauf critique', () => {
    const tasks = [task({ id: 'a', dueAt: iso(24, 15), followUpMin: 5 }), task({ id: 'b', importance: 3, urgency: 3, dueAt: iso(24, 15) })]
    const out = selectForExport({ tasks, lists: [], listItems: [], silent: (t) => barkKind(t) !== 'critique' }, NOW)
    expect(buildExportPacket(out, NOW).split('\n').slice(1)).toEqual(['ccid:a|Tâches|Aucune;muet|2026-12-24 15:00|0|T', 'ccid:b|Tâches|Haute|2026-12-24 15:00|0|T'])
  })

  it('clé de chiffrement : 32 caractères, jamais la même', () => {
    expect(newBarkSecret()).toMatch(/^[A-Za-z0-9]{32}$/)
    expect(newBarkSecret()).not.toBe(newBarkSecret())
  })
})

describe('V0.66 : envoi au serveur', () => {
  const cfg = { url: 'https://box.example', token: 'k' }
  beforeEach(async () => { const db = A.currentDb(); await db.tasks.clear(); await db.meta.clear(); vi.useFakeTimers({ now: NOW, toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('garde 10 min ce qui vient de tomber, et marche sans les notifications du Cockpit', async () => {
    await A.currentDb().tasks.add(task({ id: 'x', title: 'Appeler', urgency: 2, dueAt: iso(24, 11, 57) }))
    expect(await schedulePushes(cfg, NOW, vi.fn())).toBeNull()
    await setBarkPrefs({ on: true })
    const f = vi.fn(async (_u: unknown, _i?: RequestInit) => Response.json({ ok: true, bark: true }))
    expect(await schedulePushes(cfg, NOW, f as never)).toBe(1)
    expect(JSON.parse(String(f.mock.calls[0][1]!.body)).items).toMatchObject([{ title: 'Appeler', bark: 'urgente' }])
    expect((await prepareExport(NOW)).text).toContain(';muet|')
  })

  it('clé Bark retirée du serveur : Rappels se remet à sonner', async () => {
    await A.currentDb().tasks.add(task({ id: 'x', title: 'Appeler', urgency: 2, dueAt: iso(24, 15) }))
    await setBarkPrefs({ on: true })
    await schedulePushes(cfg, NOW, (async () => Response.json({ ok: true, bark: false })) as never)
    expect((await getBarkPrefs()).on).toBe(false)
    expect((await prepareExport(NOW)).text).not.toContain('muet')
  })
})
