import { expect, openApp, setMeta, test } from './fixtures'

test('V0.78 : l’Inbox se vide par groupes, et les adresses gardées reviennent à l’arrivée', async ({ page }) => {
  await openApp(page)
  const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  await setMeta(page, { trips: { t: { key: 't', title: 'Alpes', projectId: 'p', start: day(0), end: day(4), notes: {}, tasks: {}, importedAt: new Date().toISOString(), days: [
    { date: day(0), label: 'J1', title: 'Balade à Lyon', place: 'Lyon' }, { date: day(1), label: 'J2', title: 'Route vers Annecy', place: 'Annecy', sleep: 'Hôtel des Marmottes, rue Sommeiller' },
  ] } } })
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string>; createList: (n: string) => Promise<unknown>; addListItem: (l: string, t: string) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { listItems: { update: (id: string, x: unknown) => Promise<number> }; inbox: { update: (id: string, x: unknown) => Promise<number> }; lists: { filter: (f: (l: { name: string }) => boolean) => { first: () => Promise<{ id: string }> } } } }
    await A.createList('Lieux Annecy')
    const list = (await db.lists.filter((l) => l.name === 'Lieux Annecy').first()).id
    const put = async (t: string, address: string) => db.listItems.update(await A.addListItem(list, t), { kind: 'place', info: { address, hours: '8h–15h' } })
    await put('Café Nong', '12 rue du Lac, Annecy')
    await put('Boulangerie du Pont', '4 rue Sommeiller, Annecy')
    const wait = async (text: string, commands: unknown[]) => db.inbox.update(await A.captureInbox({ kind: 'text', text }), { autoTried: true, aiPlan: { commands, summary: text, confidence: 0.7 } })
    await wait('Fromagerie des Aravis', [{ kind: 'listAdd', listId: list, items: ['Fromagerie des Aravis'] }])
    await wait('Café Nong', [{ kind: 'listAdd', listId: list, items: ['Café Nong'] }])
    await wait('Appeler le garage', [{ kind: 'task', title: 'Appeler le garage', tags: [] }])
    await wait('Acheter un câble', [{ kind: 'task', title: 'Acheter un câble', tags: [] }])
  })
  const card = page.getByRole('region', { name: 'Adresses gardées' })
  await expect(card).toContainText('Tu arrives à Annecy demain')
  await card.getByRole('button').click()
  await expect(page.getByRole('dialog').getByRole('listitem').first()).toContainText('Boulangerie du Pont')
  await expect(page.getByRole('dialog').getByRole('listitem').first()).toContainText('près de ton hôtel')
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/adresses78.png` }) }
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()

  await page.getByRole('button', { name: /^Inbox/ }).first().click()
  const tidy = page.getByRole('region', { name: 'Vider l’Inbox' })
  await expect(tidy).toContainText('4 éléments, 3 décisions')
  await tidy.getByRole('button', { name: 'Vider l’Inbox' }).click()
  const sheet = page.getByRole('dialog')
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/vider78.png` }) }
  await sheet.getByRole('region', { name: 'À faire et à l’agenda' }).getByRole('checkbox').first().uncheck()
  await sheet.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await expect(sheet.getByRole('region', { name: 'À faire et à l’agenda' }).getByRole('checkbox')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Jeter' }).click()
  await expect(sheet.getByRole('region', { name: 'Périmé ou déjà gardé' })).toBeHidden()
})
