import { expect, openApp, setMeta, test } from './fixtures'
import type { Page } from '@playwright/test'

const BOX = 'https://box.example.dev'
const shot = async (page: Page, name: string) => { if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) } }
const load = (page: Page, fn: string) => page.evaluate(async (body) => {
  const at = (path: string) => import(/* @vite-ignore */ path)
  const A = await at('/src/domain/actions/index.ts')
  const { db } = await at('/src/db/schema.ts')
  return new Function('A', 'db', `return (async () => { ${body} })()`)(A, db) as unknown
}, fn)

test('Titres clairs (V0.81) : une tâche illisible est réécrite seule, et le bandeau se glisse pour l’enlever', async ({ page }) => {
  await page.route(`${BOX}/**`, async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (!route.request().url().endsWith('/ai/chat') || !(route.request().postData() ?? '').includes('ONX Ticket')) return route.fulfill({ status: 404, headers: cors, body: '' })
    await route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ content: JSON.stringify({ titles: [{ n: 1, title: 'Réserver le train pour Ait Baha' }] }) }) })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  await load(page, "await A.createTask({ title: 'Application ONX Ticket, gare, ou bureau de la vieille ville', details: 'Train pour Ait Baha, le 2 janvier' })")
  await page.reload()
  const toast = page.locator('.toast')
  await expect(toast).toContainText('Réserver le train pour Ait Baha', { timeout: 20_000 })
  await shot(page, 'titre')
  const box = (await toast.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(120, y)
  await page.mouse.down()
  await page.mouse.move(170, y, { steps: 4 })
  await page.mouse.move(260, y, { steps: 4 })
  await shot(page, 'glisse')
  await page.mouse.up()
  await expect(toast).toBeHidden({ timeout: 1000 })
  expect(await load(page, 'return (await db.tasks.filter((t) => /Ait Baha/.test(t.title)).first()).title')).toBe('Réserver le train pour Ait Baha')
})

test('Élément de liste (V0.81) : on y colle ce qu’on veut, et le lien s’ouvre', async ({ page }) => {
  await openApp(page)
  await load(page, "const l = await A.createList('Cadeaux Zoé'); await A.addListItem(l, 'Colorier les Alpes et la mer', { url: 'https://www.instagram.com/p/Dcolor1/', summary: 'Deux livres de coloriage' })")
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
  await page.getByText('Cadeaux Zoé').first().click()
  await page.getByText('Colorier les Alpes et la mer').click()
  await page.getByLabel('Description').fill('Deux albums sur papier cartonné.\n- Colorier les Alpes\n- Colorier la mer')
  await page.getByLabel('Nom').fill('Livres de coloriage pour Zoé')
  await expect(page.getByRole('link', { name: /Ouvrir .*instagram/ })).toHaveAttribute('href', 'https://www.instagram.com/p/Dcolor1/')
  await shot(page, 'element')
  await page.reload()
  expect(await load(page, 'return (await db.listItems.filter((i) => /Zoé/.test(i.text)).first()).notes')).toContain('papier cartonné')
})
