import type { Page } from '@playwright/test'
import { expect, openApp, test } from './fixtures'

/** Un projet avec une date, une tâche et un carnet rempli, écrit comme le fait l'app. */
async function seed(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const schema = '/src/db/schema.ts'
    const A = await import(/* @vite-ignore */ path)
    const { db } = await import(/* @vite-ignore */ schema)
    const id = await A.createProject({ name: 'Week-end à Porto' })
    await A.updateProject(id, { targetDate: new Date(Date.now() + 6 * 86_400_000).toISOString() })
    await A.createTask({ title: 'Réserver le train', projectId: id })
    const now = new Date().toISOString()
    await db.notes.add({ id: 'carnet', title: 'Carnet Porto', body: '## 🍜 Où manger\n\n### Casa Guedes\n_1 mai_\n\nSandwich au porc\n', notebook: true, projectId: id, tags: [], attachmentIds: [], keywords: [], createdAt: now, updatedAt: now })
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
}

test('la page projet choisit sa présentation, et l’aperçu permet d’en changer', async ({ page }) => {
  await openApp(page)
  await seed(page)
  await page.getByRole('button', { name: /Week-end à Porto/ }).click()
  await expect(page.getByRole('heading', { name: 'Il manque 1 chose' })).toBeVisible()

  await page.getByRole('button', { name: 'Réglages du projet' }).click()
  await page.getByRole('button', { name: /Présentation.*Automatique/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Présentation du projet' })
  await expect(sheet).toContainText('Choix automatique : « Préparatifs »')
  // Rien n'est enregistré tant que l'aperçu n'est pas choisi
  await sheet.getByRole('button', { name: 'Aperçu : Chantier' }).press('Enter')
  await expect(sheet.getByText('L’étape en cours et la prochaine chose utile')).toBeVisible()
  await sheet.getByRole('button', { name: 'Choisir celle-ci' }).click()
  await expect(page.getByRole('heading', { name: 'La prochaine chose utile' })).toBeVisible()
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('heading', { name: 'Il manque 1 chose' })).toBeVisible()
})

test('ajouter depuis le projet, et ouvrir une rubrique du carnet sur place', async ({ page }) => {
  await openApp(page)
  await seed(page)
  await page.getByRole('button', { name: /Week-end à Porto/ }).click()
  await page.getByPlaceholder(/Ajouter à Week-end à Porto/).fill('Imprimer les billets')
  await page.getByRole('button', { name: /^Ajouter/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Il manque 2 choses' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Imprimer les billets', exact: true })).toBeVisible()

  await page.getByRole('button', { name: /Où manger/ }).click()
  await expect(page.getByRole('dialog', { name: 'Où manger' })).toContainText('Sandwich au porc')
})

test('les listes restent dans l’onglet Projets, à un geste', async ({ page }) => {
  await openApp(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Listes' })).toBeVisible()
  await page.getByRole('button', { name: 'Nouvelle liste' }).click()
  await expect(page.getByRole('textbox').first()).toBeVisible()
})

test('V0.91 : chaque liste dit à quel projet elle est rattachée', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    const porto = await A.createProject({ name: 'Week-end à Porto', emoji: '🇵🇹' })
    await A.createList('Restos à tester', porto)
    await A.createList('Films à voir')
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
  await expect(page.getByRole('button', { name: /Restos à tester/ })).toContainText('Projet : 🇵🇹 Week-end à Porto')
  await expect(page.getByRole('button', { name: /Films à voir/ })).not.toContainText('Projet')
})

test('V0.54 : le projet daté passe devant, et ce qui parle d’un autre pays est rangé ailleurs en un geste', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString()
    const loisir = await A.createProject({ name: 'Loisir' })
    await A.createTask({ title: 'Prendre un billet', projectId: loisir })
    const finnois = await A.createProject({ name: 'Finlande' })
    await A.createTask({ title: 'Réserver le bus de Vanha Porvoo', projectId: finnois, hardDeadline: day(2) })
    await A.createTask({ title: 'Réserver une guesthouse à Tafraout', projectId: finnois, hardDeadline: day(3) })
    await A.saveNote({ title: 'Dessin au stylo', body: 'hachures', projectId: loisir })
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Projets' }).click()
  await expect(page.getByRole('region', { name: 'Maintenant' })).toContainText('Finlande')
  await expect(page.getByRole('region', { name: 'Maintenant' })).not.toContainText('Loisir')
  await expect(page.getByRole('region', { name: 'En cours' })).toContainText('Loisir')

  await page.getByRole('button', { name: /^Finlande/ }).click()
  const apart = page.getByRole('region', { name: 'À part : Maroc' })
  await expect(apart).toContainText('Tafraout')
  await apart.getByRole('button', { name: 'Créer le projet' }).click()
  await expect(apart).toHaveCount(0)
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(apart).toContainText('Tafraout')
})
