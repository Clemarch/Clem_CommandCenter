import { expect, it } from 'vitest'
import { createTask, currentDb } from '../domain/actions'
import { exportForReminders, importFromReminders } from './bridgeService'

it('aller-retour : le rappel d’un fil coché note une séance, et le prochain tour part dans Rappels', async () => {
  const id = await createTask({ title: 'Trier les photos', kind: 'thread', nudgeEveryDays: 2 })
  await currentDb().tasks.update(id, { lastSessionAt: new Date(Date.now() - 5 * 86_400_000).toISOString() })
  expect((await exportForReminders()).text).toContain(`ccid:${id}.s0|Tâches|Moyenne|`)
  const back = `COCKPIT/1 TO_COCKPIT\nTâches|1|ccid:${id}.s0|Trier les photos`
  expect((await importFromReminders(back)).sessions).toEqual([id])
  // Le script renvoie les rappels cochés pendant 7 jours
  expect((await importFromReminders(back)).sessions).toEqual([])
  const t = (await currentDb().tasks.get(id))!
  expect([t.status, t.threadRun, new Date(t.lastSessionAt!).toDateString()]).toEqual(['active', 1, new Date().toDateString()])
  expect(await currentDb().threadSessions.where('taskId').equals(id).count()).toBe(1)
  const { text } = await exportForReminders()
  expect(text).toMatch(new RegExp(`ccid:${id}\\.s1\\|Tâches\\|Moyenne\\|.+\\|0\\|Trier`))
  expect(text).toContain(`ccid:${id}.s0|Tâches|Moyenne||1|Trier les photos`)
})
