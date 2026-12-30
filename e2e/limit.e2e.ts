import { expect, openApp, test } from './fixtures'

test('fiche : une date, limite en option ; le report prévient et la carte garde la limite', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    await A.createTask({ title: 'Payer la facture d’eau', importance: 2, urgency: 1 })
  })
  await page.getByRole('button', { name: /^Toutes les tâches/ }).click()
  const card = page.locator('.card').filter({ has: page.getByRole('button', { name: 'Marquer comme fait' }) })
  await card.getByText('Payer la facture d’eau').click()

  await expect(page.locator('input[type="datetime-local"]')).toHaveCount(1)
  await expect(page.getByText('Fenêtre')).toHaveCount(0)
  await page.getByRole('button', { name: '+ Ajouter une date limite' }).click()
  // Demain midi : « Demain » (9 h) tombe avant, « Plus tard » après, quelle que soit l'heure du test
  const limit = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(12, 0, 0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16) })
  await page.getByLabel('Date limite', { exact: false }).first().fill(limit)
  await expect(page.getByText('Ne bouge pas quand tu reportes.')).toBeVisible()

  await page.getByRole('button', { name: 'Reporter' }).click()
  await expect(page.getByText(/« Plus tard » tombe après/)).toBeVisible()
  await page.getByRole('button', { name: /^Plus tard/ }).click()
  await expect(page.getByRole('status')).toContainText('après la date limite')
  const saved = await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    return (await A.currentDb().tasks.toArray())[0] as { dueAt: string; hardDeadline: string }
  })
  expect(saved.dueAt > saved.hardDeadline).toBe(true)
})
