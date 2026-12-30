import { expect, openApp, setMeta, test } from './fixtures'

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

test('V0.99 : les liens Instagram sont relus, avec le coût d’abord, et tout s’annule', async ({ page }) => {
  await page.route('https://box.example/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const json = (v: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v), headers: cors })
    const url = new URL(req.url())
    if (url.pathname === '/read') return json({ url: JSON.parse(req.postData()!).url, kind: 'instagram', media: 'reel', title: 'Reel de @lumen.test', description: '@lumen.test', text: 'Légende : la lampe de lecture pliable de Boutique Lumen, à 39 €, idéale à offrir aux grands lecteurs.' })
    if (url.pathname === '/ai/chat') {
      const sys = JSON.parse(req.postData()!).messages[0].content as string
      return json({ content: sys.includes('Tu ranges un élément') ? JSON.stringify({ title: 'Lampe lecture pliable', kind: 'product', summary: 'Une lampe de lecture qui se plie.', price: '39 €', where: 'Boutique Lumen' })
        : sys.includes('Tu fais le récap') ? '# Chat en 5 traits\nEn bref : une méthode simple.\n## À retenir\n- Commencer par la moustache' : '{}' })
    }
    return url.pathname.startsWith('/box/') ? json({ cursor: 0, entries: [] }) : json({})
  })
  await openApp(page)
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { createList: (n: string) => Promise<string>; createProject: (p: { name: string }) => Promise<string>; addListItem: (l: string, t: string, x: unknown) => Promise<string>; saveNote: (n: unknown) => Promise<unknown> }
    const N = (await load('/src/domain/notes/notebook.ts')) as { createNotebook: (id: string) => Promise<unknown> }
    const l = await A.createList('Cadeaux Test')
    await A.addListItem(l, 'Une super lampe à offrir à quelqu’un qui adore lire le soir', { url: 'https://www.instagram.com/reel/Item1/', kind: 'link' })
    const p = await A.createProject({ name: 'Dessin' })
    await A.saveNote({ title: 'Jarvis --- [Reel Instagram : Titre : Reel de @atelier.test Site : Instagram', projectId: p, body: 'Jarvis\n---\n[Reel Instagram : https://www.instagram.com/reel/Raw01/]\nTitre : Reel de @atelier.test\nSite : Instagram\nDescription : @atelier.test\nLégende : Dessiner un chat en 5 traits. Commente REQUIN.' })
    await N.createNotebook(p)
  })
  await setMeta(page, { syncUrl: 'https://box.example', syncToken: 'k' })
  const shot = async (name: string) => { if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) } }

  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await page.getByRole('region', { name: 'Liens Instagram à relire' }).getByRole('button', { name: 'Voir' }).click()
  await expect(page.getByText('1 lien dans tes listes')).toBeVisible()
  await expect(page.getByText('1 passage de tes notes et carnets')).toBeVisible()
  await expect(page.getByText(/Coût estimé/)).toBeVisible()
  await shot('avant')
  await page.getByRole('button', { name: 'Relire et raccourcir' }).click()
  const changes = page.getByRole('region', { name: 'Changements' })
  await expect(changes.getByRole('article')).toHaveCount(2)
  await expect(page.getByText('Tout est relu.')).toBeVisible()
  await expect(changes).toContainText('Lampe lecture pliable')
  await expect(changes).toContainText('Chat en 5 traits')
  await shot('apres')
  const lamp = changes.getByRole('article').filter({ hasText: 'Lampe lecture pliable' })
  await lamp.getByRole('button', { name: 'Voir l’avant' }).click()
  await expect(lamp.locator('dl')).toContainText('Une super lampe à offrir')
  await changes.getByRole('article').filter({ hasText: 'Chat' }).getByRole('button', { name: 'Ouvrir' }).click()
  await expect(page.getByText('Commencer par la moustache')).toBeVisible()
  await shot('carnet')
  await page.getByRole('button', { name: 'Retour' }).first().click()
  page.once('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Tout annuler' }).click()
  await expect(changes.getByText('Annulé', { exact: true })).toHaveCount(2)
})
