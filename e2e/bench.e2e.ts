import { BOX, mockMailbox } from './mailbox'
import { expect, openApp, setMeta, test } from './fixtures'

const shot = process.env.SHOT_DIR
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

/** V0.75 : le banc d'essai suit le vrai chemin de l'app, dans son propre fil, sans rien créer dans le Cockpit. */
test('Banc d’essai : 70 cas rejoués, un score clair, rien n’est créé', async ({ page }) => {
  test.setTimeout(90_000)
  await mockMailbox(page)
  const asked: string[] = []
  await page.route(`${BOX}/ai/chat`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    asked.push(route.request().postData() ?? '')
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify({ confidence: 0.95, actions: [{ type: 'task', title: 'Appeler le plombier', due: '2027-03-11T11:00' }] }) } })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  const count = () => page.evaluate(async () => { const path = '/src/db/schema.ts'; const { db } = (await import(/* @vite-ignore */ path)) as { db: { tasks: { count: () => Promise<number> }; notes: { count: () => Promise<number> } } }; return [await db.tasks.count(), await db.notes.count()] })
  const before = await count()
  await page.getByRole('button', { name: 'Réglages' }).first().click()
  await page.locator('main nav').getByRole('button', { name: /^État et coûts/ }).click()
  await page.getByText('Banc d’essai', { exact: true }).click()
  await page.getByRole('button', { name: /Tester Auto/ }).click()
  await expect(page.getByLabel('Dernier essai')).toBeVisible({ timeout: 75_000 })
  await expect(page.getByLabel('Dernier essai')).toContainText('Demandes')
  await expect(page.getByLabel('Dernier essai')).toContainText('/38')
  await expect(page.getByLabel('Dernier essai')).not.toContainText('Non comptés')
  await page.getByText(/Voir ce qui ne va pas/).click()
  if (shot) { await page.getByLabel('Dernier essai').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${shot}/banc.png` }) }
  expect(asked.length).toBeGreaterThan(30)
  expect(asked.every((b) => b.includes('"bench":true'))).toBe(true)
  // L'horloge de l'essai est celle des cas, pas celle de l'appareil
  expect(asked.some((b) => b.includes('2027'))).toBe(true)
  expect(await count()).toEqual(before)
})

/** V0.75 : la réponse s'écrit au fur et à mesure ; l'IA trop lente le dit et se relance d'un toucher. */
test('Jarvis : une IA trop lente le dit, « Réessayer » refait la même demande', async ({ page }) => {
  await mockMailbox(page)
  let n = 0
  await page.route(`${BOX}/ai/chat`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (!(route.request().postData() ?? '').includes('"feature":"commande"')) return route.fulfill({ status: 200, headers, json: { content: '{}' } })
    if (n++ === 0) return route.fulfill({ status: 504, headers, body: 'IA (Claude) : réponse trop lente' })
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify({ confidence: 0.95, actions: [{ type: 'project', name: 'Verger' }, { type: 'task', title: 'Choisir les arbres', project: 'NEW' }] }) } })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  await page.evaluate(async () => { const path = '/src/features/jarvis/JarvisChat.tsx'; ((await import(/* @vite-ignore */ path)) as { openJarvis: () => void }).openJarvis() })
  const chat = page.getByRole('dialog')
  await chat.getByRole('textbox').last().fill('mets sur pied un verger puis choisis les arbres')
  await chat.getByRole('button', { name: /envoyer/i }).click()
  await expect(chat.getByText('L’IA a mis trop de temps à répondre. Je n’ai rien changé.')).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}/lent.png` })
  await chat.getByRole('button', { name: 'Réessayer' }).click()
  await expect(chat.getByText(/Projet créé/).first()).toBeVisible()
  await chat.getByRole('button', { name: 'Garder comme exemple' }).click()
  await expect(page.getByText('Gardé comme exemple, sur cet appareil seulement')).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}/exemple.png` })
})
