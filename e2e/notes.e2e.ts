import { expect, openApp, test } from './fixtures'

test('le raccourci « Nouvelle note » ouvre une note, gardée au retour', async ({ page }) => {
  await openApp(page, '?go=note')
  await page.getByRole('textbox', { name: 'Titre (facultatif)' }).fill('Idées cadeau Noël')
  await page.getByPlaceholder(/Écris librement/).fill('Un livre de cuisine thaïe')
  await page.getByRole('button', { name: 'Retour' }).click()
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await expect(page.getByText('Idées cadeau Noël')).toBeVisible()
  await page.getByRole('tab', { name: 'Par projet' }).click()
  await expect(page.getByRole('tab', { name: 'Par projet' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('Idées cadeau Noël')).toBeVisible()
})

test('une capture claire est rangée tout de suite, avec Annuler', async ({ page }) => {
  await openApp(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Capturer' }).click()
  const sheet = page.getByRole('dialog', { name: 'Capture' })
  await sheet.getByRole('textbox').fill('dentiste jeudi 14h')
  await sheet.getByRole('button', { name: 'Capturer' }).click()
  await expect(page.getByRole('status')).toContainText(/dentiste/i)
  await expect(page.getByRole('status').getByRole('button', { name: 'Annuler' })).toBeVisible()
})

test('projet dont la fin est passée : le bilan, puis clore en un geste', async ({ page }) => {
  await openApp(page)
  const id = await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { createProject: (p: { name: string; emoji?: string; targetDate?: string }) => Promise<string> }
    return A.createProject({ name: 'Week-end à Hua Hin', emoji: '🏖️', targetDate: new Date(Date.now() - 2 * 864e5).toISOString() })
  })
  await page.goto(`?go=project&id=${id}`)
  const review = page.getByLabel('Bilan du projet')
  await expect(review).toBeVisible()
  await review.getByRole('button', { name: 'Clore le projet' }).click()
  await expect(page.getByRole('status')).toContainText('Week-end à Hua Hin clos')
  await expect(review).toBeHidden()
})
