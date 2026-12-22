import { BOX, mockMailbox } from './mailbox'
import { expect, openApp, setMeta, test } from './fixtures'

/** V0.55 : « tu as bien fait… ? » : l'IA cherche dans l'app, puis répond ; plus de « Je ne trouve rien sur « v12 » ». */
test('Jarvis vérifie dans l’app avant de répondre', async ({ page }) => {
  await mockMailbox(page)
  const sent: string[] = []
  await page.route(`${BOX}/ai/chat`, async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postData() ?? ''
    if (!body.includes('"feature":"question"')) return route.fulfill({ status: 200, headers, json: { content: '{}' } })
    sent.push(body)
    const content = sent.length === 1 ? { look: [{ trip: true }, { find: 'v12' }] } : { answer: 'Oui : le programme de la v12 est dans ton agenda. Il reste 2 trajets à mettre dans ton Calendrier.', refs: [], actions: [] }
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify(content) } })
  })
  await openApp(page)
  await setMeta(page, {
    syncUrl: BOX, syncToken: 'k',
    trips: { t: { key: 't', title: 'Thaïlande', version: 12, projectId: 'p', start: '2026-12-22', end: '2026-12-26', notes: {}, tasks: {}, importedAt: new Date().toISOString(), days: [{ date: '2026-12-22', label: 'mar. 22 déc.', title: 'Chiang Mai' }] } },
  })
  await page.evaluate(async () => {
    const path = '/src/features/jarvis/JarvisChat.tsx'
    const J = (await import(/* @vite-ignore */ path)) as { openJarvis: () => void }
    J.openJarvis()
  })
  const field = page.getByRole('dialog').getByRole('textbox').last()
  await field.fill('Est ce que tu as bien généré les événements pour la thaïlande en lien avec la v12 ?')
  await page.getByRole('dialog').getByRole('button', { name: /envoyer/i }).click()
  await expect(page.getByText('Il reste 2 trajets à mettre dans ton Calendrier.')).toBeVisible()
  await expect(page.getByText('Je ne trouve rien')).toBeHidden()
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain('carnet v12')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
})
