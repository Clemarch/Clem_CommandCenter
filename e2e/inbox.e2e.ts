import { expect, openApp, test } from './fixtures'

test('Inbox (V0.48) : une capture rangée dans une note ET une liste, en un geste', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { captureInbox: (i: { kind: 'text'; text: string; source?: string }) => Promise<string> }
    await A.captureInbox({ kind: 'text', text: 'Cafe Chill à Ella : rooftop, curry délicieux. Prévoir du liquide, train Kandy–Ella en 2e classe.', source: 'reminders' })
  })
  await page.getByRole('button', { name: /^Inbox, 1 à trier/ }).click()
  const card = page.locator('article').filter({ hasText: 'Cafe Chill' })
  await card.getByRole('button', { name: 'Note', exact: true }).click()
  await card.getByRole('button', { name: 'Liste', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Courses' }).click()
  const ranger = card.getByRole('button', { name: /^Ranger : Note \+ Courses/ })
  await expect(ranger).toBeVisible()
  await expect(card.getByRole('button', { name: '✓ Note' })).toHaveAttribute('aria-pressed', 'true')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await ranger.click()
  await expect(page.getByRole('status')).toContainText('Rangé à 2 endroits')
  await expect(card).toBeHidden()
})
