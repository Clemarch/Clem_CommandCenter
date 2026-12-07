import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { answerLocally, isQuestionFor } from './answer'
import { detectTripIntent } from './tripAnswer'
import { startFocus, stopFocus } from '../focus'

let db: CockpitDB
let projectId: string
beforeEach(async () => {
  db = new CockpitDB(`tripq-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
  projectId = await A.createProject({ name: 'Voyage test', emoji: '✈️' })
  const note = await A.saveNote({ title: 'Thaïlande', body: '…', projectId })
  await A.setMeta('trips', {
    'voyage-test': {
      key: 'voyage-test', title: 'Voyage test', version: 4, projectId, start: '2026-12-06', end: '2026-12-12', notes: { 'section:thai': note.id }, tasks: {}, importedAt: '',
      days: [
        { date: '2026-12-06', label: 'dim. 6 déc.', title: 'Ferry pour Koh Lipe', place: 'Koh Lipe', sleep: 'Koh Lipe, Sunrise Beach (nuit 1 sur 2)', body: '• 9h30 · Ferry.\nOn dort : Koh Lipe.', noteKey: 'section:thai' },
        { date: '2026-12-07', label: 'lun. 7 déc.', title: 'Longtail privé', place: 'Koh Lipe', sleep: 'Koh Lipe (nuit 2 sur 2)', holiday: true, body: '• 8h · Petit-déjeuner.\n• 8h45 · Départ en longtail.\nOn dort : Koh Lipe.', noteKey: 'section:thai' },
        { date: '2026-12-08', label: 'mar. 8 déc.', title: 'Bateau pour Koh Yao Noi', place: 'Koh Yao Noi', sleep: 'Koh Yao Noi (nuit 1 sur 2)', body: '', noteKey: 'section:thai' },
        { date: '2026-12-09', label: 'mer. 9 déc.', title: 'Lagons', place: 'Koh Yao Noi', sleep: 'Koh Yao Noi (nuit 2 sur 2)', body: '', noteKey: 'section:thai' },
      ],
    },
  })
})
afterEach(() => vi.useRealTimers())

describe('Jarvis répond sur le voyage', () => {
  it('reconnaît les questions, même dictées sans point d’interrogation', async () => {
    expect(detectTripIntent('où on dort jeudi')).toMatchObject({ kind: 'sleep' })
    expect(detectTripIntent("qu'est-ce qui reste à réserver ?")).toEqual({ kind: 'book' })
    expect(detectTripIntent('quand est-ce qu’on est à Chiang Mai ?')).toEqual({ kind: 'when', place: 'chiang mai' })
    expect(detectTripIntent("qu'est-ce qu'on fait demain")).toMatchObject({ kind: 'day' })
    expect(detectTripIntent('dans combien de jours on rentre')).toEqual({ kind: 'countdown' })
    expect(detectTripIntent('rappelle-moi de réserver le bateau demain')).toBeNull()
    expect(await isQuestionFor('où on dort mardi')).toBe(true)
    expect(await isQuestionFor('réserver le restaurant demain 20h')).toBe(false)
  })
  it('où on dort, le programme du jour, quand on est quelque part, le compte à rebours', async () => {
    expect((await answerLocally('où on dort ce soir ?'))!.text).toBe('Lun. 7 déc., on dort : Koh Lipe (nuit 2 sur 2).')
    const day = (await answerLocally("qu'est-ce qu'on fait demain ?"))!
    expect(day.text).toBe('Mar. 8 déc. · Koh Yao Noi : Bateau pour Koh Yao Noi.\nOn dort : Koh Yao Noi (nuit 1 sur 2).')
    expect(day.items[0]).toMatchObject({ type: 'note' })
    expect((await answerLocally('on fait quoi aujourd’hui ?'))!.text).toContain('(férié) · Koh Lipe : Longtail privé.\n• 8h · Petit-déjeuner.\n• 8h45 · Départ en longtail.')
    expect((await answerLocally('quand est-ce qu’on est à Koh Yao Noi ?'))!.text).toBe('Koh Yao Noi : du mar. 8 déc. au mer. 9 déc. (2 jours). C’est dans 1 jour.')
    expect((await answerLocally('où on dort le 20 décembre ?'))!.text).toMatch(/n’est pas détaillé dans le carnet/)
    expect((await answerLocally('dans combien de jours on rentre ?'))!.text).toBe('On est en voyage : jour 2, encore 5 jours (fin le sam. 12 déc.).')
  })
  it('ce qui reste à réserver, la plus pressée d’abord', async () => {
    await A.createTask({ title: 'Réserver le lac — Khao Sok, ven. 11 déc.', projectId, hardDeadline: new Date(2026, 11, 11, 14).toISOString() })
    await A.createTask({ title: 'Réserver la nuit à Koh Yao Noi — Koh Lipe, mar. 8 déc.', projectId, hardDeadline: new Date(2026, 11, 8, 9).toISOString() })
    const done = await A.createTask({ title: 'Réserver le ferry', projectId })
    await A.completeTask(done)
    await A.createTask({ title: 'Acheter des bahts', projectId })
    const a = (await answerLocally('qu’est-ce qui reste à réserver ?'))!
    expect(a.text).toMatch(/^2 réservations à faire, la plus pressée d’abord :\n• Réserver la nuit à Koh Yao Noi — Koh Lipe, mar\. 8 déc\. \(avant mar\. 8 déc\. 09:00\)\n• Réserver le lac/)
    expect(a.items.map((i) => i.type)).toEqual(['task', 'task'])
  })
  it('combien de focus cette semaine', async () => {
    await startFocus({ minutes: 30, title: 'Rapport' })
    vi.setSystemTime(new Date(2026, 11, 7, 10, 30))
    await stopFocus()
    expect(await isQuestionFor('combien de focus cette semaine')).toBe(true)
    const a = (await answerLocally('combien de focus cette semaine ?'))!
    expect(a.text).toMatch(/^Sur 7 jours : 30 min de focus en 1 séance \(1 menée au bout\)\. Aujourd’hui : 30 min\.\nSurtout : Rapport \(30 min\)\./)
  })
})
