import { expect, openApp, test } from './fixtures'

test('Fiche (V0.76) : ce que Jarvis a compris, l’origine de chaque information, et le choix entre deux suites', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    const S = (await load('/src/features/jarvis/proposalStore.ts')) as { announceProposal: (id: string) => void }
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis \n---\nAffiche : Les Nuits du Lac' })
    const envie = { commands: [{ kind: 'list', name: 'Envies' }, { kind: 'listAdd', listId: '', newList: true, items: ['Concert Les Nuits du Lac'] }], lines: ['Créer la liste « Envies »', 'Dans la nouvelle liste : Concert Les Nuits du Lac'], summary: 'Envies' }
    const tache = { commands: [{ kind: 'task', title: 'Prendre deux places pour Les Nuits du Lac', tags: [] }], lines: ['Tâche : Prendre deux places pour Les Nuits du Lac'], summary: 'Tâche' }
    await db.inbox.update(id, {
      autoTried: true,
      aiPlan: {
        ...envie, confidence: 0.7, choice: 0, choices: [{ label: 'Envie', ...envie }, { label: 'Prendre les places', ...tache }],
        doubts: ['Ce soir-là, tu as déjà « Dîner avec Paul ».'],
        fiche: { kind: 'evenement', title: 'Les Nuits du Lac', why: 'Tu gardes souvent les concerts à voir.', facts: [
          { label: 'Date', value: 'Samedi 13 février 2027, 20h30', from: 'deduit' }, { label: 'Prix', value: '28 €', from: 'lu' }, { label: 'Adresse', value: '3 quai du Lac, Annecy', from: 'web', url: 'https://nuits.example/infos' },
        ] },
      },
    })
    S.announceProposal(id)
  })
  const banner = page.getByRole('region', { name: 'Proposition de Jarvis' })
  await expect(banner).toContainText('Les Nuits du Lac')
  await expect(banner).toContainText('Envie · Prendre les places')
  // Rien ne s'applique à l'aveugle quand il y a un choix
  await expect(banner.getByRole('button', { name: 'Appliquer' })).toHaveCount(0)
  await banner.getByRole('button', { name: 'Voir' }).click()
  const sheet = page.getByRole('dialog')
  const fiche = sheet.getByRole('region', { name: 'Ce que Jarvis a compris' })
  await expect(fiche).toContainText('28 € lu')
  await expect(fiche).toContainText('20h30 déduit')
  await expect(fiche.getByRole('link', { name: 'trouvé sur le web : nuits.example' })).toHaveAttribute('href', 'https://nuits.example/infos')
  await expect(sheet.getByRole('button', { name: 'Appliquer les 2' })).toBeVisible()
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/fiche76.png` }) }
  await sheet.getByRole('button', { name: 'Prendre les places' }).click()
  await expect(sheet.getByRole('list', { name: 'Jarvis propose' })).toContainText('Prendre deux places')
  await sheet.getByRole('button', { name: 'Appliquer', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('status')).toContainText('Prendre deux places')
})
