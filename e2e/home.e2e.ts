import { expect, openApp, test } from './fixtures'

test('l’accueil démarre et montre la navigation', async ({ page }) => {
  await openApp(page)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  for (const name of ['Cockpit', 'Projets', 'Capturer', 'Notes', 'Suivi']) await expect(page.getByRole('navigation').getByRole('button', { name })).toBeVisible()
  await expect(page.getByText(/^v\d+\.\d+\.\d+/)).toBeVisible()
})

test('Jarvis crée une tâche depuis l’accueil, et Annuler la retire', async ({ page }) => {
  await openApp(page)
  // V0.39 : plus de barre sur l'accueil, le bouton flottant ouvre Jarvis ; la vue se choisit dans l'entonnoir
  await expect(page.getByLabel('Message pour Jarvis')).toHaveCount(0)
  await page.getByRole('button', { name: 'Filtrer la vue' }).click()
  await expect(page.getByRole('menuitemradio', { name: /Aujourd’hui/ })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Filtrer la vue' }).click({ force: true })
  await page.getByRole('button', { name: 'Écrire à Jarvis' }).click()
  const chat = page.getByRole('dialog', { name: 'Jarvis' })
  await chat.getByLabel('Message pour Jarvis').fill('Appeler le plombier demain')
  await chat.getByRole('button', { name: 'Envoyer à Jarvis' }).click()
  await expect(chat).toContainText('Appeler le plombier')
  await chat.getByRole('button', { name: 'Fermer' }).click()
  await expect(page.getByRole('button', { name: 'Toutes les tâches 1' })).toBeVisible()
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('button', { name: 'Toutes les tâches 0' })).toBeVisible()
})

test('la bulle Jarvis s’ouvre ailleurs que sur l’accueil et se ferme', async ({ page }) => {
  await openApp(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await expect(page.getByRole('heading', { name: 'Projets' })).toBeVisible()
  await page.getByRole('button', { name: 'Écrire à Jarvis' }).click()
  const chat = page.getByRole('dialog', { name: 'Jarvis' })
  await expect(chat.getByLabel('Message pour Jarvis')).toBeVisible()
  await chat.getByRole('button', { name: 'Fermer' }).click()
  await expect(chat).toBeHidden()
  await expect(page.getByRole('button', { name: 'Écrire à Jarvis' })).toBeVisible()
})

test('V0.61 : une bande opaque couvre le bord du haut (sinon iOS floute la date), le contenu commence dessous', async ({ page }) => {
  await openApp(page)
  const edge = page.locator('.top-edge')
  const css = await edge.evaluate((e) => { const c = getComputedStyle(e); return { position: c.position, display: c.display, opacity: c.opacity, color: c.backgroundColor, filter: c.backdropFilter } })
  expect(css).toEqual({ position: 'fixed', display: 'block', opacity: '1', color: 'rgb(242, 242, 247)', filter: 'none' })
  const box = (await edge.boundingBox())!
  expect(box.y).toBe(0)
  expect(box.height).toBeGreaterThan(10)
  expect(box.width).toBe(page.viewportSize()!.width)
  const date = (await page.locator('header .kicker').first().boundingBox())!
  expect(date.y).toBeGreaterThanOrEqual(box.y + box.height)
})
