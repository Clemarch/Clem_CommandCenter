import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { looksLikeTrip, parseTrip } from './trip'
import { currentTrip, getTrips } from './tripImport'
import { runPendingJarvisInbox } from './jarvis/run'
import { importTripPdf, tripOfProject } from './tripPdf'

/** Carnet fictif au même gabarit qu'un PDF d'itinéraire (texte tel que l'iPhone l'extrait). */
const carnet = (v: number, extra = '') => `\fVOYAGE TEST
Japon · Corée
du lundi 7 décembre 2026 au mardi 5 janvier 2027
Version ${v} du 6 décembre 2026, 10 h — Kyoto rallongé d'une nuit,
ryokan choisi.
L'ESSENTIEL EN HAUT DE PAGE

Réservé : le vol aller.
Maintenant : le pass JR 7 jours (à acheter avant le départ).
Mercredi 9 au plus tard : le ryokan de Kyoto (nuit du ven. 11).
Les amis viennent à Osaka ou pas : à décider.

SOMMAIRE
• 1. Le voyage en un coup d'œil
• 2. Japon — Tokyo et Kyoto (jour par jour)
• 3. Corée — janvier

Voyage test — Version ${v} du 6 décembre 2026, 10 h
1
\f1. LE VOYAGE EN UN COUP D'ŒIL
Tokyo, Kyoto, puis Séoul.
\f2. JAPON — TOKYO ET KYOTO, JOUR
PAR JOUR
LUNDI 7 DÉCEMBRE — Arrivée à Tokyo,
Shinjuku le soir
• Après-midi : sieste.
• Aujourd'hui, à faire : retirer des yens, acheter la carte Suica, et réserver le restaurant de sushis.
On dort : Shinjuku (nuit 1 sur 2).
MARDI 8 DÉCEMBRE (férié) — Asakusa et Ueno
• 19h30 · Dîner à Asakusa ; réserver le bain onsen de demain.
Comment réserver : sur place.
On dort : Shinjuku (nuit 2 sur 2). Calme.
Voyage test — Version ${v} du 6 décembre 2026, 10 h
2
\fVENDREDI 11 DÉCEMBRE — Kyoto, Fushimi Inari
• Temples. ${extra}
On dort : Kyoto, ryokan (1 nuit).
\f3. CORÉE — JANVIER
Séoul, à préparer.
`

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`trip-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
})
afterEach(() => vi.useRealTimers())

describe('carnet de voyage : lecture', () => {
  it('reconnaît le gabarit, pas un texte ordinaire', () => {
    expect(looksLikeTrip(carnet(1))).toBe(true)
    expect(looksLikeTrip('Bonjour, merci de renvoyer le contrat du 3 au 5 décembre.'.repeat(20))).toBe(false)
  })
  it('titre, période, version, essentiel, parties, jours, tâches', () => {
    const t = parseTrip(carnet(4))!
    expect(t).toMatchObject({ key: 'voyage-test', title: 'Voyage test', subtitle: 'Japon · Corée', start: '2026-12-07', end: '2027-01-05', version: 4, versionLabel: 'Version 4 du 6 décembre 2026, 10 h' })
    expect(t.changes).toBe("Kyoto rallongé d'une nuit, ryokan choisi.")
    expect(t.essentials).toEqual(['Réservé : le vol aller.', 'Maintenant : le pass JR 7 jours (à acheter avant le départ).', 'Mercredi 9 au plus tard : le ryokan de Kyoto (nuit du ven. 11).', 'Les amis viennent à Osaka ou pas : à décider.'])
    expect(t.todos.map((x) => [x.title, x.deadline?.slice(0, 10)])).toEqual([
      ['Réserver le pass JR 7 jours (à acheter avant le départ)', undefined],
      ['Réserver le ryokan de Kyoto (nuit du ven. 11)', new Date(2026, 11, 9, 20).toISOString().slice(0, 10)],
      ['Décider : Les amis viennent à Osaka ou pas', undefined],
    ])
    // Une partie faite seulement de jours est gardée : ses jours y seront rangés
    expect(t.sections.map((s) => s.title)).toEqual(["Le voyage en un coup d'œil", 'Japon — Tokyo et Kyoto (jour par jour)', 'Corée — janvier'])
    expect(t.days.map((d) => [d.place, d.section])).toEqual([
      ['Shinjuku', 'Japon — Tokyo et Kyoto (jour par jour)'], ['Shinjuku', 'Japon — Tokyo et Kyoto (jour par jour)'], ['Kyoto', 'Japon — Tokyo et Kyoto (jour par jour)'],
    ])
    expect(t.days.map((d) => [d.date, d.label, d.title, d.sleep, d.holiday])).toEqual([
      ['2026-12-07', 'lun. 7 déc.', 'Arrivée à Tokyo, Shinjuku le soir', 'Shinjuku (nuit 1 sur 2)', undefined],
      ['2026-12-08', 'mar. 8 déc.', 'Asakusa et Ueno', 'Shinjuku (nuit 2 sur 2)', true],
      ['2026-12-11', 'ven. 11 déc.', 'Kyoto, Fushimi Inari', 'Kyoto, ryokan (1 nuit)', undefined],
    ])
    // Chaque tâche dit où et quand ; « demain » devient une date ; réserver = importante avec échéance, le reste = utile
    expect(t.days[0].todos.map((x) => [x.title, x.importance, !!x.deadline, !!x.windowEnd])).toEqual([
      ['Retirer des yens — Shinjuku, lun. 7 déc.', 1, false, true],
      ['Acheter la carte Suica — Shinjuku, lun. 7 déc.', 1, false, true],
      ['Réserver le restaurant de sushis — Shinjuku, lun. 7 déc.', 2, true, false],
    ])
    expect(t.days[1].todos.map((x) => [x.title, new Date(x.dueAt!).getHours()])).toEqual([['Réserver le bain onsen du mer. 9 déc. — Shinjuku, mar. 8 déc.', 19]])
    expect(t.todos.map((x) => x.importance)).toEqual([3, 3, 2])
    expect(t.days[0].body).not.toContain('Version 4')
  })
})

describe('carnet de voyage : texte mis à plat (ancien script de synchro)', () => {
  it('retrouve version, jours, nuits et tâches', () => {
    const t = parseTrip(carnet(4).replace(/[\n\f]+/g, ' '))!
    expect(t).toMatchObject({ title: 'Voyage test', version: 4, start: '2026-12-07' })
    expect(t.days.map((d) => [d.date, d.sleep])).toEqual([['2026-12-07', 'Shinjuku (nuit 1 sur 2)'], ['2026-12-08', 'Shinjuku (nuit 2 sur 2)'], ['2026-12-11', 'Kyoto, ryokan (1 nuit)']])
    expect(t.days[0].todos.map((x) => x.title)).toEqual(['Retirer des yens — Shinjuku, lun. 7 déc.', 'Acheter la carte Suica — Shinjuku, lun. 7 déc.', 'Réserver le restaurant de sushis — Shinjuku, lun. 7 déc.'])
    expect(t.todos.length).toBeGreaterThanOrEqual(2)
    // Lignes gardées par Cockpit Sync V0.12 (séparateur U+2029)
    expect(parseTrip(carnet(4).replace(/\n/g, '\u2029'))?.sections.length).toBe(3)
  })
})

describe('carnet de voyage : rangement par la feuille de partage ou Rappels', () => {
  it('crée projet, notes et tâches ; la version suivante met à jour sans doublon', async () => {
    await A.captureInbox({ kind: 'text', text: `Jarvis\n---\n${carnet(4)}`, source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toContain('Voyage « Voyage test » v4 rangé : 3 jours, 3 notes, 7 tâches à faire (nouveau projet)')
    // V0.71 : sans le fichier, il est dit que le document manque
    expect(r.message).toContain('Seul le texte est arrivé')
    const project = (await db.projects.toArray()).find((p) => p.name === 'Voyage test')!
    expect(project.emoji).toBe('✈️')
    const notes = await db.notes.toArray()
    // L'essentiel (avec le coup d'œil), puis une note par partie : plus de note par jour
    expect(notes.map((n) => n.title).sort()).toEqual(['Corée — janvier', 'Japon — Tokyo et Kyoto (jour par jour)', "L'essentiel · Voyage test"])
    expect(notes.every((n) => n.projectId === project.id && n.tags.includes('voyage'))).toBe(true)
    expect(notes.find((n) => n.title === "L'essentiel · Voyage test")!.body).toContain('• Maintenant : le pass JR')
    expect(notes.find((n) => n.title.startsWith("L'essentiel"))!.body).toContain("▸ Le voyage en un coup d'œil\nTokyo, Kyoto, puis Séoul.")
    expect(notes.find((n) => n.title.startsWith('Japon'))!.body).toContain('▸ mar. 8 déc. · Asakusa et Ueno\nJour férié.')
    const tasks = await db.tasks.toArray()
    expect(tasks.map((t) => t.title).sort((a, b) => a.localeCompare(b, 'fr'))).toEqual([
      'Acheter la carte Suica — Shinjuku, lun. 7 déc.', 'Décider : Les amis viennent à Osaka ou pas', 'Réserver le bain onsen du mer. 9 déc. — Shinjuku, mar. 8 déc.', 'Réserver le pass JR 7 jours (à acheter avant le départ)',
      'Réserver le restaurant de sushis — Shinjuku, lun. 7 déc.', 'Réserver le ryokan de Kyoto (nuit du ven. 11)', 'Retirer des yens — Shinjuku, lun. 7 déc.',
    ])
    // Jamais 0 : chaque tâche a une importance et une urgence, et l'urgence monte avec l'échéance
    expect(tasks.every((t) => t.importance >= 1 && t.urgency >= 1)).toBe(true)
    const ryokan = tasks.find((t) => t.title.startsWith('Réserver le ryokan'))!
    expect([ryokan.importance, ryokan.urgency]).toEqual([3, 2])
    await A.sweepTasks(new Date(2026, 11, 9, 8))
    expect((await db.tasks.get(ryokan.id))!.urgency).toBe(3)
    expect((await currentTrip())?.days?.[0]).toMatchObject({ title: 'Arrivée à Tokyo, Shinjuku le soir', sleep: 'Shinjuku (nuit 1 sur 2)', place: 'Shinjuku', noteKey: 'section:japon-tokyo-et-kyoto-jour-par-jour' })
    expect((await currentTrip())?.days?.[0].body).toContain('Aujourd')

    // Une tâche faite ne revient pas ; la v5 réécrit les notes et ajoute ce qui est nouveau
    const yens = (await db.tasks.toArray()).find((t) => t.title.startsWith('Retirer des yens'))!
    await A.completeTask(yens.id)
    await A.captureInbox({ kind: 'text', text: carnet(5, 'Réserver le dîner kaiseki.'), source: 'reminders' })
    const [r2] = await runPendingJarvisInbox()
    expect(r2.message).toMatch(/^« Voyage test » mis à jour \(v4 → v5\) : 2 notes modifiées, 1 nouvelle tâche\. Kyoto rallongé/)
    expect(await db.notes.count()).toBe(3)
    expect((await db.tasks.toArray()).filter((t) => t.title.startsWith('Retirer des yens')).length).toBe(1)
    expect((await db.tasks.toArray()).some((t) => t.title === 'Réserver le dîner kaiseki — Kyoto, ven. 11 déc.')).toBe(true)
    expect((await getTrips())['voyage-test'].version).toBe(5)

    // Une version plus ancienne est ignorée ; Annuler défait un import
    await A.captureInbox({ kind: 'text', text: carnet(3), source: 'reminders' })
    const [r3] = await runPendingJarvisInbox()
    expect(r3.message).toMatch(/version 3 : plus ancienne que la 5/)
    await r2.undo!()
    expect((await getTrips())['voyage-test'].version).toBe(4)
    expect((await db.tasks.toArray()).some((t) => t.title.startsWith('Réserver le dîner kaiseki'))).toBe(false)
  })
  it('un carnet rangé à l’ancienne (une note par jour, tâches sans contexte ni niveaux) est remis en ordre au prochain envoi', async () => {
    await A.captureInbox({ kind: 'text', text: carnet(4), source: 'reminders' })
    await runPendingJarvisInbox()
    // On simule le rangement V0.12 : notes par jour, tâches nues, pas de mémoire des titres (sauf une tâche renommée)
    const rec = (await getTrips())['voyage-test']
    const dayNote = await A.saveNote({ title: 'lun. 7 déc. · Arrivée', body: 'x', projectId: rec.projectId })
    const tasks = await db.tasks.toArray()
    for (const t of tasks) await db.tasks.update(t.id, { title: t.title.replace(/ — .*$/, ''), importance: 0, importanceSource: 'rule', urgency: 0 })
    const sushi = tasks.find((t) => t.title.startsWith('Réserver le restaurant'))!
    await db.tasks.update(sushi.id, { title: 'Sushis chez Jiro' }) // renommée à la main : on n'y touche plus
    await A.setMeta('trips', { 'voyage-test': { ...rec, notes: { ...rec.notes, 'day:2026-12-07': dayNote.id }, taskTitles: { [Object.keys(rec.tasks).find((k) => rec.tasks[k] === sushi.id)!]: 'Réserver le restaurant de sushis — Shinjuku, lun. 7 déc.' } } })
    await A.captureInbox({ kind: 'text', text: carnet(4), source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toMatch(/6 tâches précisées, 1 note en moins/)
    expect((await db.notes.get(dayNote.id))?.deletedAt).toBeTruthy()
    const after = await db.tasks.toArray()
    expect(after.find((t) => t.id === sushi.id)!.title).toBe('Sushis chez Jiro')
    expect(after.filter((t) => t.id !== sushi.id).every((t) => / — |^Décider|^Réserver le (pass|ryokan)/.test(t.title) && t.importance >= 1 && t.urgency >= 1)).toBe(true)
    await r.undo!()
    expect((await db.notes.get(dayNote.id))?.deletedAt).toBeFalsy()
  })
  it('un carnet déjà dans l’Inbox (arrivé avant) est rangé aussi', async () => {
    const id = await A.captureInbox({ kind: 'text', text: carnet(1), source: 'reminders' })
    await db.inbox.update(id, { autoTried: true })
    const [r] = await runPendingJarvisInbox()
    expect(r.ok).toBe(true)
    expect((await db.inbox.get(id))?.status).toBe('triaged')
  })
  it('un carnet devenu tâche géante avant la V0.12 est rangé en voyage, et la tâche retirée (Annuler la remet)', async () => {
    const flat = carnet(4).replace(/[\n\f]+/g, ' ')
    const id = await A.createTask({ title: flat, dueAt: new Date(2026, 11, 6, 10).toISOString() })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toMatch(/^Voyage « Voyage test » v4 rangé : 3 jours/)
    expect((await db.tasks.get(id))?.deletedAt).toBeTruthy()
    expect(await runPendingJarvisInbox()).toEqual([])
    await r.undo!()
    expect((await db.tasks.get(id))?.deletedAt).toBeFalsy()
    expect(await getTrips()).toEqual({})
    expect(await runPendingJarvisInbox()).toEqual([])
  })
  it('la synchro vers Rappels coupe un titre géant (plus d’erreur 413)', async () => {
    const { buildExportPacket, selectForExport } = await import('../bridge/remindersBridge')
    const id = await A.createTask({ title: 'mot '.repeat(30000), dueAt: new Date(2026, 11, 8, 9).toISOString() })
    const out = selectForExport({ tasks: [(await db.tasks.get(id))!], lists: [], listItems: [] }, new Date())
    expect(out[0].title.length).toBeLessThanOrEqual(300)
    expect(buildExportPacket(out, new Date()).length).toBeLessThan(1000)
  })
})

describe('carnet de voyage : PDF importé dans le Cockpit', () => {
  it('le PDF est gardé (lecteur), son texte rangé comme un carnet ; Annuler retire tout', async () => {
    const pdf = new Blob(['%PDF-1.4 faux'], { type: 'application/pdf' })
    const r = await importTripPdf(pdf, async () => carnet(4))
    expect(r.message).toMatch(/^Voyage « Voyage test » v4 rangé : 3 jours, 3 notes, 7 tâches.* · PDF lisible dans le Cockpit$/)
    const trip = (await tripOfProject(r.projectId!))!
    expect(trip.pdfId).toBeTruthy()
    expect((await db.attachments.get(trip.pdfId!))?.mime).toBe('application/pdf')
    // Le ménage des pièces jointes garde le PDF d'un carnet
    await A.purgeTrash()
    expect(await db.attachments.get(trip.pdfId!)).toBeTruthy()
    // Un nouvel envoi par Rappels (sans PDF) garde le PDF
    await A.captureInbox({ kind: 'text', text: carnet(5), source: 'reminders' })
    await runPendingJarvisInbox()
    expect((await getTrips())['voyage-test'].pdfId).toBe(trip.pdfId)
    await r.undo!()
    expect(await db.attachments.get(trip.pdfId!)).toBeUndefined()
  })
  it('un PDF qui n’est pas un carnet est refusé sans rien créer', async () => {
    const r = await importTripPdf(new Blob(['x']), async () => 'Facture du 3 décembre')
    expect(r.ok).toBe(false)
    expect(await db.attachments.count()).toBe(0)
  })
})
