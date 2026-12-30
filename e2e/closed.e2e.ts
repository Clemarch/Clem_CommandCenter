import { expect, openApp, setMeta, test } from './fixtures'
import { BOX, mockMailbox } from './mailbox'

test('V0.79 : le lendemain est prêt, et la page Jarvis dit ce qui a été fait app fermée', async ({ page }) => {
  const day = (n: number, h = 12) => { const d = new Date(2027, 0, 8 + n, h); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  await page.clock.setFixedTime(new Date(2027, 0, 8, 18, 30))
  const calls = await mockMailbox(page)
  const iso = (n: number, h: number) => new Date(2027, 0, 8 + n, h).toISOString()
  const log = [
    { id: 'e2', at: iso(0, 11), kind: 'mail', title: 'À vérifier : Bus Annecy → Chamonix', text: 'Ton bus de demain a peut-être changé d’heure : vérifie avant de partir.', why: 'Un e-mail de changement nomme un trajet ou une réservation des cinq prochains jours.', usd: 0.0004, sent: true, useful: null },
    { id: 'e1', at: iso(0, 7), kind: 'morning', title: 'Ta journée', text: '2 rendez-vous, le premier à 10h : Musée.', why: 'Passage du matin, à l’heure de l’endroit où tu es.', usd: 0, sent: true, useful: true, decision: { type: 'task', title: 'Imprimer les billets', at: iso(1, 8), text: 'Ajouter « Imprimer les billets » samedi à 8h ?', why: 'Le bus part à 9h.' } },
  ]
  await page.route(`${BOX}/work/**`, (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    const url = route.request().url()
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    calls.push({ url: new URL(url).pathname, body: route.request().postData() })
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(url.endsWith('/log') ? { savedAt: iso(0, 11), lastAt: iso(0, 11), muted: ['weather'], log } : { ok: true, muted: ['weather'] }) })
  })
  await openApp(page)
  await setMeta(page, {
    trips: { t: { key: 't', title: 'Alpes', projectId: 'p', start: day(0), end: day(4), notes: {}, tasks: {}, importedAt: iso(0, 9), days: [
      { date: day(0), label: 'J1', title: 'Annecy', place: 'Annecy' }, { date: day(1), label: 'J2', title: 'Route vers Chamonix', place: 'Chamonix', sleep: 'Hôtel des Marmottes', body: 'La navette se paie en espèces, 5 €.' },
    ] } },
    calendar: { at: iso(0, 9), events: [{ id: 'bus', title: 'Bus Annecy → Chamonix', start: iso(1, 9), end: iso(1, 11), location: 'Gare routière' }] },
    prepWeather: { [`chamonix@${day(1)}`]: { at: iso(0, 18), text: '-2 à 6 °C, sans pluie annoncée' }, [`annecy@${day(0)}`]: { at: iso(0, 18), text: '' } },
    syncUrl: BOX, syncToken: 't',
  })
  const card = page.getByRole('region', { name: 'Préparer le lendemain' })
  await expect(card).toContainText('Demain à Chamonix')
  await expect(card).toContainText('Départ à 9h : Bus Annecy → Chamonix')
  await expect(card).toContainText('La navette se paie en espèces')
  if (process.env.SHOT_DIR) { await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT_DIR}/demain79.png` }) }

  await page.evaluate(async (url) => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const m = (await load('/src/bridge/mailbox.ts')) as { syncWork: (c: { url: string; token: string }) => Promise<void> }
    await m.syncWork({ url, token: 't' })
  }, BOX)
  expect(calls.some((c) => c.url === '/work/file' && c.body?.includes('Hôtel des Marmottes'))).toBe(true)
  await page.goto('./?go=activity')
  const closed = page.getByRole('region', { name: 'Fait app fermée' })
  await expect(closed).toContainText('Ton bus de demain a peut-être changé d’heure')
  await expect(closed).toContainText('moins d’un centime')
  await expect(page.getByText('je n’écris plus pour la météo')).toBeVisible()
  await closed.getByRole('group').first().getByRole('button', { name: 'Utile', exact: true }).click()
  await expect(closed.getByRole('group').first().getByRole('button', { name: 'Utile', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('2 utiles sur 2 jugés')).toBeVisible()
  if (process.env.SHOT_DIR) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/jarvis79.png`, fullPage: true }) }
  await expect(page.getByText('Le bus part à 9h.')).toBeVisible()
  await page.getByRole('button', { name: 'Oui, applique' }).click()
  await expect.poll(() => page.evaluate(async () => {
    const path = '/src/db/schema.ts'
    const { db } = (await import(/* @vite-ignore */ path)) as { db: { tasks: { toArray: () => Promise<Array<{ title: string }>> } } }
    return (await db.tasks.toArray()).filter((t) => t.title === 'Imprimer les billets').length
  })).toBe(1)
})
