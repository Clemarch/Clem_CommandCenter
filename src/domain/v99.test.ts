import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { clearTitles } from './jarvis/clearTitles'
import { keywordTitle, wordyTitle } from './keywords'
import { resetGraphCache } from './network'
import { createNotebook, fileIntoNotebook, notebookOf } from './notes/notebook'
import { pauseReread, rereadChanges, rereadPlan, rereadState, retryUnread, resumeReread, startReread, undoChange, undoReread } from './reread'

const reel = (n: string) => `https://www.instagram.com/reel/${n}/`
const RAW = `Jarvis\n---\n[Reel Instagram : ${reel('Raw01')}]\nTitre : Reel de @atelier.test\nSite : Instagram\nDescription : @atelier.test\nLégende : Dessiner un chat en 5 traits. Commente REQUIN pour le guide.`
const RAW_TITLE = 'Jarvis --- [Reel Instagram : Titre : Reel de @atelier.test Site : Instagram'
const ep = { url: 'https://box.example', token: 'k' }

let db: CockpitDB
let dead: Set<string>
let reads: string[]
let card: Record<string, unknown>
let fail: number
beforeEach(async () => {
  db = new CockpitDB(`v99-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  dead = new Set(); reads = []; fail = 0
  card = { title: 'Lampe lecture pliable', kind: 'product', summary: 'Une lampe de lecture qui se plie.', price: '39 €', where: 'Boutique Lumen', details: '- Lampe, 39 €' }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (String(url).endsWith('/read')) {
      reads.push(body.url)
      if (dead.has(body.url)) return new Response('Publication illisible', { status: 422 })
      return new Response(JSON.stringify({ url: body.url, kind: 'instagram', media: 'reel', title: 'Reel de @lumen.test', description: '@lumen.test', text: 'Légende : la Lampe de lecture pliable de Boutique Lumen, à 39 €, idéale à offrir aux grands lecteurs.' }))
    }
    if (fail) return new Response('raté', { status: fail })
    const sys = body.messages[0].content as string, user = body.messages.at(-1).content as string
    const content = sys.includes('Tu ranges un élément') ? JSON.stringify(card)
      : sys.includes('raccourcis des titres') ? JSON.stringify({ titles: [...user.matchAll(/^(\d+)\. titre : (.+)$/gm)].map((m) => ({ n: Number(m[1]), title: /sourdough|levain/.test(m[2]) ? 'Pain levain maison' : 'Invention Zanzibar' })) })
      : '# Chat en 5 traits\nEn bref : une méthode simple.\n## À retenir\n- Commencer par la moustache'
    return new Response(JSON.stringify({ content }))
  }))
})
afterEach(() => { vi.unstubAllGlobals() })
const list = async (name = 'Cadeaux Test') => A.createList(name)

describe('V0.99 : titres en mots-clés', () => {
  it('une phrase, un en-tête technique ou un compte n’est pas un titre', () => {
    for (const t of [RAW_TITLE, 'Reel de @atelier.test', 'https://www.instagram.com/reel/A1/', 'Une méthode très simple pour apprendre à dessiner', '']) expect(wordyTitle(t), t).toBe(true)
    for (const t of ['Chat en 5 traits', 'Lampe lecture pliable', 'Dentiste', 'Vidéo mariage Test']) expect(wordyTitle(t), t).toBe(false)
  })
  it('refuse ce qui est inventé', () => {
    expect(keywordTitle('« chat en 5 traits. »', 'Dessiner un chat en 5 traits')).toBe('Chat en 5 traits')
    expect(keywordTitle('Chat en 7 traits', 'Dessiner un chat en 5 traits')).toBeNull()
    expect(keywordTitle('Chat Zanzibar', 'Dessiner un chat')).toBeNull()
  })
  it('tâches : un ancien titre trop long de Jarvis est relu une fois ; le tien, remis avec Annuler, reste', async () => {
    const old = 'Réserver la grande table du fond pour le dîner du groupe'
    const id = await A.createTask({ title: old })
    const mine = await A.createTask({ title: 'Prévenir tout le monde que le rendez-vous a encore changé' })
    await A.setMeta('titlesSeen', { [id]: { titles: ['Table', old] }, [mine]: { titles: ['Prévenir tout le monde que le rendez-vous a encore changé', 'Prévenir groupe'] } })
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => { calls++; return new Response(JSON.stringify({ content: JSON.stringify({ titles: [{ n: 1, title: 'Réserver table dîner groupe' }] }) })) }))
    const r = await clearTitles({ ep })
    expect((await db.tasks.get(id))!).toMatchObject({ title: 'Réserver table dîner groupe', details: `Titre d’origine : ${old}` })
    expect((await db.tasks.get(mine))!.title).toMatch(/^Prévenir tout/)
    await r!.undo!()
    expect(await clearTitles({ ep })).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('V0.99 : relire les liens Instagram', () => {
  it('élément de liste : nom court, prix et boutique ; ta description reste ; tout s’annule', async () => {
    const l = await list()
    const long = 'Une super lampe à offrir à quelqu’un qui adore lire le soir'
    const id = await A.addListItem(l, long, { url: reel('Item1'), kind: 'link', notes: 'Pour Camille, couleur verte', info: { price: '35 €' } })
    const before = (await db.listItems.get(id))!
    expect(await rereadPlan()).toMatchObject({ items: 1, texts: 0 })
    await startReread({ ep })
    const it1 = (await db.listItems.get(id))!
    expect(it1).toMatchObject({ text: 'Lampe lecture pliable', kind: 'product', summary: 'Une lampe de lecture qui se plie.', info: { price: '35 €', where: 'Boutique Lumen' } })
    expect(it1.notes!.startsWith('Pour Camille, couleur verte')).toBe(true)
    expect(it1.notes).toContain(`Nom d’origine : ${long}`)
    expect(await rereadState()).toMatchObject({ on: false, done: 1, total: 1, unread: [] })
    await startReread({ ep })
    expect(reads).toHaveLength(1)
    // Un champ changé depuis reste, le reste revient
    await A.updateListItem(id, 'Lampe verte')
    expect(await undoReread()).toEqual({ undone: 1, kept: 0 })
    const back = (await db.listItems.get(id))!
    expect(back.text).toBe('Lampe verte')
    expect({ notes: back.notes, info: back.info, kind: back.kind, summary: back.summary }).toEqual({ notes: before.notes, info: before.info, kind: before.kind, summary: undefined })
    expect((await rereadPlan()).items).toBe(0)
  })
  it('un livre, une BD, un nom déjà court gardent leur nom', async () => {
    const l = await list()
    const names = ['BD : Le Phare imaginaire et la très longue nuit d’hiver — A. Test, B. Test', 'Lampe verte']
    const ids = await Promise.all(names.map((t, i) => A.addListItem(l, t, { url: reel(`Keep${i}`) })))
    await startReread({ ep })
    expect((await db.listItems.bulkGet(ids)).map((x) => x!.text)).toEqual(names)
  })
  it('passage brut dans un carnet : remis au propre, les autres passages intacts, Annuler', async () => {
    const pid = await A.createProject({ name: 'Dessin' })
    await A.saveNote({ title: RAW_TITLE, body: RAW, projectId: pid })
    await A.saveNote({ title: 'Mes crayons', body: 'HB et 2B, $& compris', projectId: pid })
    await createNotebook(pid)
    const old = (await notebookOf(pid))!.body
    expect(old).toContain('### Jarvis --- [Reel')
    expect((await rereadPlan()).texts).toBe(1)
    await startReread({ ep })
    const book = (await notebookOf(pid))!
    expect(book.body).toContain('### Chat en 5 traits\n_')
    expect(book.body).toContain(`Source : @atelier.test · ${reel('Raw01')}`)
    expect(book.body).toContain('**À retenir**')
    expect(book.body).toContain('HB et 2B, $& compris')
    expect(book.body).not.toContain('Jarvis ---')
    expect(book).toMatchObject({ notebook: true, pinned: true })
    expect(reads).toHaveLength(0) // le texte était déjà là
    const [c] = await rereadChanges()
    expect(await undoChange(c)).toBe(true)
    expect((await notebookOf(pid))!.body).toBe(old)
    expect((await rereadPlan()).texts).toBe(0)
  })
  it('liens seuls dans une note : décrits au-dessus, ton texte ne bouge pas', async () => {
    const n = await A.saveNote({ title: 'Idées test', body: `À voir avec Camille\n${reel('Bare1')}\nEt aussi :\n- ${reel('Bare2')}` })
    dead.add(reel('Bare2'))
    await startReread({ ep })
    const body = (await db.notes.get(n.id))!.body
    expect(body).toContain(`À voir avec Camille\n**Lampe lecture pliable** : Une lampe de lecture qui se plie. · 39 € · Boutique Lumen\n${reel('Bare1')}\nEt aussi :\n- ${reel('Bare2')}`)
    expect(body.match(/Lampe lecture/g)).toHaveLength(1)
    expect((await rereadState()).unread.map((u) => u.url)).toContain(reel('Bare2'))
  })
  it('titres de notes : raccourcis en lot, l’ancien reste dans le texte ; une invention est refusée', async () => {
    const a = await A.saveNote({ title: 'Comment réussir enfin son pain au levain à la maison', body: 'Farine et eau.' })
    const b = await A.saveNote({ title: 'Une longue réflexion sur ce que je voudrais changer ici', body: 'Plein de choses.' })
    await startReread({ ep })
    expect((await db.notes.get(a.id))!).toMatchObject({ title: 'Pain levain maison', body: 'Farine et eau.\n\n_Titre d’origine : Comment réussir enfin son pain au levain à la maison_' })
    expect((await db.notes.get(b.id))!.title).toMatch(/^Une longue/)
  })
  it('illisible : rien ne change, deux essais au plus, puis Réessayer', async () => {
    const l = await list()
    const id = await A.addListItem(l, 'Idée', { url: reel('Dead1') })
    dead.add(reel('Dead1'))
    for (let i = 0; i < 4; i++) await startReread({ ep })
    expect(reads).toHaveLength(2)
    expect((await db.listItems.get(id))!.text).toBe('Idée')
    expect(await rereadChanges()).toHaveLength(0)
    dead.clear()
    vi.stubGlobal('navigator', { onLine: true })
    await A.setMeta('syncUrl', ep.url); await A.setMeta('syncToken', ep.token)
    await retryUnread()
    expect((await db.listItems.get(id))!.info?.price).toBe('39 €')
    expect((await rereadState()).unread).toEqual([])
  })
  it('quota atteint : la suite attend, rien n’est perdu ; en pause : ne repart pas seul', async () => {
    const l = await list()
    await A.addListItem(l, 'Idée', { url: reel('Q1') })
    fail = 429
    await startReread({ ep })
    expect(await rereadState()).toMatchObject({ on: true, seen: {} })
    expect((await rereadState()).stopped).toContain('Trop de demandes')
    fail = 0
    await pauseReread()
    await resumeReread()
    expect((await rereadPlan()).items).toBe(1)
  })
  it('notes fermées à l’IA : rien n’en part', async () => {
    await A.saveNote({ title: RAW_TITLE, body: RAW })
    await A.setMeta('aiReadNotes', false)
    expect(await rereadPlan()).toMatchObject({ texts: 0, titles: 0 })
  })
  it('un Reel brut n’entre plus seul dans un carnet', async () => {
    const pid = await A.createProject({ name: 'Dessin' })
    await createNotebook(pid)
    const n = await A.saveNote({ title: RAW_TITLE, body: RAW, projectId: pid })
    expect(await fileIntoNotebook(n.id)).toBeNull()
  })
})
