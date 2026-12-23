import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

const PAGES = ['Jarvis', 'Ce que Jarvis sait de toi', 'Journée et tâches', 'Calendrier', 'Notifications', 'Données', 'État et coûts', 'Raccourcis et guides']

test('Réglages : un sommaire court, chaque page s’ouvre et revient', async ({ page }) => {
  await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await expect(page.getByText('Tout fonctionne')).toBeVisible()
  // Le sommaire ne doit pas redevenir la longue page d'avant (7 085 px)
  expect(await page.locator('main').evaluate((m) => m.scrollHeight)).toBeLessThan(1000)
  for (const name of PAGES) {
    await page.locator('main nav').getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    await page.getByRole('button', { name: 'Retour' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Réglages' })).toBeVisible()
  }
})

test('Réglages : un problème remonte dans le sommaire et mène à sa page', async ({ page }) => {
  await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test', aiPausedUntil: '2999-01-01T00:00:00.000Z', aiLastError: 'Clé refusée' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await expect(page.getByText('Tout fonctionne')).toBeHidden()
  await page.getByText('IA en pause').click()
  await page.getByRole('button', { name: 'Tester l’IA', exact: true }).click()
  await expect(page.getByText('IA en pause')).toBeHidden()
})
