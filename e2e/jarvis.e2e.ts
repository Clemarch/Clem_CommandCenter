import { BOX, mockMailbox } from './mailbox'
import { expect, openApp, setMeta, test } from './fixtures'

/** V0.56 : « tu as bien fait… ? » : l'IA cherche dans l'app, puis répond ; plus de « Je ne trouve rien sur « v12 » ». */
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
    trips: { t: { key: 't', title: 'Finlande', version: 12, projectId: 'p', start: '2026-12-22', end: '2026-12-26', notes: {}, tasks: {}, importedAt: new Date().toISOString(), days: [{ date: '2026-12-22', label: 'mar. 22 déc.', title: 'Vanha Rauma' }] } },
  })
  await page.evaluate(async () => {
    const path = '/src/features/jarvis/JarvisChat.tsx'
    const J = (await import(/* @vite-ignore */ path)) as { openJarvis: () => void }
    J.openJarvis()
  })
  const field = page.getByRole('dialog').getByRole('textbox').last()
  await field.fill('Est ce que tu as bien généré les événements pour la finlande en lien avec la v12 ?')
  await page.getByRole('dialog').getByRole('button', { name: /envoyer/i }).click()
  await expect(page.getByText('Il reste 2 trajets à mettre dans ton Calendrier.')).toBeVisible()
  await expect(page.getByText('Je ne trouve rien')).toBeHidden()
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain('carnet v12')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
})

/** V0.68 : « tu as bien mis à jour le calendrier ? » : Jarvis corrige d'un toucher, et ça s'annule. */
for (const mode of ['balanced', 'suggest']) test(`V0.68 : le Calendrier en retard sur le guide se corrige depuis la réponse de Jarvis (${mode})`, async ({ page }) => {
  await mockMailbox(page)
  await page.route(`${BOX}/ai/chat`, async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify({ answer: 'Pas tout à fait : un trajet a changé.', refs: [], actions: [] }) } })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k', jarvisAutonomy: 'suggest', scriptVersion: 'V0.22' })
  await page.evaluate(async () => {
    const T = (await import(/* @vite-ignore */ '/src/domain/jarvis/tripCalendar.ts' as string)) as { receiveTrip: (f: Blob, n: string, t: string, s: string) => Promise<{ pending?: Array<{ commands: unknown[] }> }> }
    const R = (await import(/* @vite-ignore */ '/src/domain/jarvis/run.ts' as string)) as { executePlan: (p: { commands: unknown[] }) => Promise<unknown> }
    const J = (await import(/* @vite-ignore */ '/src/features/jarvis/JarvisChat.tsx' as string)) as { openJarvis: () => void }
    const at = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d }
    const long = (n: number) => at(n).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()
    const full = (n: number) => at(n).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
    const book = (v: number, line: string) => `PORTUGAL\nDu ${full(2)} au ${full(3)}\nVersion ${v} du 1 janvier 2026\n\nL'ESSENTIEL\nMaintenant : réserver le guide.\n\n${long(2)} — Route\n${line}\nOn dort : Porto\n\n${long(3)} — Porto\n• 14h · Balade libre\n\nSOURCES\n${'Blogs divers et offices de tourisme consultés en ligne. '.repeat(4)}`
    const a = await T.receiveTrip(new Blob(['a']), 'portugal', book(1, '• 9h-10h · Bus vers Sintra'), 'le guide')
    await R.executePlan({ commands: a.pending![0].commands })
    await T.receiveTrip(new Blob(['b']), 'portugal', book(2, '• 13h-15h · Minivan vers la frontière'), 'le nouveau guide')
    J.openJarvis()
  })
  await setMeta(page, { jarvisAutonomy: mode })
  const chat = page.getByRole('dialog')
  await chat.getByRole('textbox').last().fill('est ce que tu as bien mis à jour le calendrier avec le guide v2 ?')
  await chat.getByRole('button', { name: /envoyer/i }).click()
  const undos = chat.getByRole('button', { name: /Tout annuler|Annuler/ })
  const before = await undos.count()
  await chat.getByRole('button', { name: /Mettre le Calendrier à jour \(2 changements\)/ }).click()
  await expect(chat.getByText(/Retirer : Bus vers Sintra/).last()).toBeVisible()
  // Réglage « propose toujours » : la liste à cocher est dans la discussion
  if (mode === 'suggest') await chat.getByRole('button', { name: 'Tout appliquer' }).last().click()
  const drafts = () => page.evaluate(async () => {
    const C = (await import(/* @vite-ignore */ '/src/domain/calendar.ts' as string)) as { knownEvents: () => Promise<Array<{ title: string }>> }
    return (await C.knownEvents()).map((e) => e.title)
  })
  await expect.poll(drafts).toEqual(['Minivan vers la frontière'])
  // L'agenda change avant que la réponse s'affiche : sans attendre, « Annuler » serait celui d'une réponse plus ancienne
  await expect.poll(() => undos.count()).toBeGreaterThan(before)
  await undos.last().click()
  await expect.poll(async () => (await drafts()).sort()).toEqual(['Bus vers Sintra'])
})
