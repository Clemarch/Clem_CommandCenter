import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { answerDigest, meetingBriefing, runDigest, runJarvis, watchMeetings } from './run'
import { dueDigest } from './digest'
import { getJournal } from './journal'
import { resetGraphCache } from '../network'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

describe('V0.22 : briefings et digests', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v22b-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => vi.useRealTimers())

  it('briefing : notes liées, décision passée, points ouverts ; une heure avant, une seule fois', async () => {
    const NOW = new Date(2026, 11, 8, 13, 10)
    vi.setSystemTime(NOW)
    await A.saveNote({ title: 'Projet Alpha : compte rendu', body: '<p>Point avec Marc sur Alpha.</p><p>On part sur le prestataire B pour Alpha.</p><p>Décidé : budget Alpha validé.</p>' })
    await A.createTask({ title: 'Envoyer le budget Alpha' })
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'm1', title: 'Réunion Alpha', start: at(8, 14), end: at(8, 15), location: 'Salle 3' }] })
    const b = await meetingBriefing(NOW)
    expect(b?.event.id).toBe('m1')
    expect(b?.notes.map((n) => n.label)).toContain('Projet Alpha : compte rendu')
    expect(b?.decisions[0]?.text).toMatch(/On part sur le prestataire B/)
    expect(b?.decisions[1]?.text).toBe('Budget Alpha validé')
    expect(b?.text).not.toMatch(/Décidé :|\.\./)
    expect(b?.openTasks.map((t) => t.label)).toContain('Envoyer le budget Alpha')
    expect(b?.text).toMatch(/dans 50 min/)
    expect((await watchMeetings(NOW))?.message).toMatch(/Briefing prêt/)
    expect(await watchMeetings(NOW)).toBeNull()
    expect((await runJarvis('prépare ma réunion', { now: NOW })).message).toMatch(/Réunion Alpha/)
  })

  it('digest du matin : priorités et rendez-vous ; une fois par jour', async () => {
    const NOW = new Date(2026, 11, 8, 7, 30)
    vi.setSystemTime(NOW)
    await A.createTask({ title: 'Payer la facture', dueAt: at(8, 9), importance: 3, urgency: 3 })
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'm1', title: 'Dentiste', start: at(8, 11), end: at(8, 12) }] })
    const r = await runDigest(NOW)
    expect(r?.message).toMatch(/Priorités : 1\. Payer la facture/)
    expect(r?.message).toMatch(/Dentiste à 11h00/)
    expect((await getJournal()).at(-1)).toMatchObject({ source: 'digest', clarify: { options: ['Organiser ma journée'] } })
    expect(await runDigest(NOW)).toBeNull()
  })

  it('digest du soir : bilan, report sans friction, demain', async () => {
    const NOW = new Date(2026, 11, 8, 19, 0)
    vi.setSystemTime(NOW)
    const done = await A.createTask({ title: 'Ranger le bureau', dueAt: at(8, 9) })
    await A.completeTask(done, new Date(2026, 11, 8, 15))
    const left = await A.createTask({ title: 'Lire le contrat', dueAt: at(8, 9) })
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'm2', title: 'Point équipe', start: at(9, 9, 30), end: at(9, 10) }] })
    const r = await runDigest(NOW)
    expect(r?.message).toMatch(/Fait aujourd’hui : 1 tâche \(Ranger le bureau\)/)
    expect(r?.message).toMatch(/Reste 1 chose/)
    expect(r?.message).toMatch(/Point équipe à 9h30/)
    const p = await answerDigest('Tout reporter à demain')
    expect(p.message).toMatch(/1 tâche reportée/)
    expect(new Date((await db.tasks.get(left))!.dueAt!).getDate()).toBe(9)
  })

  it('quel digest est dû', () => {
    expect(dueDigest(new Date(2026, 11, 8, 5), {})).toBeNull()
    expect(dueDigest(new Date(2026, 11, 8, 8), {})).toBe('morning')
    expect(dueDigest(new Date(2026, 11, 8, 8), { morning: new Date(2026, 11, 8).toDateString() })).toBeNull()
    expect(dueDigest(new Date(2026, 11, 8, 20), {})).toBe('evening')
    expect(dueDigest(new Date(2026, 11, 8, 14), {})).toBeNull()
  })
})
