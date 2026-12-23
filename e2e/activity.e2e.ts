import { expect, openApp, setMeta, test } from './fixtures'

/** V0.59 : une seule page dit ce qui attend, et ce que Jarvis a fait ; on y répond et on y annule. */
test('Jarvis : décider et annuler depuis la page Activité', async ({ page }) => {
  await openApp(page)
  const taskId = await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { createTask: (t: { title: string }) => Promise<{ id: string }>; currentDb: () => { tasks: { toArray: () => Promise<Array<{ id: string; title: string }>> } } }
    await A.createTask({ title: 'Acheter du savon' })
    return (await A.currentDb().tasks.toArray()).find((t) => t.title === 'Acheter du savon')!.id
  })
  const at = new Date().toISOString()
  await setMeta(page, {
    jarvisJournal: [
      { id: 'fait', at, said: 'Capture', kind: 'command', ok: true, source: 'auto', reply: 'Tâche créée : Acheter du savon', kinds: ['task'], touched: { type: 'task', id: taskId, created: true }, snapshots: [{ table: 'tasks', id: taskId }] },
      { id: 'demande', at, said: 'range le voyage', kind: 'command', ok: false, source: 'plan', reply: 'Je propose deux changements.', clarify: { question: 'J’applique ?', options: ['Oui, applique', 'Non'], review: ['Créer la note Bateau', 'Créer la note Valise'] }, pending: [{ summary: 'Voyage', commands: [{ kind: 'note', title: 'Bateau', body: 'x', tags: [] }, { kind: 'note', title: 'Valise', body: 'y', tags: [] }] }] },
    ],
  })
  await page.getByRole('button', { name: '1 à décider ›' }).click()
  await expect(page.getByText('Je propose deux changements.')).toBeVisible()
  await expect(page.getByText('Tâche créée : Acheter du savon')).toBeVisible()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })

  await page.getByRole('checkbox').last().uncheck()
  await page.getByRole('button', { name: 'Appliquer 1' }).click()
  await expect(page.getByText('Rien ne t’attend.')).toBeVisible()
  await expect(page.getByRole('article').filter({ hasText: 'Bateau' })).toBeVisible()

  await page.getByRole('button', { name: 'De lui-même' }).click()
  await page.getByRole('button', { name: 'Annuler', exact: true }).first().click()
  await expect(page.getByText(/· annulé/)).toBeVisible()
  const left = await page.evaluate(async (id) => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { currentDb: () => { tasks: { get: (i: string) => Promise<unknown> } } }
    return Boolean(await A.currentDb().tasks.get(id))
  }, taskId)
  expect(left).toBe(false)
})
