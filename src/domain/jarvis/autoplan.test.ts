import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runJarvis, watchDayPlan } from './run'
import { getJournal } from './journal'
import { forgetRhythm } from '../rhythm'

const NOW = new Date(2026, 11, 16, 8, 0) // mercredi 8:00
const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m).toISOString()

describe('V0.42 : autopilote, le plan du jour du matin', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`autoplan-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    forgetRhythm()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('propose le plan une fois par jour (avec la marge), puis le pose sur « Caler »', async () => {
    const a = await A.createTask({ title: 'Payer le loyer', dueAt: at(9), importance: 2 })
    const b = await A.createTask({ title: 'Appeler le garage', dueAt: at(9) })
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'e', title: 'Dentiste', start: at(8, 0), end: at(9, 0) }] })
    const r = await watchDayPlan(NOW)
    expect(r?.message).toMatch(/Plan du jour prêt \(2 blocs\)/)
    const q = (await getJournal()).at(-1)
    expect(q?.clarify?.options).toEqual(['Caler', 'Laisser'])
    // 10 min de marge après le dentiste : rien avant 9h10
    expect(q?.reply).toMatch(/9h10/)
    expect(await watchDayPlan(NOW)).toBeNull()
    // Le bouton « Caler » de la conversation
    await runJarvis('Caler', { answer: q!.id })
    const [ta, tb] = await Promise.all([db.tasks.get(a), db.tasks.get(b)])
    expect(ta?.timed && tb?.timed).toBe(true)
    expect(new Date(ta!.dueAt!) >= new Date(at(9, 10))).toBe(true)
  })

  it('se tait l’après-midi, sans assez de tâches ou si l’autopilote est coupé', async () => {
    await A.createTask({ title: 'Payer le loyer', dueAt: at(9), importance: 2 })
    await A.createTask({ title: 'Appeler le garage', dueAt: at(9) })
    expect(await watchDayPlan(new Date(2026, 11, 16, 15, 0))).toBeNull()
    await A.setMeta('autoplan', false)
    expect(await watchDayPlan(NOW)).toBeNull()
  })
})
