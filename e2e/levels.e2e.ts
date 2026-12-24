import { expect, openApp, test } from './fixtures'

test('régler l’importance ou l’urgence ne fait pas disparaître la tâche', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    for (const title of ['Payer la facture d’eau', 'Répondre à l’assurance', 'Commander les filtres']) await A.createTask({ title, importance: 2, urgency: 1 })
    // Échéance lointaine et urgence 3 : au tour suivant (0), sa place est « Prévu plus tard », section repliée
    await A.createTask({ title: 'Réactiver le Navigo', importance: 1, urgency: 2, hardDeadline: new Date(Date.now() + 40 * 86_400_000).toISOString() })
  })
  await page.getByRole('button', { name: /^Toutes les tâches/ }).click()
  const cards = page.locator('[id^="task-"]')
  const card = cards.filter({ hasText: 'Réactiver le Navigo' })
  const order = () => cards.evaluateAll((els) => els.map((e) => e.id))
  await expect(cards).toHaveCount(4)
  const before = await order()
  const chip = (axis: string, level: string) => card.getByRole('button', { name: new RegExp(`^${axis} : ${level}`) })
  await chip('Urgence', 'Urgent').click()
  await chip('Urgence', 'Immédiat').click()
  await chip('Urgence', 'Pas pressé').waitFor()
  expect(await order()).toEqual(before)
  await chip('Importance', 'Utile').click()
  await chip('Importance', 'Importante').waitFor()
  expect(await order()).toEqual(before)
  // Une fois les réglages finis, elle rejoint sa place, et l'app dit où
  await expect(page.getByRole('status')).toContainText('Prévu plus tard', { timeout: 8000 })
  await expect(card).toHaveCount(0)
  await page.getByRole('status').getByRole('button', { name: 'Voir' }).click()
  await page.waitForTimeout(700)
  await expect(card).toBeInViewport()
})

test('dans la liste complète d’un projet, la tâche réglée garde aussi sa place', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    const projectId: string = await A.createProject({ name: 'Déménagement' })
    for (const title of ['Payer la facture d’eau', 'Répondre à l’assurance', 'Commander les filtres', 'Réserver le camion', 'Trier la cave', 'Appeler le plombier']) await A.createTask({ title, projectId, importance: 2, urgency: 1 })
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('button', { name: /Déménagement/ }).click()
  await page.getByRole('button', { name: /^Tout voir/ }).click()
  const chips = page.getByRole('button', { name: /^Urgence :/ })
  await expect(chips).toHaveCount(6)
  const last = chips.last()
  await last.click()
  await expect(last).toHaveAccessibleName(/Urgent/)
  await last.click()
  await expect(last).toHaveAccessibleName(/Immédiat/)
  // Les réglages finis, la plus urgente passe devant
  await expect(chips.first()).toHaveAccessibleName(/Immédiat/, { timeout: 8000 })
})
