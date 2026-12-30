import { BOX, mockMailbox } from './mailbox'
import { expect, openApp, setMeta, test } from './fixtures'

const openChat = `import('/src/features/jarvis/JarvisChat.tsx').then((J) => J.openJarvis())`

/** V0.91 : la phrase entière va à l'IA ; ce qui est gardé reste, ce qui est annulé part, le nouveau départ est créé. */
test('V0.91 : « finalement on a changé les plans » corrige la journée en une fois', async ({ page }) => {
  await mockMailbox(page)
  const day = new Date()
  day.setDate(day.getDate() + 1)
  const p = (n: number) => String(n).padStart(2, '0')
  const date = `${day.getFullYear()}-${p(day.getMonth() + 1)}-${p(day.getDate())}`
  await page.route(`${BOX}/ai/chat`, async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postData() ?? ''
    // Les données sont dans le dernier message ; la consigne, avant, a ses propres exemples
    const code = body.slice(body.lastIndexOf('Maintenant :')).match(/(E\d+)=Randonnée/)?.[1]
    if (!code) return route.fulfill({ status: 200, headers, json: { content: '{}' } })
    const content = { actions: [{ type: 'event', title: 'Bus pour les cascades', start: `${date}T09:00`, end: `${date}T10:00` }, { type: 'eventDelete', event: code }], say: 'Demain : bus à 9h, puis les cascades.', confidence: 0.9 }
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify(content) } })
  })
  await openApp(page)
  await setMeta(page, {
    syncUrl: BOX, syncToken: 'k',
    trips: { t: { key: 't', title: 'Test', version: 1, projectId: 'p', start: date, end: date, notes: {}, tasks: {}, importedAt: new Date().toISOString(), days: [{ date, label: 'demain', title: 'Randonnée', body: '• 8h · Randonnée aux villages\n• 14h · Les cascades de Oued Zem' }] } },
  })
  await page.evaluate(openChat)
  const chat = page.getByRole('dialog')
  await chat.getByRole('textbox').last().fill('finalement nous avons changé les plans. Demain nous partons à 9h avec un bus directement aux cascades de Oued Zem. Oublie et supprime tout ce qui concerne la randonee. Compris ? Corrige le calendrier.')
  await chat.getByRole('button', { name: /envoyer/i }).click()
  await expect(chat.getByText('Demain : bus à 9h, puis les cascades.')).toBeVisible()
  const titles = await page.evaluate(async () => {
    const C = (await import(/* @vite-ignore */ '/src/domain/calendar.ts' as string)) as { agendaEvents: () => Promise<Array<{ title: string; start: string }>> }
    return (await C.agendaEvents()).sort((a, b) => a.start.localeCompare(b.start)).map((e) => e.title)
  })
  expect(titles).toEqual(['Bus pour les cascades', 'Les cascades de Oued Zem'])
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
})

test('V0.91 : une tâche validée ferme la question qui voulait la reporter', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2027, 3, 6, 20, 0))
  await openApp(page)
  const id = await page.evaluate(async () => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { createTask: (t: object) => Promise<string>; updateTask: (id: string, p: object) => Promise<unknown> }
    const R = (await import(/* @vite-ignore */ '/src/domain/jarvis/run.ts' as string)) as { watchConflicts: (d: Date) => Promise<unknown> }
    const at = new Date(2027, 3, 6, 10)
    const task = await A.createTask({ title: 'Réserver le van' })
    await A.updateTask(task, { dueAt: at.toISOString(), timed: true, durationMin: 30 })
    await R.watchConflicts(new Date())
    return task
  })
  await page.evaluate(openChat)
  const chat = page.getByRole('dialog')
  await expect(chat.getByRole('button', { name: 'Décaler' })).toBeVisible()
  await page.evaluate(async (x) => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { completeTask: (id: string) => Promise<unknown> }
    await A.completeTask(x)
  }, id)
  await expect(chat.getByRole('button', { name: 'Décaler' })).toBeHidden()
  await expect(chat.getByText('Réponse : Déjà réglé')).toBeVisible()
})
