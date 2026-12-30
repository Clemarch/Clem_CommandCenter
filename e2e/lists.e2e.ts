import type { Page } from '@playwright/test'
import { expect, openApp, test } from './fixtures'

/** 240 listes inventées, écrites d'un bloc. */
async function seed(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const schema = '/src/db/schema.ts'
    const { db } = await import(/* @vite-ignore */ schema)
    const who = ['Camille', 'Sacha', 'Alix', 'Charlie', 'Noa', 'Eden', 'Lou', 'Maxence', 'Robin', 'Andrea']
    const where = ['Portugal', 'Japon', 'Islande', 'Grèce', 'Pérou', 'Norvège', 'Maroc', 'Italie', 'Canada', 'Écosse']
    const names = [
      ...who.flatMap((w) => [`Cadeaux ${w}`, `Anniversaire ${w}`, `Livres prêtés à ${w}`]),
      ...where.flatMap((w) => [`Recommandations ${w}`, `Restos ${w}`, `Valise ${w}`]),
      'Idées déco', 'Musique à écouter', 'Outils IA à tester', 'Tutos dessin', 'Course à pied',
      ...Array.from({ length: 173 }, (_, i) => `Divers ${i + 1}`),
    ]
    const at = (i: number) => new Date(Date.now() - i * 3_600_000).toISOString()
    const base = (i: number) => ({ createdAt: at(i), updatedAt: at(i) })
    await db.lists.bulkAdd(names.map((name, i) => ({ id: `l${i}`, name, slug: `essai-${i}`, order: i + 10, builtIn: false, mirrorToReminders: false, ...base(i) })))
    const kinds = ['book', 'link', 'product', 'place']
    await db.listItems.bulkAdd(names.flatMap((_, i) => Array.from({ length: i % 5 }, (_, j) => ({ id: `i${i}-${j}`, listId: `l${i}`, text: `Trouvaille ${i}-${j}`, kind: kinds[j % 4], done: false, order: j, ...base(i) }))))
    await db.listItems.add({ id: 'bd', listId: 'l0', text: 'BD : Le Grand Large', kind: 'book', url: 'https://example.com/bd', info: { price: '24 €', where: 'en librairie' }, done: false, order: 99, ...base(0) })
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
}

test('V1.00 : parmi des centaines de listes, un cadeau se retrouve en quelques lettres', async ({ page }) => {
  await openApp(page)
  await seed(page)
  const search = page.getByRole('searchbox', { name: 'Rechercher dans les listes' })
  await search.fill('kdo camille bd')
  await expect(page.getByRole('status').filter({ hasText: '1 liste' })).toBeVisible()
  await expect(page.getByRole('button', { name: /BD : Le Grand Large/ })).toContainText('24 € · en librairie')
  await page.getByRole('button', { name: /BD : Le Grand Large/ }).click()
  // L'élément s'ouvre, prêt à servir ; au retour, la recherche est toujours là
  await expect(page.getByRole('link', { name: /Ouvrir example.com/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Retour' }).first().click()
  await expect(search).toHaveValue('kdo camille bd')
})

test('V1.00 : par thème, un aperçu de chacun ; un thème s’ouvre en entier, et le tri est gardé', async ({ page }) => {
  await openApp(page)
  await seed(page)
  const gifts = page.getByRole('region', { name: 'Cadeaux' })
  await expect(gifts.getByRole('button')).toHaveCount(5)
  await gifts.getByRole('button', { name: /^Voir les 21 listes/ }).click()
  await expect(gifts.getByRole('button')).toHaveCount(21)
  await expect(page.getByRole('region', { name: 'Autres' })).toHaveCount(0)
  await page.getByRole('group', { name: 'Thèmes' }).getByRole('button', { name: /Toutes/ }).click()
  await page.getByLabel('Ranger :').selectOption('alpha')
  await expect(page.getByRole('region', { name: 'V', exact: true })).toContainText('Valise Japon')
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
  await expect(page.getByLabel('Ranger :')).toHaveValue('alpha')
})

test('V1.00 : le thème d’une liste se corrige dans la liste', async ({ page }) => {
  await openApp(page)
  await seed(page)
  await page.getByRole('searchbox').fill('divers 1 ')
  await page.getByRole('button', { name: /^Divers 1Vide|^Divers 1 ?\d/ }).first().click()
  await page.getByLabel('Thème').selectOption('gifts')
  await page.getByRole('button', { name: 'Retour' }).first().click()
  await page.getByRole('searchbox').fill('')
  await expect(page.getByRole('region', { name: 'Cadeaux' }).getByRole('button', { name: 'Voir les 22 listes' })).toBeVisible()
})
