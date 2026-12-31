import type { Page } from '@playwright/test'
import { expect, openApp, setMeta, test } from './fixtures'

const BOX = 'https://box.example'

/** La copie de la boîte aux lettres, partagée par l'ancien et le nouvel iPhone. */
function store() {
  let text: Buffer | null = null
  const parts = new Map<string, { parts: number; data: Buffer[] }>()
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'X-Parts' }
  return (page: Page) => page.route(`${BOX}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const json = (v: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v), headers: cors })
    if (url.pathname === '/backup' && req.method() === 'POST') { text = req.postDataBuffer(); return json({ at: new Date().toISOString() }) }
    if (url.pathname === '/backup') return json(text ? [{ at: new Date().toISOString(), size: text.length }] : [])
    if (url.pathname === '/backup/latest' && text) return route.fulfill({ status: 200, contentType: 'application/gzip', body: text, headers: cors })
    if (url.pathname === '/backup/media/keep') return json({ removed: 0 })
    if (url.pathname === '/backup/media') {
      const id = url.searchParams.get('id')
      const part = Number(url.searchParams.get('part') ?? 0)
      if (!id) return json([...parts].filter(([, f]) => f.data.filter(Boolean).length === f.parts).map(([k]) => ({ id: k, size: 1 })))
      if (req.method() === 'POST') {
        const f = parts.get(id) ?? { parts: Number(url.searchParams.get('parts')), data: [] }
        f.data[part] = req.postDataBuffer()!
        parts.set(id, f)
        return json({ ok: true })
      }
      const f = parts.get(id)!
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: f.data[part], headers: { ...cors, 'X-Parts': String(f.parts) } })
    }
    return route.fulfill({ status: 404, body: 'Introuvable', headers: cors })
  })
}

test('la copie automatique restaure notes et photos sur un iPhone neuf', async ({ page, browser }) => {
  const serve = store()
  await serve(page)
  await openApp(page)
  await page.evaluate(async () => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { currentDb: () => { attachments: { put: (x: unknown) => Promise<void> } }; saveNote: (n: unknown) => Promise<unknown> }
    await A.currentDb().attachments.put({ id: 'photo-1', blob: new Blob([new Uint8Array(2_000_000).fill(9)], { type: 'image/jpeg' }), mime: 'image/jpeg', bytes: 2_000_000, createdAt: new Date().toISOString() })
    await A.saveNote({ title: 'Mont Saana', body: 'La brume au sommet', attachmentIds: ['photo-1'] })
  })
  await setMeta(page, { syncUrl: BOX, syncToken: 'k', installedAt: '2026-01-01T00:00:00.000Z' })
  await expect(page.getByText('Copie en cours : 1 photo ou fichier encore à envoyer')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Réglages' }).click()
  await page.getByRole('button', { name: /^Données/ }).click()
  await expect(page.getByText('Photos et PDF : tous copiés (1)')).toBeVisible()

  const phone = await browser.newContext()
  const fresh = await phone.newPage()
  await serve(fresh)
  await openApp(fresh, 'http://localhost:5179/')
  await setMeta(fresh, { syncUrl: BOX, syncToken: 'k' })
  // Rouverte avant la restauration : sa copie vide ne doit pas remplacer la bonne
  await fresh.reload()
  await fresh.getByRole('button', { name: 'Réglages' }).click()
  await fresh.getByRole('button', { name: /^Données/ }).click()
  await fresh.getByRole('button', { name: 'Restaurer la copie automatique…' }).click()
  await fresh.getByRole('button', { name: 'Restaurer', exact: true }).click()
  await expect(fresh.getByText('Photos et PDF repris : 1')).toBeVisible()
  const back = await fresh.evaluate(async () => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { currentDb: () => { attachments: { get: (id: string) => Promise<{ blob: Blob }> }; notes: { toArray: () => Promise<Array<{ title: string }>> } } }
    return { size: (await A.currentDb().attachments.get('photo-1')).blob.size, notes: (await A.currentDb().notes.toArray()).map((n) => n.title) }
  })
  expect(back.size).toBe(2_000_000)
  expect(back.notes).toContain('Mont Saana')
  await phone.close()
})

test('V1.04 : une copie ratée se voit et repart d’un geste, et la date à restaurer se choisit', async ({ page }) => {
  let down = true
  const copies: Array<{ at: string; body: Buffer }> = []
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await page.route(`${BOX}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const json = (v: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v), headers: cors })
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (!url.pathname.startsWith('/backup')) return route.fulfill({ status: 404, body: 'Introuvable', headers: cors })
    if (down) return route.fulfill({ status: 500, body: 'non', headers: cors })
    if (url.pathname === '/backup' && req.method() === 'POST') { copies.unshift({ at: new Date().toISOString(), body: req.postDataBuffer()! }); return json({ at: copies[0].at, size: copies[0].body.length }) }
    if (url.pathname === '/backup') return json(copies.map((c) => ({ at: c.at, size: c.body.length, parts: 1 })))
    if (url.pathname === '/backup/part') return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: copies.find((c) => c.at === url.searchParams.get('at'))!.body, headers: cors })
    return json([])
  })
  const note = (title: string) => page.evaluate(async (t) => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { saveNote: (n: unknown) => Promise<unknown> }
    await A.saveNote({ title: t, body: 'x' })
  }, title)
  await openApp(page)
  await note('Lundi')
  await setMeta(page, { syncUrl: BOX, syncToken: 'k', installedAt: '2026-01-01T00:00:00.000Z', cloudBackupAt: new Date(Date.now() - 4 * 864e5).toISOString() })
  await page.reload()
  await expect(page.getByText('Pas de copie de tes données depuis 4 jours.')).toBeVisible()
  await page.getByText('Pas de copie de tes données depuis 4 jours.').click()
  await expect(page.getByText('Le dernier envoi a échoué. Boîte aux lettres : erreur 500.')).toBeVisible()
  down = false
  await page.getByRole('button', { name: 'Copier maintenant' }).click()
  await expect(page.getByText('Copie envoyée')).toBeVisible()
  await expect(page.getByText('Le dernier envoi a échoué')).toHaveCount(0)

  await note('Mardi')
  await page.evaluate(async () => { await ((await import(/* @vite-ignore */ '/src/bridge/backup.ts' as string)) as { cloudBackupNow: () => Promise<string> }).cloudBackupNow() })
  await page.getByRole('button', { name: 'Restaurer la copie automatique…' }).click()
  await expect(page.getByText(/^Elle contient .* 2 notes/)).toBeVisible()
  await page.getByLabel('Copie du').selectOption({ index: 1 })
  await expect(page.getByText(/^Elle contient .* 1 notes/)).toBeVisible()
})
