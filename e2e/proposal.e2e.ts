import { expect, openApp, test } from './fixtures'

const BUS = 'Bus Vanha Rauma → Vanha Porvoo'

test('Proposition de Jarvis (V0.63) : un bandeau court, la fiche, puis « Plus tard »', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async (title) => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    const S = (await load('/src/features/jarvis/proposalStore.ts')) as { announceProposal: (id: string) => void }
    const id = await A.captureInbox({ kind: 'text', text: 'E-mail reçu\nDe : 12Go\nObjet : Ton billet 12Go\n\nDépart 09h45' })
    await db.inbox.update(id, {
      autoTried: true,
      aiPlan: {
        commands: [{ kind: 'eventEdit', eventId: 'a' }, { kind: 'eventDelete', eventId: 'b' }], summary: '', confidence: 0.6,
        warning: 'Le temple blanc, prévu à 12h15, tombe avant ton arrivée. Il faudra le décaler d’environ 2 h.',
        changes: [
          { action: 'Changer l’horaire', subject: title, detail: 'jeu. 24 déc.', rows: [{ label: 'Départ', from: '08h00', to: '09h45' }, { label: 'Arrivée', from: '11h00', to: '13h05' }] },
          { action: 'Retirer le doublon', subject: title, detail: 'Il est deux fois dans ton Calendrier.', dupe: true },
        ],
      },
    })
    S.announceProposal(id)
  }, BUS)
  const banner = page.getByRole('region', { name: 'Proposition de Jarvis' })
  await expect(banner).toContainText(BUS)
  await expect(banner).toContainText('1 doublon à retirer')
  // Le bandeau ne recouvre pas le bouton Jarvis
  const b = (await banner.boundingBox())!
  const j = (await page.getByRole('button', { name: 'Écrire à Jarvis' }).boundingBox())!
  expect(b.y + b.height).toBeLessThanOrEqual(j.y)
  if (process.env.SHOT_DIR) { await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' }); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/bandeau.png` }) }

  await banner.getByRole('button', { name: 'Voir' }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText('À savoir')
  await expect(sheet.getByRole('button', { name: 'Appliquer les 2' })).toBeVisible()
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/fiche.png` }) }
  await sheet.getByRole('checkbox').nth(1).click()
  await expect(sheet.getByRole('button', { name: 'Appliquer 1 sur 2' })).toBeVisible()
  await sheet.getByRole('button', { name: 'Plus tard' }).click()
  await expect(sheet).toBeHidden()
  await expect(banner).toBeHidden()
  await expect(page.getByRole('status')).toContainText('dans l’Inbox')
  const m = (await page.getByRole('status').boundingBox())!
  expect(m.y).toBeGreaterThan(300)
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/message.png` }) }
  await page.getByRole('button', { name: /^Inbox, 1 à trier/ }).click()
  await expect(page.locator('article')).toContainText('Changer l’horaire')
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/inbox.png` }) }
})
