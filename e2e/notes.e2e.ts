import { expect, openApp, test } from './fixtures'

test('le raccourci « Nouvelle note » ouvre une note, gardée au retour', async ({ page }) => {
  await openApp(page, '?go=note')
  await page.getByRole('textbox', { name: 'Titre (facultatif)' }).fill('Idées cadeau Noël')
  await page.getByPlaceholder(/Écris librement/).fill('Un livre de cuisine finnoise')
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
    return A.createProject({ name: 'Week-end à Savon Linna', emoji: '🏖️', targetDate: new Date(Date.now() - 2 * 864e5).toISOString() })
  })
  await page.goto(`?go=project&id=${id}`)
  const review = page.getByLabel('Bilan du projet')
  await expect(review).toBeVisible()
  await review.getByRole('button', { name: 'Clore le projet' }).click()
  await expect(page.getByRole('status')).toContainText('Week-end à Savon Linna clos')
  await expect(review).toBeHidden()
})

test('V0.48 : trois notes d’un projet → « Réunir en carnet », puis une nouvelle note y entre en quittant', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { createProject: (p: { name: string; emoji?: string }) => Promise<string>; saveNote: (n: { title: string; body: string; projectId?: string }) => Promise<unknown> }
    const pid = await A.createProject({ name: 'Finlande', emoji: '🇹🇭' })
    await A.saveNote({ title: 'Visa', body: 'Exemption 60 jours', projectId: pid })
    await A.saveNote({ title: 'Lohi Keitto Iso Mari', body: 'Resto à Vanha Rauma', projectId: pid })
    await A.saveNote({ title: 'Temppeli Aukio', body: 'Temple à visiter, Vanha Rauma', projectId: pid })
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  const card = page.getByLabel('Carnet de projet proposé')
  await expect(card).toContainText('3 notes séparées')
  await card.getByRole('button', { name: 'Réunir en carnet' }).click()
  await expect(page.getByRole('status')).toContainText('3 notes réunies dans le carnet Finlande')
  await expect(card).toBeHidden()
  await page.getByText('📓 Carnet · Finlande').click()
  await expect(page.getByText('Sources · 3 notes d’origine')).toBeVisible()
  await expect(page.getByRole('heading', { name: '🍜 Où manger' })).toBeVisible()
  await page.getByRole('button', { name: 'Retour' }).click()
  // Une nouvelle note sans projet qui parle de Vanha Rauma entre dans le carnet en la quittant
  await page.goto('?go=note')
  await page.getByRole('textbox', { name: 'Titre (facultatif)' }).fill('Libraire française à vanha rauma')
  await page.getByPlaceholder(/Écris librement/).fill('Livres d’occasion, près de Punavuori')
  await page.getByRole('button', { name: 'Retour' }).click()
  await expect(page.getByRole('status')).toContainText('au carnet 🇹🇭 Finlande › À voir et à faire')
})
