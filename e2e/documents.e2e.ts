import type { Page } from '@playwright/test'
import { expect, openApp, test } from './fixtures'

/** V0.52 : la page Documents, à côté des notes, et la fiche d'un PDF. Tout se passe hors IA. */
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d }
const fr = (d: Date) => d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })

async function addDoc(page: Page, name: string, text: string, project?: string) {
  await page.evaluate(async ([n, t, p]) => {
    const [D, A] = (await Promise.all([import(/* @vite-ignore */ '/src/domain/docPdf.ts' as string), import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)])) as [
      { importDocPdf: (f: Blob, n: string, t: string) => Promise<{ noteId: string }> }, { createProject: (p: { name: string }) => Promise<string>; setNoteMeta: (id: string, p: { projectId: string }) => Promise<void> }]
    const r = await D.importDocPdf(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), n, t)
    if (p) await A.setNoteMeta(r.noteId, { projectId: await A.createProject({ name: p }) })
  }, [name, text, project] as [string, string, string | undefined])
}

test('V0.52 : un planning et une facture vivent dans Documents, pas en notes vides ; la fiche propose agenda et tâches', async ({ page }) => {
  await openApp(page)
  await addDoc(page, 'Planning cuisine.pdf', `Planning du chantier\n${fr(day(3))} Démolition\n${fr(day(4))} Plomberie, 9h`, 'Cuisine')
  await addDoc(page, 'Facture EDF.pdf', `EDF\nFacture n° 10293847565\nNet à payer avant le ${fr(day(20))} : 84,20 €`)
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await expect(page.getByText('Planning cuisine')).toBeHidden()
  await page.getByRole('tab', { name: 'Documents' }).click()
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Utile maintenant' })).toContainText('Planning cuisine')
  await expect(page.getByRole('region', { name: 'Sans projet' })).toContainText('à payer')
  // Chaque bouton dit ce qu'il fait, et Jarvis s'ouvre avec le document cité
  await expect(page.getByRole('region', { name: 'Utile maintenant' }).getByRole('button', { name: 'Ouvrir le PDF' })).toBeVisible()
  await page.getByRole('region', { name: 'Utile maintenant' }).getByRole('button', { name: 'Demander à Jarvis' }).click()
  await expect(page.getByRole('dialog', { name: 'Jarvis' })).toContainText('Planning cuisine')
  await page.getByRole('button', { name: 'Fermer' }).click()
  // Recherche dans le texte du PDF
  await page.getByPlaceholder('Rechercher dans les documents').fill('plomberie')
  await expect(page.getByText('Facture EDF')).toBeHidden()
  await page.getByRole('region', { name: 'Cuisine' }).getByRole('button').click()
  // La fiche : dates, puis proposition à cocher dans la conversation
  await expect(page.getByRole('list', { name: 'Dates du document' })).toContainText('Plomberie')
  await page.getByRole('button', { name: 'Ajouter ses dates à l’agenda' }).click()
  await page.getByRole('button', { name: 'Tout appliquer' }).click()
  await expect(page.getByText(/Plomberie/).last()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Tout appliquer' })).toBeHidden()
})

test('V0.52 : facture marquée payée, type changé, document verrouillé, puis supprimé avec Annuler', async ({ page }) => {
  await openApp(page)
  await addDoc(page, 'Facture EDF.pdf', `EDF\nFacture n° 10293847565\nNet à payer avant le ${fr(day(20))} : 84,20 €`)
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await page.getByRole('tab', { name: 'Documents' }).click()
  await page.getByRole('button', { name: /Facture EDF/ }).click()
  await page.getByRole('button', { name: 'Marquer payée' }).click()
  await expect(page.getByText('payée', { exact: true })).toBeVisible()
  await page.getByLabel('Type').selectOption('contract')
  await expect(page.getByText('Contrat').first()).toBeVisible()
  await page.getByRole('checkbox').click()
  await expect(page.getByRole('checkbox')).toBeChecked()
  await expect(page.getByRole('button', { name: /Résumer/ })).toBeHidden()
  await page.getByRole('button', { name: 'Supprimer' }).click()
  await expect(page.getByText('Tes PDF et tes billets en image', { exact: false })).toBeVisible()
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('button', { name: /Facture EDF/ })).toBeVisible()
})

test('V0.64 : la note d’une phrase née d’un e-mail redevient un document, rangé dans son projet', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as {
      createProject: (p: { name: string }) => Promise<string>; saveNote: (n: object) => Promise<unknown>; currentDb: () => { attachments: { add: (a: object) => Promise<unknown> } } }
    await A.createProject({ name: 'Vietnam' })
    await A.createProject({ name: 'Maldives' })
    const add = async (id: string, subject: string, text: string) => {
      await A.currentDb().attachments.add({ id, blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }), mime: 'application/pdf', bytes: 8, name: `${id}.pdf`, text, createdAt: new Date().toISOString() })
      await A.saveNote({ title: `📎 ${subject}`, body: `Pièce jointe « ${id}.pdf » de l’e-mail de A. Martin du 23 décembre 2026.`, attachmentIds: [id] })
    }
    await add('bus_booking_90817263', 'Fwd: Booking confirmation #ZZTOP42', 'Booking confirmation\nPassenger: A. Martin\nHoi An → Hue\nSeat 12')
    await add('vol_44556677', 'Fwd: Vol Hanoi vers les Maldives', 'Billet électronique\nPassager : A. Martin\nHanoi → Maldives')
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await expect(page.getByText('Fwd:')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Documents' }).click()
  await page.getByRole('region', { name: 'Vietnam' }).getByRole('button', { name: /Hoi An → Hue/ }).click()
  await expect(page.getByText(/Reçu par e-mail/)).toContainText('Booking confirmation')
  await page.getByRole('button', { name: 'Retour' }).click()
  // Deux pays, deux projets : la fiche demande
  await page.getByRole('region', { name: 'Sans projet' }).getByRole('button', { name: /Vol Hanoi/ }).click()
  await expect(page.getByText('Dans quel projet ?')).toBeVisible()
  await page.getByRole('group', { name: 'Choisir le projet' }).getByRole('button', { name: 'Maldives' }).click()
  await expect(page.getByText('Dans quel projet ?')).toBeHidden()
  await expect(page.getByLabel('Projet')).toBeVisible()
})

test('V0.65 : le billet du moment en tête de l’accueil, la journée décalée en un geste, le billet en image plein écran', async ({ page }) => {
  // 9h du matin : le bus part à 10h30 alors que le carnet dit 9h30
  const at = new Date()
  at.setHours(9, 0, 0, 0)
  await page.clock.setFixedTime(at)
  await openApp(page)
  await page.evaluate(async () => {
    const [D, A] = (await Promise.all([import(/* @vite-ignore */ '/src/domain/docPdf.ts' as string), import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)])) as [
      { importDocPdf: (f: Blob, n: string, t: undefined, o: object) => Promise<unknown> }, { setMeta: (k: string, v: unknown) => Promise<void> }]
    const d = new Date()
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    await A.setMeta('trips', { vn: { key: 'vn', title: 'Vietnam', projectId: 'x', start: day, end: day, importedAt: d.toISOString(), notes: {}, tasks: {}, days: [{ date: day, label: 'AUJOURD’HUI', title: 'Route vers Hue', todos: [], body: '• 9h30-11h · Bus Hoi An → Hue\n• 12h-13h · Déjeuner au marché' }] } })
    const c = document.createElement('canvas')
    c.width = 60
    c.height = 90
    c.getContext('2d')!.fillRect(0, 0, 60, 90)
    const png = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
    await D.importDocPdf(png, 'billet.png', undefined, { mail: { subject: 'Billet', at: d.toISOString(), made: 'Bus Hoi An → Hue' }, about: { day, time: '10:30', end: '12:00', text: 'Bus Hoi An → Hue' } })
  })
  const ticket = page.getByRole('region', { name: 'Ton billet' })
  await expect(ticket).toContainText('Dans 1h30')
  await ticket.getByRole('button', { name: 'Voir le billet' }).click()
  await expect(page.getByRole('dialog').getByRole('img', { name: 'Bus Hoi An → Hue' })).toBeVisible()
  await page.getByRole('button', { name: 'Fermer' }).click()
  const shift = page.getByRole('region', { name: 'Journée à décaler' })
  await expect(shift).toContainText('Ton billet dit 10h30, ton programme 9h30')
  await expect(shift.getByRole('list', { name: 'Nouveaux horaires' })).toContainText('13h')
  await shift.getByRole('button', { name: 'Décaler la journée' }).click()
  await expect(shift).toBeHidden()
  await page.getByRole('status').getByRole('button', { name: 'Annuler' }).click()
  await expect(shift).toBeVisible()
  await ticket.getByRole('button', { name: 'Masquer' }).click()
  await expect(ticket).toBeHidden()
})

test('V0.71 : le suivi montre un fichier qui bloque, avec sa raison ; un fichier Word s’ajoute et se relit', async ({ page }) => {
  await openApp(page)
  await page.evaluate(async () => {
    const A = (await import(/* @vite-ignore */ '/src/domain/actions/index.ts' as string)) as { setMeta: (k: string, v: unknown) => Promise<void> }
    await A.setMeta('intake', [
      { id: 'a', name: 'Billet bus.pdf', from: 'mail', at: new Date().toISOString(), step: 'error', tries: 6, error: 'Message introuvable' },
      { id: 'b', name: 'Itinéraire.pdf', from: 'share', at: new Date().toISOString(), step: 'download', part: 0.5, tries: 0 },
    ])
  })
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await page.getByRole('tab', { name: 'Documents' }).click()
  const box = page.getByRole('region', { name: 'Documents en cours' })
  await expect(box.getByRole('progressbar', { name: 'Itinéraire.pdf' })).toHaveAttribute('aria-valuenow', '40')
  await expect(box).toContainText('Message introuvable')
  await box.getByRole('button', { name: 'Masquer' }).click()
  await expect(box).not.toContainText('Billet bus.pdf')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Bail.rtf', mimeType: 'application/rtf', buffer: Buffer.from('{\\rtf1 Contrat de bail\\par Locataire}') })
  await expect(page.getByText('Contrat').first()).toBeVisible()
  await page.getByRole('button', { name: 'Ouvrir le fichier' }).click()
  await expect(page.getByRole('dialog', { name: 'Bail' })).toContainText('Contrat de bail')
})

/** Un vrai PDF, une ligne par page. */
function pdfOf(pages: string[]): Buffer {
  const n = pages.length
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${n}/Kids[${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}]>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flatMap((t, i) => { const s = `BT /F1 14 Tf 40 700 Td (${t}) Tj ET`; return [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`, `<</Length ${s.length}>>stream\n${s}\nendstream`] }),
  ]
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p })
  const x = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

test('V0.72 : la recherche trouve le passage d’un PDF et l’ouvre à sa page', async ({ page }) => {
  await openApp(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Notes' }).click()
  await page.getByRole('tab', { name: 'Documents' }).click()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Notice chaudiere.pdf', mimeType: 'application/pdf', buffer: pdfOf(['Mode d emploi', 'Installation murale', 'Pour purger le radiateur, tourner la vis de gauche', 'Garantie']) })
  await expect(page.getByText('4 pages, 4 passages : Jarvis cherche dedans, par les mots')).toBeVisible()
  await page.getByRole('button', { name: 'Retour' }).first().click()
  await page.getByRole('navigation').getByRole('button', { name: 'Cockpit' }).click()
  await page.getByRole('button', { name: /^Rechercher/ }).first().click()
  await page.getByRole('searchbox').fill('comment purger radiateurs')
  const hit = page.getByRole('button', { name: /Notice chaudiere.*page 3/ })
  await expect(hit).toContainText('tourner la vis')
  await hit.click()
  const reader = page.getByRole('dialog', { name: 'Notice chaudiere' })
  await expect(reader).toContainText('4/4')
  await expect(reader.locator('canvas[data-page="3"]')).toBeInViewport({ ratio: 0.5 })
})
