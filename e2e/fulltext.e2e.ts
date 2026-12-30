import type { Page } from '@playwright/test'
import { expect, openApp, test } from './fixtures'

/** V0.91 : un titre trop long passe à la ligne, il n'est jamais coupé par « … ». */
const LONG = 'au bord du Draa avec toute la famille avant le coucher du soleil de Beni Mellal'
const PROJECT = `Aménagement de la maison de campagne ${LONG}`

async function seed(page: Page): Promise<void> {
  await page.evaluate(async ({ LONG, PROJECT }) => {
    const path = '/src/domain/actions/index.ts'
    const A = await import(/* @vite-ignore */ path)
    const p = await A.createProject({ name: PROJECT, emoji: '🏡' })
    await A.updateProject(p, { targetDate: new Date(Date.now() + 6 * 86_400_000).toISOString() })
    await A.createTask({ title: `Réserver le dîner ${LONG}`, projectId: p, importance: 3, urgency: 3, dueAt: new Date().toISOString() })
    await A.createTask({ title: `Prendre des nouvelles ${LONG}`, projectId: p, kind: 'thread' })
    const l = await A.createList(`Outils à acheter ${LONG}`, p)
    await A.addListItem(l, `Une perceuse ${LONG}`)
    await A.saveNote({ title: `Idées de peinture ${LONG}`, body: 'Bleu', projectId: p })
  }, { LONG, PROJECT })
}

/** Les textes visibles coupés sur l'écran : « … » ajouté par le style, ou texte qui déborde d'une boîte qui le cache. */
const cut = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#root *')].filter((e) => {
  if (!e.innerText?.trim() || e.closest('.sr-only') || !e.checkVisibility()) return false
  const s = getComputedStyle(e)
  if (s.webkitLineClamp !== 'none') return e.scrollHeight > e.clientHeight + 1
  return s.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth
}).map((e) => `${e.className} : ${e.innerText.slice(0, 60)}`))

const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

test('V0.91 : les titres longs s’affichent en entier, sur toutes les pages', async ({ page }) => {
  await openApp(page)
  await seed(page)
  const nav = page.getByRole('navigation')
  const check = async (name: string) => {
    await page.waitForTimeout(400)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
    expect(await cut(page), `textes coupés : ${name}`).toEqual([])
    expect(await wide(page), `page plus large que l'écran : ${name}`).toBeLessThanOrEqual(0)
  }
  await check('cockpit')
  await nav.getByRole('button', { name: 'Projets' }).click()
  await expect(page.getByText(PROJECT).first()).toBeVisible()
  await check('projets')
  await page.getByRole('button', { name: new RegExp(PROJECT) }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: PROJECT })).toBeVisible()
  await check('projet')
  await page.getByRole('button', { name: 'Retour' }).click()
  await page.getByRole('group', { name: 'Projets ou listes' }).getByRole('button', { name: 'Listes' }).click()
  await expect(page.getByRole('button', { name: /Outils à acheter/ })).toContainText(PROJECT)
  await check('listes')
  await page.getByRole('button', { name: /Outils à acheter/ }).click()
  await expect(page.getByText(`Une perceuse ${LONG}`)).toBeVisible()
  await check('liste')
  await page.getByRole('button', { name: 'Réseau ›' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Réseau' })).toBeVisible()
  await check('reseau')
  await page.getByRole('button', { name: 'Retour' }).click()
  await page.getByRole('button', { name: 'Retour' }).click()
  await nav.getByRole('button', { name: 'Notes' }).click()
  await expect(page.getByText(`Idées de peinture ${LONG}`)).toBeVisible()
  await check('notes')
  await nav.getByRole('button', { name: 'Suivi' }).click()
  await check('suivi')
  await nav.getByRole('button', { name: 'Cockpit' }).click()
  await page.getByRole('button', { name: 'Rechercher' }).first().click()
  await page.getByPlaceholder(/^Tout : tâches/).fill('Draa')
  await expect(page.getByText(`Une perceuse ${LONG}`).first()).toBeVisible()
  await check('recherche')
})
