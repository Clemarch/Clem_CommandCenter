import { expect, openApp, setMeta, test } from './fixtures'

test('Inbox (V0.48) : une capture rangée dans une note ET une liste, en un geste', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { captureInbox: (i: { kind: 'text'; text: string; source?: string }) => Promise<string> }
    await A.captureInbox({ kind: 'text', text: 'Cafe Lune à Lukla : rooftop, curry délicieux. Prévoir du liquide, train Pokhara–Lukla en 2e classe.', source: 'reminders' })
  })
  await page.getByRole('button', { name: /^Inbox, 1 à trier/ }).click()
  const card = page.locator('article').filter({ hasText: 'Cafe Lune' })
  await card.getByRole('button', { name: 'Note', exact: true }).click()
  await card.getByRole('button', { name: 'Liste', exact: true }).click()
  await card.getByRole('group', { name: 'Vers quelle liste ?' }).getByRole('button', { name: 'Courses' }).click()
  const ranger = card.getByRole('button', { name: /^Ranger : Note \+ Courses/ })
  await expect(ranger).toBeVisible()
  await expect(card.getByRole('button', { name: '✓ Note' })).toHaveAttribute('aria-pressed', 'true')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await ranger.click()
  await expect(page.getByRole('status')).toContainText('Rangé à 2 endroits')
  await expect(card).toBeHidden()
})

test('Inbox (V0.95) : un e-mail en attente se traite en une phrase, guidée par un tag', async ({ page }) => {
  const BOX = 'https://box.example.dev'
  let asked = ''
  await page.route(`${BOX}/**`, async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (!route.request().url().endsWith('/ai/chat')) return route.fulfill({ status: 404, headers: cors, body: '' })
    asked = route.request().postData() ?? ''
    await route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ content: JSON.stringify({ confidence: 0.9, say: 'C’est noté.', actions: [{ type: 'task', title: 'Envoyer l’attestation à l’agence' }] }) }) })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis trie cet e-mail\n---\nE-mail reçu le Mon, 28 Dec 2026 (La Poste)\nDe : Agence du Parc <contact@agence.example>\nObjet : Votre dossier est incomplet\n\nBonjour,\nIl nous manque votre attestation d’assurance pour finaliser le dossier. Merci de nous l’envoyer dès que possible.\nCordialement,\nL’agence' })
    await db.inbox.update(id, { autoTried: true, aiPlan: { commands: [], summary: '', confidence: 0.6, warning: 'Je ne connais pas cette agence, et aucun de tes projets n’en parle. C’est pour quel logement ?' } })
  })
  await page.getByRole('button', { name: /^Inbox, 1 à trier/ }).click()
  const card = page.locator('article').filter({ hasText: 'Votre dossier est incomplet' })
  await expect(card).toContainText('C’est pour quel logement ?')
  await expect(card.getByRole('button', { name: 'Appliquer' })).toHaveCount(0)
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/1-en-attente.png` }) }
  await card.getByRole('button', { name: 'Tâche', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Ranger : Tâche' })).toBeVisible()
  await card.getByLabel('Répondre à Jarvis').fill('envoyer l’attestation, c’est pour mon appart')
  await expect(card.getByRole('button', { name: 'Ranger : Tâche' })).toBeHidden()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/2-phrase-et-tag.png` })
  await card.getByRole('button', { name: 'Envoyer', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /Envoyer l.attestation/ })).toBeVisible()
  await expect(card).toBeHidden()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/3-fait.png` })
  expect(asked).toContain('une tâche')
  await page.getByRole('button', { name: 'Annuler' }).click()
  await expect(card).toBeVisible()
})
