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
  const sent: string[] = [], plans: string[] = []
  await page.route(`${BOX}/push/**`, async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method()
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }
    if (method === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
    if (path === '/push/bark' && method === 'POST') { sent.push(r.request().postDataJSON().kind); return r.fulfill({ json: { ok: true }, headers: cors }) }
    if (path === '/push/schedule') plans.push(r.request().postData() ?? '')
    return r.fulfill({ json: path === '/push/bark' ? { ready: true, cipher: 'ok', waiting: 4, next: '2026-12-24T19:00:00', last: { at: '2026-12-24T14:00:00', kind: 'urgente', ok: true }, cronAt: new Date().toISOString() } : { ok: true, bark: true }, headers: cors })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'test' })
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.locator('main nav').getByRole('button', { name: /^Notifications/ }).click()
  await page.getByText('Qui fait sonner tes tâches').click()
  await expect(page.getByRole('radio', { name: 'Rappels' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('radio', { name: 'Bark' }).click()
  await expect(page.getByRole('status')).toHaveText('Relances confiées à Bark, chiffrées.')
  await expect(page.getByRole('checkbox', { name: /Rappels ne sonne plus/ })).toBeChecked()
  await expect(page.getByRole('list', { name: 'État des relances' })).toContainText(/Prochaine relance : .*24.* · 4 prévues/)
  await page.getByRole('radio', { name: 'Coupé' }).click()
  await expect(page.getByRole('radio', { name: 'Coupé' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Essayer : Critique' }).click()
  await expect(page.getByRole('status')).toHaveText('Essai « Critique » envoyé')
  expect(sent).toEqual(['critique'])
  await page.getByRole('button', { name: 'Essayer une vraie relance (1 min)' }).click()
  await expect(page.getByRole('status')).toContainText('Verrouille l’iPhone')
  // Une tâche créée part au serveur dans les secondes qui suivent, sans attendre la synchro
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { createTask: (t: object) => Promise<unknown> }
    await A.createTask({ title: 'Appeler la banque', urgency: 2, dueAt: new Date(Date.now() + 10 * 60_000).toISOString() })
  })
  await expect.poll(() => plans.some((p) => p.includes('Appeler la banque')), { timeout: 5000 }).toBe(true)
  // Retour à Rappels : la file du serveur est vidée, puis Cockpit Sync est proposé
  await page.getByRole('radio', { name: 'Rappels' }).click()
  await expect(page.getByRole('link', { name: 'Lancer Cockpit Sync' })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Rappels fait sonner')
  expect(plans.some((p) => p === '{"items":[]}')).toBe(true)
  // V0.85 : les plus urgentes en cartes Rappels
  await page.getByRole('radio', { name: 'Cartes' }).click()
  await expect(page.getByRole('status')).toContainText('Cartes activées')
  await expect(page.getByRole('radio', { name: 'Cartes' })).toHaveAttribute('aria-checked', 'true')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })
})
