import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { currentDb, getMeta, setMeta } from '../actions'
import { getJournal } from './journal'
import { isTaken, missionAsk, missionContext, newMission, pullMissions, takeMissionAction, type Mission } from './mission'

const NOW = new Date(2027, 0, 2, 11)
const cfg = { url: 'https://box.example', token: 't' }
const done = (actions: NonNullable<Mission['result']>['actions']): Mission => ({ id: 'm1', at: NOW.toISOString(), ask: 'x', title: 'Hôtels', state: 'done', steps: [], usd: 0.1, searches: 3, endedAt: NOW.toISOString(), result: { pick: 'Lac', why: '', plan: [], unverified: [], actions } })

describe('V0.80 : missions, côté app', () => {
  beforeEach(async () => { const db = currentDb(); await Promise.all(db.tables.map((t) => t.clear())) })

  it('reconnaît une mission, pas une tâche qui en parle', () => {
    expect(missionAsk('Mission : trouve 3 hôtels à Annecy')).toBe('trouve 3 hôtels à Annecy')
    expect(missionAsk('Nouvelle mission trouve 3 hôtels')).toBe('trouve 3 hôtels')
    expect(missionAsk('je te confie une mission, prépare mon retour')).toBe('prépare mon retour')
    expect(missionAsk('Mission locale : appeler demain')).toBeNull()
    expect(missionAsk('finir la mission de stage')).toBeNull()
  })

  it('le contexte garde le voyage et l’agenda, jamais le privé', async () => {
    await setMeta('trips', { t: { key: 't', title: 'Alpes', projectId: 'p', start: '2027-01-02', end: '2027-01-05', notes: {}, tasks: {}, importedAt: '', days: [{ date: '2027-01-04', label: 'J1', title: '', place: 'Annecy', sleep: 'Hôtel des Marmottes' }] } })
    await setMeta('calendar', { at: NOW.toISOString(), events: [
      { id: 'a', title: 'Musée', start: new Date(2027, 0, 3, 10).toISOString(), end: new Date(2027, 0, 3, 11).toISOString() },
      { id: 'b', title: 'Dentiste', start: new Date(2027, 0, 3, 15).toISOString(), end: new Date(2027, 0, 3, 16).toISOString() },
    ] })
    const t = await missionContext(NOW)
    expect(t).toContain('2027-01-04 Annecy (nuit : Hôtel des Marmottes)')
    expect(t).toContain('2027-01-03 10:00 Musée')
    expect(t).not.toContain('Dentiste')
  })

  it('IA coupée : rien ne part', async () => {
    await setMeta('aiEnabled', false)
    const f = vi.fn()
    await expect(newMission('Trouve 3 hôtels', cfg, NOW, f)).rejects.toThrow('coupée')
    expect(f).not.toHaveBeenCalled()
  })

  it('un refus du serveur se lit tel quel', async () => {
    await expect(newMission('Trouve 3 hôtels', cfg, NOW, async () => new Response('Elles repartent le 1er.', { status: 402 }))).rejects.toThrow('Elles repartent le 1er.')
    await expect(pullMissions(cfg, async () => { throw new TypeError('réseau') })).rejects.toThrow('Pas de réponse')
    await expect(pullMissions(cfg, async () => Response.json({}))).rejects.toThrow('inattendue')
    expect(await getMeta('missions')).toBeUndefined()
  })

  it('une suite s’ajoute une fois, au bon endroit, avec Annuler', async () => {
    const m = done([{ type: 'task', title: 'Réserver l’hôtel', at: '2027-01-03T10:00' }, { type: 'place', name: 'Hôtel du Lac', list: 'Hôtels', address: 'Quai 1', url: 'javascript:alert(1)' }])
    const r = await takeMissionAction(m, 0)
    expect(r.ok).toBe(true)
    await takeMissionAction(m, 0)
    const tasks = () => currentDb().tasks.filter((t) => !t.deletedAt).toArray()
    expect(await tasks()).toHaveLength(1)
    expect(isTaken(await getMeta<string[]>('missionTaken'), m, 0)).toBe(true)
    expect((await getJournal()).at(-1)).toMatchObject({ said: 'Mission « Hôtels »', ok: true })
    await r.undo!()
    expect(await tasks()).toHaveLength(0)
    expect(isTaken(await getMeta<string[]>('missionTaken'), m, 0)).toBe(false)

    expect((await takeMissionAction(m, 1)).ok).toBe(true)
    const [item] = await currentDb().listItems.toArray()
    expect(item).toMatchObject({ kind: 'place', info: { address: 'Quai 1' } })
    expect(item.url).toBeUndefined()
    expect((await currentDb().lists.toArray()).filter((l) => l.name === 'Hôtels')).toHaveLength(1)
  })
})
