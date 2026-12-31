import { BOX, mockMailbox } from './mailbox'
import { expect, openApp, setMeta, test } from './fixtures'

/** V1.02 : une demande de conseil donne des étapes claires, reliées aux réels gardés, sans rien modifier. */
test('Jarvis conseille : étapes, liens, puis un projet', async ({ page }) => {
  await mockMailbox(page)
  await page.route(`${BOX}/ai/chat`, async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const all = (JSON.parse(route.request().postData() ?? '{}') as { messages: Array<{ content: string }> }).messages.map((m) => m.content).join('\n')
    const ref = (l: string) => all.match(new RegExp(`\\b(I\\d+) ${l}`))?.[1]
    const content = {
      answer: 'Commence par trois accords ouverts : avec eux tu joues déjà une vraie chanson. Le solo vient en dernier, quand ta main gauche est déliée.',
      advice: {
        kind: 'parcours', title: 'Débuter la guitare',
        steps: [
          { ref: ref('Trois accords'), title: 'Jouer trois accords ouverts', why: 'Mi mineur, sol et do suffisent pour ton premier morceau.', level: 1, min: 15 },
          { ref: ref('Solo de blues'), title: 'Apprendre un solo de blues', why: 'Les bends demandent des doigts déjà solides.', level: 5, min: 30 },
          { title: 'Enchaîner les accords en rythme', why: 'Aucune de tes vidéos n’en parle, et c’est ce qui fait sonner le morceau.', level: 2, min: 15 },
          { ref: ref('Réussir le fa'), title: 'Passer le fa barré', why: 'Il ouvre presque toutes les chansons, une fois les accords ouverts acquis.', level: 3, min: 20 },
        ],
        now: 'pose le mi mineur, gratte lentement, et change pour le sol. 10 minutes suffisent.',
        ask: { question: 'Tu as déjà joué un peu ?', options: ['Jamais', 'Quelques accords', 'Oui, il y a longtemps'] },
      },
      refs: [], actions: [{ type: 'listAdd', list: 'L1', items: ['Trois accords ouverts'] }],
    }
    return route.fulfill({ status: 200, headers, json: { content: JSON.stringify(content) } })
  })
  await openApp(page)
  await setMeta(page, { syncUrl: BOX, syncToken: 'k' })
  const count = () => page.evaluate(async () => {
    const { db } = (await import(/* @vite-ignore */ '/src/db/schema.ts' as string)) as { db: { listItems: { count: () => Promise<number> }; tasks: { count: () => Promise<number> }; projects: { count: () => Promise<number> } } }
    return { items: await db.listItems.count(), tasks: await db.tasks.count(), projects: await db.projects.count() }
  })
  await page.evaluate(async () => {
    const { db } = (await import(/* @vite-ignore */ '/src/db/schema.ts' as string)) as { db: { lists: { add: (x: unknown) => Promise<void> }; listItems: { bulkAdd: (x: unknown[]) => Promise<void> } } }
    const at = new Date().toISOString()
    await db.lists.add({ id: 'lg', name: 'Recommandations guitare', slug: 'lg', order: 9, builtIn: false, mirrorToReminders: false, createdAt: at, updatedAt: at })
    await db.listItems.bulkAdd(['Solo de blues rapide', 'Réussir le fa barré', 'Trois accords ouverts'].map((text, i) => ({ id: `g${i}`, listId: 'lg', text, kind: 'video', url: `https://www.instagram.com/reel/Guitare${i}/`, done: false, order: i, createdAt: at, updatedAt: at })))
    const J = (await import(/* @vite-ignore */ '/src/features/jarvis/JarvisChat.tsx' as string)) as { openJarvis: () => void }
    J.openJarvis()
  })
  const before = await count()
  const chat = page.getByRole('dialog')
  await chat.getByRole('textbox').last().fill('J’aimerais me mettre à la guitare. Tu me conseilles de commencer par quoi, et dans quel ordre ?')
  await chat.getByRole('button', { name: /envoyer/i }).click()
  const steps = chat.getByRole('list', { name: 'Débuter la guitare' }).getByRole('listitem')
  await expect(steps).toHaveCount(4)
  await expect(steps.first()).toContainText('Jouer trois accords ouverts')
  await expect(steps.first().getByRole('link', { name: /Instagram/ })).toHaveAttribute('href', 'https://www.instagram.com/reel/Guitare2/')
  await expect(steps.nth(1)).toContainText('Mon idée')
  await expect(steps.nth(3)).toContainText('solo')
  // La réponse s'ouvre par son début, pas par ses boutons
  await expect(steps.first()).toBeInViewport()
  await expect(chat.getByRole('button', { name: /Appliquer/ })).toHaveCount(0)
  expect(await count()).toEqual(before)
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/conseil.png` })
  await chat.getByRole('button', { name: 'En faire un projet' }).click()
  const made = chat.getByRole('button', { name: /Dans tes projets/ })
  await expect(made).toBeVisible()
  expect(await count()).toEqual({ ...before, tasks: before.tasks + 4, projects: before.projects + 1 })
  await made.click()
  // Le but est le projet ; la première étape est la prochaine chose à faire
  await expect(page.getByRole('heading', { name: 'Débuter la guitare' })).toBeVisible()
  await expect(page.getByText('Jouer trois accords ouverts').first()).toBeVisible()
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/plan.png` })
})
