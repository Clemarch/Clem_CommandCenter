import { expect, openApp, test } from './fixtures'

test('V0.97 : une tâche validée se retrouve, se remet à faire, et l’historique se parcourt par jour', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2027, 0, 8, 15, 30))
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    const jardin: string = await A.createProject({ name: 'Jardin', emoji: '🌿' })
    const maison: string = await A.createProject({ name: 'Maison', emoji: '🏠' })
    const day = (d: number, h: number, m = 0) => new Date(2027, 0, d, h, m)
    const done: Array<[string, Date, string?]> = [
      ['Commander les graines de tomates', day(8, 11, 20), jardin], ['Payer la facture d’eau', day(8, 9, 5), maison], ['Appeler le plombier pour la fuite sous l’évier de la cuisine', day(7, 17, 40), maison],
      ['Rendre les livres à la bibliothèque', day(5, 18, 10)], ['Tailler la haie', day(5, 10), jardin], ['Changer les piles du détecteur de fumée', new Date(2026, 11, 22, 19), maison],
    ]
    for (const [title, at, projectId] of done) await A.completeTask(await A.createTask({ title, projectId, dueAt: day(8, 9).toISOString() }), at)
    await A.createTask({ title: 'Réparer le portillon', projectId: jardin, importance: 2 })
  })
  await page.getByRole('button', { name: /^Toutes les tâches/ }).click()
  const recent = page.getByRole('region', { name: 'Faites depuis 48 h' })
  await expect(recent).toContainText('3')
  await expect(recent.getByText('Payer la facture d’eau')).toHaveCount(0)
  await recent.getByRole('button', { name: 'Afficher' }).click()
  await expect(recent).toContainText('hier 17:40')
  const shot = async (name: string) => { if (process.env.SHOT_DIR) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) } }
  await recent.scrollIntoViewIfNeeded()
  await shot('section-faites')
  await recent.getByRole('button', { name: /^Remettre à faire : Payer/ }).click()
  await expect(page.locator('[id^="task-"]').filter({ hasText: 'Payer la facture d’eau' })).toBeVisible()
  await expect(recent.getByText('Payer la facture d’eau')).toHaveCount(0)
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(recent.getByText('Payer la facture d’eau')).toBeVisible()

  await recent.getByRole('button', { name: 'Tout l’historique' }).click()
  await expect(page.getByRole('heading', { name: 'Tâches faites' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Mardi 22 décembre 2026' })).toBeVisible()
  await shot('historique')
  await page.getByRole('button', { name: '🌿 Jardin', exact: true }).click()
  await expect(page.getByText('Tailler la haie')).toBeVisible()
  await expect(page.getByText('Rendre les livres')).toHaveCount(0)
  await page.getByRole('button', { name: 'Tout', exact: true }).click()
  await page.getByRole('searchbox').fill('bibliotheque')
  await expect(page.getByRole('button', { name: /^Remettre à faire/ })).toHaveCount(1)
})
