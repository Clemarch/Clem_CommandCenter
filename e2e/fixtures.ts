import { test as base, expect, type Page } from '@playwright/test'

/** Chaque parcours échoue si la page lève une erreur JavaScript, même sans casse visible. */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await use(errors)
      expect(errors, 'erreurs JavaScript pendant le parcours').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

/** Ouvre l'app et attend qu'elle soit prête (base locale créée, accueil affiché). */
export async function openApp(page: Page, path = ''): Promise<void> {
  await page.goto(path)
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Cockpit' })).toBeVisible()
}

/** Réglages enregistrés dans la base locale, comme les saisit l'écran Réglages (serveur de dev uniquement). */
export async function setMeta(page: Page, values: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (v) => {
    const path = '/src/domain/actions/index.ts'
    const A = (await import(/* @vite-ignore */ path)) as { setMeta: (k: string, x: unknown) => Promise<void> }
    for (const [k, x] of Object.entries(v)) await A.setMeta(k, x)
  }, values)
}
