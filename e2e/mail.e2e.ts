import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

test('e-mails : déplier, lire en entier, classer en indésirable', async ({ page }) => {
  const calls = await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.getByRole('navigation', { name: 'Pages des réglages' }).getByRole('button', { name: 'E-mails' }).click()

  await page.getByText('Projet de groupe').click()
  await expect(page.getByRole('button', { name: 'Tâche…' })).toBeVisible()
  // V0.39 : les gestes moins courants attendent derrière « Plus »
  await page.getByRole('button', { name: 'Plus', exact: true }).click()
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
  await page.getByRole('navigation', { name: 'Pages des réglages' }).getByRole('button', { name: 'E-mails' }).click()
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
  // Des démarrages rapides déjà notés : la carte ne doit pas dépendre de la vitesse de la machine de test
  await page.evaluate(() => localStorage.setItem('cockpit.launches', JSON.stringify(Array.from({ length: 5 }, () => ({ at: '2026-01-05T08:00:00.000Z', ms: 400, v: 'test' })))))
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  const card = page.getByRole('region', { name: 'État du Cockpit' })
  await expect(card.getByText('Tout fonctionne')).toBeVisible()
  await expect(card.getByText(/IA 1,20 \$ ce mois/)).toBeVisible()
  await card.getByText('Tout fonctionne').click()
  await expect(card.getByText('IA : 1,20 $ ce mois')).toBeVisible()
  await expect(card.getByText('E-mails : 1/1 boîte OK')).toBeVisible()
  await expect(card.getByText('Synchro')).toBeVisible()
  await expect(card.getByText(/^Dernière/)).toBeVisible()
})

test('dossiers de la boîte : proposés à l’ouverture, et Spam repart tout seul une fois le dossier choisi', async ({ page }) => {
  const calls = await mockMailbox(page, { unmapped: true })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.getByRole('navigation', { name: 'Pages des réglages' }).getByRole('button', { name: 'E-mails' }).click()
  // Première ouverture d'une boîte sans dossiers choisis : l'écran s'ouvre seul, avec ce qui est deviné
  const sheet = page.getByRole('dialog', { name: 'Dossiers de La Poste' })
  await expect(sheet.getByLabel('Dossier pour Corbeille')).toHaveValue('Corbeille')
  await sheet.getByRole('button', { name: 'Plus tard' }).click()
  await expect(sheet).toBeHidden()
  // Spam échoue faute de dossier : l'écran revient, on choisit, l'action repart
  await page.getByText('Projet de groupe').click()
  await page.getByRole('button', { name: 'Spam', exact: true }).first().click()
  await expect(sheet).toBeVisible()
  await sheet.getByLabel('Dossier pour Spam').selectOption('QUARANTAINE')
  // V0.38 : « À lire » proposé à la création, pour que la Réception de la boîte suive le tri du Cockpit
  await expect(sheet.getByLabel('Dossier pour À lire')).toHaveValue('\u0000create')
  await sheet.getByRole('button', { name: 'Enregistrer' }).click()
  await expect.poll(() => calls.filter((c) => c.url === '/mail/act' && /"spam"/.test(c.body ?? '')).length).toBe(2)
  expect(calls.find((c) => c.url === '/mail/folders/save')?.body).toContain('"junk":"QUARANTAINE"')
  expect(calls.find((c) => c.url === '/mail/folders/save')?.body).toContain('"createAside":true')
  await expect(page.getByText(/1 indésirable/)).toBeVisible()
})
