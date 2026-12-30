import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

test('V0.80 : confier une mission, valider son plan, la suivre et reprendre le résultat', async ({ page }) => {
  await mockMailbox(page)
  const at = new Date().toISOString()
  const steps = ['Chercher les hôtels du 4 janvier', 'Lire les avis récents', 'Comparer et conclure']
  type State = 'plan' | 'running' | 'done'
  let m: Record<string, unknown> | null = null
  const posted: string[] = []
  const show = (state: State, marks: string[], more: object = {}) => ({ id: 'm1', at, ask: 'Trouve 3 hôtels à Annecy, moins de 40 €', title: 'Hôtels à Annecy', state, steps: steps.map((text, i) => ({ text, state: marks[i] })), usd: 0.03, searches: 0, estimate: 0.14, question: 'Avec petit-déjeuner ?', ...more })
  await page.route(`${BOX}/mission/**`, (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(req.url()).pathname.split('/').pop()!
    const json = (o: unknown) => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(o) })
    if (path === 'list') return json({ missions: m ? [m] : [], month: { usd: 0.42, cap: 4, all: 2.1, allCap: 10 } })
    posted.push(path)
    if (path === 'new') m = show('plan', ['todo', 'todo', 'todo'])
    if (path === 'revise') m = { ...show('plan', ['todo', 'todo', 'todo']), title: 'Hôtels au centre' }
    if (path === 'start') m = show('running', ['done', 'doing', 'todo'])
    if (path === 'answer') m = { ...m, answer: 'Oui' }
    return json(m)
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 't' })
  await page.goto('./?go=mission')
  await page.getByRole('textbox', { name: 'Ta mission' }).fill('Trouve 3 hôtels à Annecy, moins de 40 €')
  await page.getByRole('button', { name: 'Préparer le plan' }).click()
  await expect(page.getByText('Environ 0,14 $')).toBeVisible()
  await expect(page.getByText('Lire les avis récents')).toBeVisible()
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/mission-plan.png`, fullPage: true }) }
  await page.getByRole('button', { name: 'Corriger', exact: true }).click()
  await page.getByLabel('Que faut-il changer ?').fill('Plutôt au centre')
  await page.getByRole('button', { name: 'Corriger le plan' }).click()
  await expect(page.getByText('Hôtels au centre')).toBeVisible()

  await page.getByRole('button', { name: 'Lancer', exact: true }).click()
  await expect(page.getByText('En cours, tu peux fermer l’app')).toBeVisible()
  await page.getByLabel('Avec petit-déjeuner ?').fill('Oui')
  await page.getByRole('button', { name: 'Répondre' }).click()
  await expect(page.getByLabel('Avec petit-déjeuner ?')).toHaveCount(0)

  m = { ...show('done', ['done', 'done', 'done']), answer: 'Oui', usd: 0.17, endedAt: at, sources: ['https://ok.example/lac', 'https://avis.example/annecy'], result: {
    pick: 'Je te conseille l’Hôtel du Lac : le moins cher, et au calme.', why: 'Les avis récents parlent de chambres propres.', plan: [], unverified: ['Prix et disponibilité à confirmer sur le site.'],
    table: { cols: ['Prix', 'Quartier', 'Avis'], rows: [{ name: 'Hôtel du Lac', cells: ['32 €', 'Vieille ville', '8,7/10'], url: 'https://ok.example/lac' }, { name: 'Auberge des Tilleuls', cells: ['38 €', 'Gare', '8,1/10'] }] },
    actions: [{ type: 'task', title: 'Réserver l’Hôtel du Lac' }, { type: 'place', name: 'Hôtel du Lac', list: 'Hôtels' }] } }
  const card = page.getByRole('article', { name: /^Mission : / })
  // La page relève toute seule la fin de la mission
  await expect(card).toContainText('Terminée, 0,17 $', { timeout: 15_000 })
  await expect(card.getByRole('link', { name: 'Hôtel du Lac' })).toHaveAttribute('href', 'https://ok.example/lac')
  await expect(card).toContainText('Prix et disponibilité à confirmer')
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/mission-fin.png`, fullPage: true }) }
  await card.getByRole('button', { name: 'Ajouter : Tâche : Réserver l’Hôtel du Lac' }).click()
  await expect(card.getByText('Ajouté', { exact: true })).toBeVisible()
  expect(posted).toEqual(['new', 'revise', 'start', 'answer'])
})
