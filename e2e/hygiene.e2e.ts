import { expect, openApp, setMeta, test } from './fixtures'

/** V0.46 : Suivi montre ce que Jarvis a préparé ; « Rien » ferme la proposition. */
test('Suivi : changements préparés par Jarvis, à cocher', async ({ page }) => {
  await openApp(page)
  const at = new Date().toISOString()
  await setMeta(page, {
    dataCheck: { at, score: 72, total: 20, findings: [
      { id: 'taskNoProject', level: 'fix', fix: 'ai', title: '2 tâches sans projet', detail: 'Jarvis peut les ranger dans le bon projet (ou en créer un).', items: [] },
      { id: 'noteNoTitle', level: 'info', fix: 'local', title: '3 notes sans titre', detail: 'Jarvis leur en donne un tout seul (2 à 6 mots), avec Annuler.', items: [] },
    ] },
    jarvisJournal: [{ id: 'j1', at, said: 'Hygiène des données', kind: 'command', ok: true, ai: true, source: 'hygiene', reply: 'J’ai préparé 2 changements',
      clarify: { question: 'J’applique ?', options: ['Oui, applique', 'Non'], review: ['« Appeler le plombier » : projet Maison', 'Découper Préparer le voyage en 4 étapes'] },
      pending: [{ summary: 'Hygiène', commands: [{ kind: 'tidy' }, { kind: 'tidy' }] }] }],
    hygieneReview: 'j1',
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Suivi' }).click()
  await expect(page.getByText('À valider · 2 changements proposés par Jarvis')).toBeVisible()
  await page.getByText('À valider').scrollIntoViewIfNeeded()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.getByRole('checkbox').first().uncheck()
  await expect(page.getByRole('button', { name: 'Appliquer 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Rien' }).click()
  await expect(page.getByText('À valider')).toBeHidden()
})
