import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { blockOf, createNotebook, deleteNotebook, fileIntoNotebook, fileQuietNotes, insertBlock, keepsFacts, notebookOf, notebookSources, notebookSuggestions, rubricOf, RUBRICS, sectionText, takeOut, tidyNotebook } from './notebook'

const R = (key: string) => RUBRICS.find((r) => r.key === key)!

describe('V0.48 : carnets de projet, la partie sans base', () => {
  it('chaque passage trouve sa rubrique (sans IA)', () => {
    expect(rubricOf('Libraire française à vanha rauma', '').key).toBe('see')
    expect(rubricOf('', 'Cafe Lune à Lukla : rooftop, curry délicieux. Prévoir du liquide, train Pokhara–Lukla en 2e classe.').key).toBe('eat')
    expect(rubricOf('Visa', 'Exemption 60 jours, passeport valable 6 mois').key).toBe('tips')
    expect(rubricOf('Train de nuit Helsinki → Vanha Rauma', 'Couchette en 2e classe').key).toBe('move')
    expect(rubricOf('Idée en vrac', 'Penser à la suite').key).toBe('misc')
  })
  it('un passage garde son titre, sa date, et ses titres deviennent du gras', () => {
    const b = blockOf({ title: '', body: 'Lohi Keitto Iso Mari\n## Adresse\nPunavuori soi 7', createdAt: '2026-12-20T05:00:00Z' })
    expect(b).toMatch(/^### Lohi Keitto Iso Mari\n_20 déc\. 2026_\n\n\*\*Adresse\*\*\nPunavuori soi 7$/)
  })
  it('les rubriques suivent l’ordre du carnet, chaque passage à la fin de la sienne', () => {
    let doc = '> 💡 intro\n'
    doc = insertBlock(doc, R('tips'), '### Visa\n_1_')
    doc = insertBlock(doc, R('eat'), '### Resto A\n_2_')
    doc = insertBlock(doc, R('tips'), '### markka\n_3_')
    doc = insertBlock(doc, R('route'), '### Étapes\n_4_')
    const heads = doc.split('\n').filter((l) => l.startsWith('## '))
    expect(heads).toEqual(['## 🗺️ Itinéraire', '## 🍜 Où manger', '## 💡 Pratique'])
    expect(sectionText(doc, '💡 Pratique')).toBe('### Visa\n_1_\n\n### markka\n_3_')
    expect(doc.startsWith('> 💡 intro')).toBe(true)
  })
  it('la mise au propre ne doit perdre ni chiffre, ni lien, ni mot', () => {
    const before = '### Resto A\n_1 déc._\nLohi Keitto à 60 markkas, https://maps.app/x\n\n### Resto A\n_2 déc._\nLohi Keitto à 60 markkas, ouvert 8h-16h'
    expect(keepsFacts(before, '### Resto A\n_2 déc._\n- **Lohi Keitto** à 60 markkas, ouvert 8h-16h\n- https://maps.app/x')).toBe(true)
    expect(keepsFacts(before, '### Resto A\nLohi Keitto pas cher')).toBe(false)
  })
})

describe('V0.48 : carnets de projet dans la base', () => {
  let db: CockpitDB
  let pid: string
  beforeEach(async () => {
    db = new CockpitDB(`book-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    pid = await A.createProject({ name: 'Finlande', emoji: '🇹🇭' })
  })
  const old = async (id: string) => db.notes.update(id, { updatedAt: '2026-12-01T00:00:00Z' })

  it('3 notes séparées : carnet proposé ; réunies en un geste, annulable', async () => {
    const a = await A.saveNote({ title: 'Visa', body: 'Exemption 60 jours', projectId: pid })
    await A.saveNote({ title: 'Lohi Keitto Iso Mari', body: 'Resto à Vanha Rauma, 60 markkas', projectId: pid })
    await A.saveNote({ title: 'Temppeli Aukio', body: 'Temple à visiter le matin, Vanha Rauma', projectId: pid })
    await A.saveNote({ title: 'Libraire française à vanha rauma', body: '' })
    expect((await notebookSuggestions()).map((x) => x.count)).toEqual([3])
    const r = await createNotebook(pid)
    // la note sans projet est reconnue (« vanha rauma ») et entre aussi
    expect(r.count).toBe(4)
    const book = (await notebookOf(pid))!
    expect(book).toMatchObject({ title: '📓 Carnet · Finlande', pinned: true, notebook: true })
    expect(book.body).toContain('## 🍜 Où manger\n\n### Lohi Keitto Iso Mari')
    expect(book.body).toContain('### Libraire française à vanha rauma')
    expect(book.notebookDirty?.length).toBeGreaterThan(0)
    expect((await db.notes.get(a.id))).toMatchObject({ inNotebook: book.id })
    expect((await db.notes.get(a.id))!.deletedAt).toBeTruthy()
    expect(await notebookSources(book.id)).toHaveLength(4)
    expect(await notebookSuggestions()).toEqual([])
    await r.undo()
    expect(await notebookOf(pid)).toBeUndefined()
    expect((await db.notes.get(a.id))!.deletedAt).toBeUndefined()
  })

  it('une nouvelle note du projet entre dans le carnet (en quittant la note, ou au calme), avec Annuler', async () => {
    await createNotebook(pid)
    const n = await A.saveNote({ title: 'Soupe finnoise Kahvila Aino', body: 'Le meilleur resto de soupe finnoise', projectId: pid })
    const f = (await fileIntoNotebook(n.id))!
    expect(f.rubric).toBe('🍜 Où manger')
    expect((await notebookOf(pid))!.body).toContain('### Soupe finnoise Kahvila Aino')
    await f.undo()
    expect((await db.notes.get(n.id))!.deletedAt).toBeUndefined()
    expect((await notebookOf(pid))!.body).not.toContain('Kahvila Aino')
    // Au calme : seulement si la note n'a pas bougé depuis 10 min
    expect((await fileQuietNotes()).filed).toHaveLength(0)
    await old(n.id)
    const q = await fileQuietNotes()
    expect(q.filed.map((x) => x.noteId)).toEqual([n.id])
  })

  it('ressortie ou épinglée : elle reste à part ; supprimer le carnet rend les notes', async () => {
    const a = await A.saveNote({ title: 'Visa', body: 'Exemption', projectId: pid })
    const r = await createNotebook(pid)
    await takeOut(a.id)
    expect((await db.notes.get(a.id))).toMatchObject({ keepOut: true })
    await old(a.id)
    expect((await fileQuietNotes()).filed).toHaveLength(0)
    const p = await A.saveNote({ title: 'Plan', body: 'x', projectId: pid })
    await db.notes.update(p.id, { pinned: true })
    expect(await fileIntoNotebook(p.id)).toBeNull()
    const b = await A.saveNote({ title: 'Bus', body: 'Bus de nuit', projectId: pid })
    await fileIntoNotebook(b.id)
    const d = await deleteNotebook(r.id)
    expect(d.restored).toBe(1)
    expect((await db.notes.get(b.id))!.deletedAt).toBeUndefined()
    await d.undo()
    expect((await db.notes.get(b.id))!.deletedAt).toBeTruthy()
  })

  it('mise au propre : une requête par rubrique qui a du nouveau et plusieurs passages ; refusée si elle perd une info', async () => {
    await A.saveNote({ title: 'Resto A', body: 'Lohi Keitto 60 markkas', projectId: pid })
    await A.saveNote({ title: 'Resto A bis', body: 'Lohi Keitto 60 markkas, ouvert 8h', projectId: pid })
    await A.saveNote({ title: 'Visa', body: 'Exemption 60 jours', projectId: pid })
    const r = await createNotebook(pid)
    const asked: string[] = []
    const ok = (content: string) => (async (_u: unknown, init: { body: string }) => { asked.push(JSON.parse(init.body).feature); return new Response(JSON.stringify({ content })) }) as unknown as typeof fetch
    const t = await tidyNotebook(r.id, { url: 'https://x', token: 't' }, ok('### Resto A\n_21 déc._\n- **Lohi Keitto** 60 markkas, ouvert 8h'))
    // une seule rubrique a 2 passages : un seul appel
    expect(t.calls).toBe(1)
    expect(asked).toEqual(['carnet'])
    expect(t.ok).toBe(true)
    const book = (await notebookOf(pid))!
    expect(book.body).toContain('- **Lohi Keitto** 60 markkas, ouvert 8h')
    expect(book.notebookDirty).toBeUndefined()
    expect((await tidyNotebook(r.id, { url: 'https://x', token: 't' }, ok('x'))).message).toMatch(/Rien de nouveau/)
    // perte d'info : rien n'est remplacé
    await A.saveNote({ title: 'Resto B', body: 'Som tam 50 markkas', projectId: pid }).then((n) => fileIntoNotebook(n.id))
    const before = (await notebookOf(pid))!.body
    const bad = await tidyNotebook(r.id, { url: 'https://x', token: 't' }, ok('### Restos\nbons'))
    expect(bad.ok).toBe(false)
    expect((await notebookOf(pid))!.body).toBe(before)
  })
})

describe('V0.48 : audit', () => {
  let db: CockpitDB
  let pid: string
  beforeEach(async () => {
    db = new CockpitDB(`book2-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    pid = await A.createProject({ name: 'Finlande' })
  })
  it('les sources d’un carnet ne sont jamais purgées avec la corbeille', async () => {
    const a = await A.saveNote({ title: 'Visa', body: 'Exemption', projectId: pid })
    await createNotebook(pid)
    await A.purgeTrash(new Date(Date.now() + 60 * 864e5))
    expect(await db.notes.get(a.id)).toBeTruthy()
  })
  it('deux rangements en même temps : aucun passage perdu', async () => {
    const book = await createNotebook(pid)
    const ns = await Promise.all(['Resto 1', 'Resto 2', 'Resto 3'].map((t) => A.saveNote({ title: t, body: 'restaurant', projectId: pid })))
    await Promise.all([...ns.map((n) => fileIntoNotebook(n.id)), fileQuietNotes(new Date(Date.now() + 864e5))])
    const body = (await db.notes.get(book.id))!.body
    for (const t of ['Resto 1', 'Resto 2', 'Resto 3']) expect(body.split(`### ${t}`).length - 1).toBe(1)
  })
  it('une note sans projet avec un seul indice n’entre pas seule dans le carnet', async () => {
    await A.saveNote({ title: 'Billets', body: 'Billets rangés dans Google Drive', projectId: pid })
    await createNotebook(pid)
    const n = await A.saveNote({ title: 'Drive', body: 'mettre ça sur google drive' })
    expect(await fileIntoNotebook(n.id)).toBeNull()
  })
  it('quota IA atteint en cours de route : ce qui est déjà au propre est gardé', async () => {
    for (const t of ['Resto A', 'Resto B', 'Temple A', 'Temple B']) await A.saveNote({ title: t, body: t.startsWith('Resto') ? 'restaurant 50 markkas' : 'temple à visiter', projectId: pid })
    const r = await createNotebook(pid)
    let i = 0
    const f = (async () => (i++ === 0 ? new Response(JSON.stringify({ content: '### Restos\n- **Resto A** et **Resto B**, restaurant 50 markkas' })) : new Response('quota', { status: 429 }))) as unknown as typeof fetch
    const t = await tidyNotebook(r.id, { url: 'https://x', token: 't' }, f)
    expect(t.ok).toBe(true)
    expect(t.message).toMatch(/quota/)
    const book = (await db.notes.get(r.id))!
    expect(book.body).toContain('**Resto A** et **Resto B**')
    expect(book.notebookDirty).toEqual(['📍 À voir et à faire'])
  })
})
