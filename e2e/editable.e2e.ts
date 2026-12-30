import type { Page } from '@playwright/test'
import { expect, openApp, setMeta, test } from './fixtures'

const shot = async (page: Page, name: string) => { if (process.env.SHOT_DIR) { await page.waitForTimeout(450); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) } }

/** Deux projets, une note et une tâche fictives : leurs identifiants servent aux propositions. */
const prepare = (page: Page) => page.evaluate(async () => {
  const load = (path: string) => import(/* @vite-ignore */ path)
  const A = (await load('/src/domain/actions/index.ts')) as {
    createProject: (p: { name: string; emoji?: string }) => Promise<string>; saveNote: (n: { title: string; body: string }) => Promise<{ id: string }>; createTask: (t: { title: string }) => Promise<string>
  }
  const app = await A.createProject({ name: 'Cockpit App', emoji: '🛠️' })
  const garden = await A.createProject({ name: 'Potager', emoji: '🥕' })
  const note = (await A.saveNote({ title: 'Semis de printemps', body: '# Semis\n\n- [x] **Tomates**\n- [ ] Basilic\n\nVoir [le guide](https://example.com/semis)' })).id
  const task = await A.createTask({ title: 'Acheter du terreau' })
  return { app, garden, note, task }
})

test('V0.75 : toucher un objet d’une proposition le change, sans refuser le reste', async ({ page }) => {
  await openApp(page)
  const ids = await prepare(page)
  const at = new Date().toISOString()
  await setMeta(page, {
    dataCheck: { at, score: 72, total: 20, findings: [{ id: 'noteNoProject', level: 'fix', fix: 'ai', title: '1 note sans projet', detail: 'Jarvis peut la ranger.', items: [] }] },
    jarvisJournal: [{ id: 'j1', at, said: 'Hygiène des données', kind: 'command', ok: true, ai: true, source: 'hygiene', reply: 'J’ai préparé 2 changements',
      clarify: { question: 'J’applique ?', options: ['Oui, applique', 'Non'], review: ['Note « Semis de printemps » rangée dans Cockpit App', 'Reporter « Acheter du terreau » de quelques jours'] },
      pending: [{ summary: 'Hygiène', commands: [{ kind: 'noteEdit', noteId: ids.note, projectId: ids.app }, { kind: 'snooze', taskId: ids.task, to: 'later' }] }] }],
    hygieneReview: 'j1',
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Suivi' }).click()
  const chip = page.getByRole('button', { name: 'Changer « Cockpit App »' })
  await chip.scrollIntoViewIfNeeded()
  await shot(page, 'proposition')
  await chip.click()
  const sheet = page.getByRole('dialog', { name: 'Dans quel projet ?' })
  await expect(sheet).toBeVisible()
  await shot(page, 'projet')
  const potager = sheet.getByRole('button', { name: /Potager/ })
  await expect(potager.or(sheet.getByRole('button', { name: 'Autre…' })).first()).toBeVisible()
  if (!(await potager.isVisible())) await sheet.getByRole('button', { name: 'Autre…' }).click()
  await potager.click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('button', { name: 'Changer « Potager »' })).toBeVisible()
  // Toucher l'objet ne coche ni ne décoche la ligne
  await expect(page.getByRole('checkbox').first()).toBeChecked()
  await page.getByRole('button', { name: 'Changer « de quelques jours »' }).click()
  await shot(page, 'date')
  await page.getByRole('dialog', { name: 'Quand ?' }).getByRole('button', { name: 'Demain' }).click()
  await expect(page.getByRole('button', { name: 'Changer « à demain »' })).toBeVisible()
  await page.getByRole('button', { name: 'Tout appliquer' }).click()
  await expect(page.getByText('À valider')).toBeHidden()
  // Le panneau se ferme avant la fin de l'application
  await expect.poll(() => page.evaluate(async (id) => {
    const path = '/src/db/schema.ts'
    const { db } = (await import(/* @vite-ignore */ path)) as { db: { notes: { get: (id: string) => Promise<{ projectId?: string }> } } }
    return (await db.notes.get(id)).projectId
  }, ids.note)).toBe(ids.garden)
})

test('V0.75 : une seule action proposée dans la discussion, et une proposition de l’Inbox', async ({ page }) => {
  await openApp(page)
  const ids = await prepare(page)
  const commands = [{ kind: 'task', title: 'Payer le loyer', tags: [], projectId: ids.app }]
  await page.evaluate(async (commands) => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const A = (await load('/src/domain/actions/index.ts')) as { captureInbox: (i: { kind: 'text'; text: string }) => Promise<string> }
    const { db } = (await load('/src/db/schema.ts')) as { db: { inbox: { update: (id: string, x: unknown) => Promise<number> } } }
    const id = await A.captureInbox({ kind: 'text', text: 'loyer' })
    await db.inbox.update(id, { autoTried: true, aiPlan: { commands, lines: ['Tâche : Payer le loyer'], summary: 'Tâche : Payer le loyer', confidence: 0.6 } })
  }, commands)
  await setMeta(page, { jarvisJournal: [{ id: 'j2', at: new Date().toISOString(), said: 'loyer', kind: 'command', ok: false, ai: true, source: 'app', reply: 'Je propose : Tâche : Payer le loyer.', clarify: { question: 'J’applique ?', options: ['Oui, applique', 'Non'] }, pending: [{ summary: 'Tâche : Payer le loyer', commands }] }] })
  await page.getByRole('button', { name: /^Inbox, 1 à trier/ }).click()
  const card = page.locator('article').first()
  await card.getByRole('button', { name: 'Changer « Payer le loyer »' }).click()
  const sheet = page.getByRole('dialog', { name: 'Corriger le texte' })
  await sheet.getByRole('textbox').fill('Payer le loyer de janvier')
  await sheet.getByRole('button', { name: 'Garder' }).click()
  await expect(card.getByRole('button', { name: 'Changer « Payer le loyer de janvier »' })).toBeVisible()
  await shot(page, 'inbox-objets')
  await page.getByRole('button', { name: 'Retour' }).click()
  await page.getByRole('button', { name: 'Écrire à Jarvis' }).click()
  await page.getByRole('button', { name: 'Ajouter : date' }).click()
  await page.getByRole('dialog', { name: 'Quand ?' }).getByRole('button', { name: 'Demain' }).click()
  await expect(page.getByRole('button', { name: /Changer « demain 09:00 »/ })).toBeVisible()
  await shot(page, 'discussion')
})

test('V0.75 : le texte d’une note se copie en un toucher, sans ses marques', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openApp(page)
  await prepare(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await page.getByText('Semis de printemps').click()
  await page.getByRole('button', { name: 'Copier le texte de la note' }).click()
  await expect(page.getByRole('status')).toContainText('Texte de la note copié')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Semis\n\n☑ Tomates\n☐ Basilic\n\nVoir le guide (https://example.com/semis)')
  await page.setViewportSize({ width: 320, height: 640 })
  await shot(page, 'note')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
