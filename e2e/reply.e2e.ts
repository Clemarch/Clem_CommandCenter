import { expect, openApp, setMeta, test } from './fixtures'

const BOX = 'https://box.example.dev'

test('Répondre sur la fiche (V0.77) : la proposition se corrige sur place, ce qui ressemble est relié, et trois choix identiques donnent une règle', async ({ page }) => {
  await page.route(`${BOX}/**`, async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (!route.request().url().endsWith('/ai/chat')) return route.fulfill({ status: 404, headers: cors, body: '' })
    const fiche = { kind: 'evenement', title: 'Les Nuits du Lac', facts: [{ label: 'Jour', value: 'samedi soir', from: 'toi' }, { label: 'Prix', value: '28 €', from: 'lu' }], links: ['G1'] }
    await route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ content: JSON.stringify({ confidence: 0.8, fiche, say: 'Je l’ai mis samedi. Tu as déjà un concert au même endroit.', actions: [{ type: 'task', title: 'Prendre deux places pour samedi' }] }) }) })
  })
  await openApp(page)
  await setMeta(page, {
    syncUrl: BOX, syncToken: 'k',
    choiceLog: [1, 2, 3].map(() => ({ kind: 'recette', dest: 'la liste « Cuisine »', taught: true })),
  })
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string>; createList: (n: string) => Promise<unknown>; addListItem: (l: string, t: string) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> }; lists: { filter: (f: (l: { name: string }) => boolean) => { first: () => Promise<{ id: string }> } } } }
    await A.createList('Sorties')
    await A.addListItem((await db.lists.filter((l) => l.name === 'Sorties').first()).id, 'Concert au bord du lac')
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis \n---\nConcert Les Nuits du Lac, vendredi 20h30, 28 €' })
    await db.inbox.update(id, { autoTried: true, aiPlan: {
      commands: [{ kind: 'task', title: 'Prendre deux places pour vendredi', tags: [] }], summary: 'Tâche : Prendre deux places pour vendredi', confidence: 0.6, first: 'les tâches',
      fiche: { kind: 'evenement', title: 'Les Nuits du Lac', facts: [{ label: 'Prix', value: '28 €', from: 'lu' }] },
    } })
  })
  await page.getByRole('button', { name: /Inbox/ }).first().click()
  const rule = page.getByRole('region', { name: 'Règle proposée' })
  await expect(rule.getByLabel('Texte de la règle')).toHaveValue('Une recette va dans la liste « Cuisine »')

  await page.getByLabel('Répondre à Jarvis').fill('plutôt samedi soir')
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByRole('list', { name: 'Tes réponses' })).toContainText('Je l’ai mis samedi')
  const fiche = page.getByRole('region', { name: 'Ce que Jarvis a compris' })
  await expect(fiche).toContainText('samedi soir dit par toi')
  await expect(page.getByRole('list', { name: 'Jarvis propose' })).toContainText('Prendre deux places pour samedi')
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/reply77.png`, fullPage: true }) }

  await rule.getByRole('button', { name: 'Oui, retenir' }).click()
  await expect(rule).toBeHidden()
  await fiche.getByRole('button', { name: /Concert au bord du lac/ }).click()
  await expect(page.getByRole('heading', { name: 'Sorties' })).toBeVisible()
})

test('Répondre sur la fiche (V0.94) : la réponse se voit pendant la lecture, un échec reste écrit et rend le texte, puis « applique, mais… » range', async ({ page }) => {
  let down = true
  await page.route(`${BOX}/**`, async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (!route.request().url().endsWith('/ai/chat')) return route.fulfill({ status: 404, headers: cors, body: '' })
    await new Promise((r) => setTimeout(r, 400))
    if (down) return route.fulfill({ status: 504, headers: cors, body: '' })
    const actions = [{ type: 'list', name: 'Liste surprise' }, { type: 'listAdd', list: 'NEW', items: [{ text: 'BD : Le Phare — Auteur Un', kind: 'book' }, { text: 'BD : Les Marées — Auteur Deux', kind: 'book' }] }]
    await route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ content: JSON.stringify({ confidence: 0.9, say: 'C’est noté.', actions }) }) })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis \n---\nDeux BD à offrir : Le Phare et Les Marées' })
    await db.inbox.update(id, { autoTried: true, aiPlan: {
      commands: [{ kind: 'list', name: 'Liste surprise' }, { kind: 'listAdd', listId: '', newList: true, items: ['Le Phare', 'Les Marées'] }], summary: 'Cadeaux', confidence: 0.6, first: '',
      fiche: { kind: 'produit', title: 'Deux BD', facts: [] },
    } })
  })
  await page.getByRole('button', { name: /Inbox/ }).first().click()
  const said = 'Oui applique les 2, mais mets plutôt « BD : titre + auteur » pour chaque élément de la liste'
  const field = page.getByLabel('Répondre à Jarvis')
  await field.fill(said)
  await field.press('Enter')
  await expect(page.getByText('Jarvis lit ta réponse…').first()).toBeVisible()
  await expect(page.getByRole('list', { name: 'Tes réponses' })).toContainText(said)
  await expect(page.getByRole('alert')).toContainText('trop de temps')
  await expect(field).toHaveValue(said)
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reply94.png` })
  down = false
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByText('Tout est trié')).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('list', { name: 'Jarvis propose' })).toContainText('BD : Le Phare — Auteur Un')
  await expect(page.getByRole('alert')).toBeHidden()
})
