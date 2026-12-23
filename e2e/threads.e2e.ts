import { expect, openApp, test } from './fixtures'

test('fils en retard : le fil du jour et les jauges, sans cacher les tâches', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    for (let i = 0; i < 8; i++) await A.createTask({ title: `Tâche ${i + 1}`, importance: 2, urgency: 1 })
    for (const [title, days] of [['Trier les photos', 21], ['Écrire à mamie', 9], ['Guitare', 1]] as const) {
      const id = await A.createTask({ title, kind: 'thread', nudgeEveryDays: 7 })
      await A.currentDb().tasks.update(id, { lastSessionAt: new Date(Date.now() - days * 86_400_000).toISOString() })
    }
  })
  const card = page.getByRole('region', { name: 'Fils continus' })
  await expect(card).toContainText('2 en retard')
  await expect(page.getByRole('button', { name: 'Fait : Tâche 7' })).toBeVisible()
  await card.getByRole('button', { name: /^Trier les photos : En retard · 21 jours/ }).click()
  await card.getByRole('button', { name: 'J’ai avancé' }).click()
  await expect(card).toContainText('1 en retard')
  await expect(card.getByRole('button', { name: /^Trier les photos : Séance aujourd’hui/ })).toBeVisible()
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(card).toContainText('2 en retard')
})
