import { expect, openApp, setMeta, test } from './fixtures'

// En voyage : le concert de 20 h à Paris tombe à 2 h du matin à Helsinki
test.use({ timezoneId: 'Asia/Jakarta' })

test('un événement de la nuit reste dans la grille du calendrier', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T15:48:00+07:00'))
  await page.addInitScript(() => { localStorage.setItem('cockpit.view', 'calendar'); localStorage.setItem('cockpit.calMode', 'day') })
  await openApp(page)
  await setMeta(page, {
    calendar: {
      at: '2026-12-23T08:00:00.000Z',
      events: [
        { id: 'n1', title: 'Répétition', start: '2026-12-22T18:30:00.000Z', end: '2026-12-22T19:30:00.000Z', calendar: 'Paris' },
        { id: 'n2', title: 'Concert', start: '2026-12-22T19:00:00.000Z', end: '2026-12-22T20:00:00.000Z', calendar: 'Paris' },
        { id: 'j1', title: 'Randonnée', start: '2026-12-23T00:00:00.000Z', end: '2026-12-23T11:00:00.000Z', calendar: 'Voyage' },
        { id: 's1', title: 'Dernier verre', start: '2026-12-23T16:30:00.000Z', end: '2026-12-23T17:30:00.000Z', calendar: 'Voyage' },
      ],
    },
  })
  for (const mode of ['Jour', '3 jours', 'Semaine']) {
    await page.getByRole('button', { name: mode, exact: true }).click()
    for (const title of ['Répétition', 'Concert', 'Randonnée', 'Dernier verre']) {
      const block = page.locator(`button[title="${title}"]`).first()
      await expect(block).toBeVisible()
      const out = await block.evaluate((el) => {
        const b = el.getBoundingClientRect()
        const g = el.closest('[data-drop-start]')!.getBoundingClientRect()
        return Math.max(g.top - b.top, b.bottom - g.bottom)
      })
      expect(out, `${title} dépasse de la grille (${mode})`).toBeLessThanOrEqual(0.5)
    }
  }
})
