import { expect, openApp, test } from './fixtures'

test('l’accueil démarre et montre la navigation', async ({ page }) => {
  await openApp(page)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  for (const name of ['Cockpit', 'Listes', 'Capturer', 'Notes', 'Suivi']) await expect(page.getByRole('navigation').getByRole('button', { name })).toBeVisible()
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
  await page.getByRole('navigation').getByRole('button', { name: 'Listes' }).click()
  await expect(page.getByRole('heading', { name: 'Listes & projets' })).toBeVisible()
  await page.getByRole('button', { name: 'Écrire à Jarvis' }).click()
  const chat = page.getByRole('dialog', { name: 'Jarvis' })
  await expect(chat.getByLabel('Message pour Jarvis')).toBeVisible()
  await chat.getByRole('button', { name: 'Fermer' }).click()
  await expect(chat).toBeHidden()
  await expect(page.getByRole('button', { name: 'Écrire à Jarvis' })).toBeVisible()
})
