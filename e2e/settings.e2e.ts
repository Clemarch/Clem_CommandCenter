import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

const PAGES = ['Jarvis', 'Ce que Jarvis sait de toi', 'Journée et tâches', 'Calendrier', 'Notifications', 'Données', 'État et coûts', 'Raccourcis et guides']

test('Réglages : un sommaire court, chaque page s’ouvre et revient', async ({ page }) => {
  await mockMailbox(page)
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  // Le sommaire signale aussi un démarrage lent : sans ces lancements rapides, une machine de test lente ferait échouer le parcours
  await page.evaluate(() => localStorage.setItem('cockpit.launches', JSON.stringify(Array.from({ length: 20 }, () => ({ at: new Date().toISOString(), ms: 500, v: 'test' })))))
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

test('Réglages : activer les relances par Bark et en essayer une', async ({ page }) => {
  await mockMailbox(page)
  const sent: string[] = []
  await page.route(`${BOX}/push/**`, async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method()
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }
    if (method === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
    if (path === '/push/bark' && method === 'POST') { sent.push(r.request().postDataJSON().kind); return r.fulfill({ json: { ok: true }, headers: cors }) }
    return r.fulfill({ json: path === '/push/bark' ? { ready: true, cipher: 'ok' } : { ok: true, bark: true }, headers: cors })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.locator('main nav').getByRole('button', { name: /^Notifications/ }).click()
  await page.getByText('Relances urgentes (Bark)').click()
  await page.getByRole('button', { name: 'Activer les relances par Bark' }).click()
  await expect(page.getByRole('status')).toHaveText('Relances confiées à Bark, chiffrées.')
  await expect(page.getByRole('checkbox', { name: /Rappels ne sonne plus/ })).toBeChecked()
  await page.getByRole('button', { name: 'Essayer : Critique' }).click()
  await expect(page.getByRole('status')).toHaveText('Essai « Critique » envoyé')
  expect(sent).toEqual(['critique'])
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })
})
