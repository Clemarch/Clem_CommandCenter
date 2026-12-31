import { expect, openApp, test } from './fixtures'

test('V1.01 : deux partages pour une même nouvelle liste ne la créent qu’une fois', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    for (const [i, item] of ['Le Phare', 'Les Marées'].entries()) {
      const id = await A.captureInbox({ kind: 'text', text: `Vidéo ${i + 1}` })
      const commands = [{ kind: 'list', name: 'Jeux à tester' }, { kind: 'listAdd', listId: '', newList: true, items: [item] }]
      const lines = ['Créer la liste « Jeux à tester »', `Dans la nouvelle liste : ${item}`]
      await db.inbox.update(id, { autoTried: true, createdAt: `2026-01-01T00:00:0${i}.000Z`, aiPlan: { commands, lines, summary: lines.join(' + '), confidence: 0.7 } })
    }
  })
  await page.getByRole('button', { name: /Inbox/ }).first().click()
  // À gauche, loin des boutons flottants
  const tap = async (name: string) => {
    const b = page.getByRole('button', { name, exact: true })
    await b.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.waitForTimeout(300)
    await b.click({ position: { x: 30, y: 12 } })
  }
  const cards = page.getByRole('list', { name: 'Jarvis propose' })
  await expect(cards).toHaveCount(2)
  const first = cards.filter({ hasText: 'Le Phare' })
  const second = cards.filter({ hasText: 'Les Marées' })
  await expect(first).toContainText('Créer la liste')
  await expect(second).not.toContainText('Créer la liste')
  await expect(page.getByText('elle ne sera créée qu’une fois')).toBeVisible()
  if (process.env.SHOT_DIR) { await second.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/avant.png` }) }
  await tap('Appliquer les 2')
  await expect(cards).toHaveCount(1)
  await expect(second).toContainText('Ajouter à Jeux à tester')
  await expect(second).not.toContainText('nouvelle')
  await expect(page.getByText('elle ne sera créée qu’une fois')).toHaveCount(0)
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/apres.png` }) }
  await tap('Appliquer')
  await expect(cards).toHaveCount(0)
  const names = await page.evaluate(async () => {
    const path = '/src/db/schema.ts'
    const { db } = (await import(/* @vite-ignore */ path)) as { db: { lists: { toArray: () => Promise<Array<{ name: string }>> } } }
    return (await db.lists.toArray()).map((l) => l.name)
  })
  expect(names.filter((n) => n === 'Jeux à tester')).toHaveLength(1)
})
