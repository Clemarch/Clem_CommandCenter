import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

test('e-mails : déplier, lire en entier, classer en indésirable', async ({ page }) => {
  const calls = await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.getByText('Ouvrir les e-mails').first().click()

  await page.getByText('Projet de groupe').click()
  await expect(page.getByRole('button', { name: 'Tâche…' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Attendre…' })).toBeVisible()

  await page.getByText('Votre réservation Paris → Lille').click()
  await page.getByRole('button', { name: 'Lire', exact: true }).click()
  await expect(page.getByText('Arrivée : 10 h 45, Lille Europe.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Arrivée : 10 h 45, Lille Europe.')).toBeHidden()

  await page.getByText('Projet de groupe').click()
  await page.getByRole('button', { name: 'Spam', exact: true }).first().click()
  await expect.poll(() => calls.some((c) => c.url === '/mail/act' && /"spam"/.test(c.body ?? '') && /a3/.test(c.body ?? ''))).toBe(true)
  await expect(page.getByText(/1 indésirable/)).toBeVisible()
})

test('e-mails : Jarvis rédige la réponse, Mail l’envoie, l’e-mail passe en attente', async ({ page }) => {
  const calls = await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.getByText('Ouvrir les e-mails').first().click()
  await page.getByText('Projet de groupe').click()
  await page.getByRole('button', { name: 'Lire', exact: true }).click()
  await page.getByRole('button', { name: '✍️ Répondre avec Jarvis' }).click()
  await page.getByPlaceholder(/Ce que tu veux dire/).fill('ok pour mardi')
  await page.getByRole('button', { name: 'Rédiger la réponse' }).click()
  await expect(page.getByLabel('Brouillon de réponse')).toHaveValue(/Ok pour mardi, je prépare les slides/)
  const link = page.getByRole('link', { name: 'Ouvrir dans Mail' })
  await expect(link).toHaveAttribute('href', /^mailto:lea@exemple\.fr\?subject=Re%3A%20Projet%20de%20groupe&body=Salut/)
  // L'app Mail n'existe pas ici : on garde le geste, pas la navigation
  await page.evaluate(() => document.querySelector('a[href^="mailto:"]')?.addEventListener('click', (e) => e.preventDefault(), { once: true }))
  await link.click()
  await expect.poll(() => calls.some((c) => c.url === '/mail/act' && /"wait"/.test(c.body ?? '') && /a3/.test(c.body ?? ''))).toBe(true)
})

test('Réglages : l’état du Cockpit (budget IA, boîtes, synchro)', async ({ page }) => {
  await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  const card = page.getByRole('region', { name: 'État du Cockpit' })
  await expect(card.getByText('IA : 1,20 $ ce mois')).toBeVisible()
  await expect(card.getByText('E-mails : 1/1 boîte OK')).toBeVisible()
  await expect(card.getByText('Synchro')).toBeVisible()
  await expect(card.getByText(/^Dernière/)).toBeVisible()
})
