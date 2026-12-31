import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { getRules, runJarvis, runPendingJarvisInbox } from './run'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`jarvis-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  // Heure fixe en journée : avant 4 h, « demain » veut dire le jour qui commence (et le test dépendrait de l'heure)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
})
afterEach(() => vi.useRealTimers())

describe('Jarvis : exécution', () => {
  it('ajoute aux courses, puis Annuler retire', async () => {
    const r = await runJarvis('Jarvis, ajoute du lait et des œufs aux courses')
    expect(r.ok).toBe(true)
    const courses = (await db.lists.where('slug').equals('courses').first())!
    expect((await db.listItems.where('listId').equals(courses.id).toArray()).map((i) => i.text).sort()).toEqual(['Lait', 'Œufs'])
    await r.undo!()
    expect(await db.listItems.count()).toBe(0)
  })
  it('crée puis coche une tâche, +1 sport, note', async () => {
    const r1 = await runJarvis('rappelle-moi d’appeler le plombier demain à 18h')
    expect(r1.message).toMatch(/^Tâche créée : Appeler le plombier · demain 18:00/)
    const r2 = await runJarvis("c'est fait : appeler le plombier")
    expect(r2.command?.kind).toBe('complete')
    expect((await db.tasks.toArray())[0].status).toBe('done')
    const r3 = await runJarvis('+1 natation')
    expect(r3.message).toBe('Sport +1 · Natation')
    const r4 = await runJarvis('note : le code du portail est 1234')
    expect(r4.command?.kind).toBe('note')
    expect(await db.notes.count()).toBe(1)
  })
  it('incompris → Inbox', async () => {
    const r = await runJarvis('blablabla')
    expect(r.ok).toBe(false)
    expect((await db.inbox.toArray())[0].text).toBe('blablabla')
  })
  it('commandes Siri arrivées par Rappels : exécutées à l’ouverture', async () => {
    await A.captureInbox({ kind: 'text', text: 'Jarvis ajoute du pain aux courses', source: 'reminders' })
    await A.captureInbox({ kind: 'text', text: 'Jarvis truc incompréhensible', source: 'reminders' })
    await A.captureInbox({ kind: 'text', text: 'Idée normale', source: 'reminders' })
    const out = await runPendingJarvisInbox()
    expect(out.map((o) => o.ok).sort()).toEqual([false, true])
    expect(await db.listItems.count()).toBe(1)
    const inbox = await db.inbox.where('status').equals('new').toArray()
    expect(inbox.map((i) => i.text).sort()).toEqual(['Idée normale', 'truc incompréhensible'])
    expect(await runPendingJarvisInbox()).toEqual([])
  })
})

describe('rangement automatique des captures', () => {
  it('capture Rappels avec échéance → tâche datée ; Annuler la remet dans l’Inbox sans la refaire', async () => {
    await A.captureInbox({ kind: 'text', text: 'rappelle moi de mettre mes gants de cuisine demain matin 8h30 (le 07/12 à 08:30)', source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toMatch(/^Rangé · Tâche créée : Mettre mes gants de cuisine/)
    const t = (await db.tasks.toArray())[0]
    expect(new Date(t.dueAt!).getHours()).toBe(8)
    expect(new Date(t.dueAt!).getMinutes()).toBe(30)
    await r.undo!()
    expect(await db.tasks.count()).toBe(0)
    expect(await db.inbox.where('status').equals('new').count()).toBe(1)
    expect(await runPendingJarvisInbox()).toEqual([])
  })
  it('réglage désactivé : la capture attend dans l’Inbox, et « Tâche » lit quand même la date', async () => {
    await A.setMeta('autoFile', false)
    const id = await A.captureInbox({ kind: 'text', text: 'dentiste jeudi 14h' })
    expect(await runPendingJarvisInbox()).toEqual([])
    const r = await A.triageInbox(id, 'task')
    const t = (await db.tasks.get(r.id))!
    expect(t.title).toBe('Dentiste')
    expect(new Date(t.dueAt!).getDay()).toBe(4)
  })
})

describe('Jarvis V0.8 : se corrige et apprend', () => {
  it('« non, je voulais un fil tous les 2 jours » transforme la tâche et retient la règle', async () => {
    const r1 = await runJarvis('il faut apprendre le finnois')
    expect(r1.message).toMatch(/^Projet créé : Apprendre le finnois/)
    const r2 = await runJarvis('non tu t’es trompé, corrige, je voulais en fil continu avec rappel tous les 2 jours')
    expect(r2.ok).toBe(true)
    expect(r2.message).toMatch(/Fil continu créé.*relance tous les 2 jours.*Retenu/)
    expect(await db.projects.filter((p) => !p.deletedAt).count()).toBe(0)
    const t = (await db.tasks.toArray())[0]
    expect(t).toMatchObject({ kind: 'thread', nudgeEveryDays: 2, title: 'Apprendre le finnois' })
    expect(t.dueAt).toBeUndefined()
    expect((await getRules())[0]).toMatchObject({ word: 'apprendre', thread: true, nudgeEveryDays: 2 })
    // La règle sert ensuite
    const r3 = await runJarvis('il faut apprendre la guitare')
    expect(r3.message).toMatch(/^Fil continu créé : Apprendre la guitare · relance tous les 2 jours/)
    // « annule » défait la dernière action
    const r4 = await runJarvis('annule')
    expect(r4.ok).toBe(true)
    expect((await db.tasks.filter((x) => !x.deletedAt).toArray()).map((x) => x.title)).toEqual(['Apprendre le finnois'])
  })
  it('la correction suit la liste, la note, la date', async () => {
    await runJarvis('rappelle-moi d’acheter des piles')
    const r = await runJarvis('non, mets-le dans les courses')
    expect(r.message).toMatch(/^Rangé dans Courses : Acheter des piles/)
    expect(await db.tasks.filter((x) => !x.deletedAt).count()).toBe(0)
    const items = await db.listItems.toArray()
    expect(items.map((i) => i.text)).toEqual(['Acheter des piles'])
    // La correction suivante vise l'élément de liste
    const r2 = await runJarvis('non, dans idées cadeaux')
    expect(r2.message).toMatch(/^Déplacé dans Idées cadeaux/)
    await r2.undo!()
    const courses = (await db.lists.where('slug').equals('courses').first())!
    expect((await db.listItems.get(items[0].id))!.listId).toBe(courses.id)
  })
  it('supprime et réorganise plusieurs éléments en une phrase', async () => {
    await runJarvis('ajoute du lait, du pain et du beurre aux courses')
    const r = await runJarvis('efface le lait et le beurre des courses')
    expect(r.message).toMatch(/Retiré de la liste : Lait · Retiré de la liste : Beurre/)
    expect((await db.listItems.filter((i) => !i.deletedAt).toArray()).map((i) => i.text)).toEqual(['Pain'])
    await r.undo!()
    expect(await db.listItems.filter((i) => !i.deletedAt).count()).toBe(3)
  })
  it('feuille de partage : « note ça pour X » range la grille dans le projet ; « crée les tâches » passe par l’IA', async () => {
    const pid = await A.createProject({ name: 'Finlande' })
    const grille = '# Tarifs ferry Cap Uto\n| Trajet | Prix |\n| --- | --- |\n| Kotka → Cap Uto | 600 THB |'
    await A.captureInbox({ kind: 'text', text: `Jarvis note ça pour la Finlande\n---\n${grille}`, source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toBe('Partage « note ça pour la Finlande » · Note créée : Tarifs ferry Cap Uto')
    const n = (await db.notes.toArray())[0]
    expect(n).toMatchObject({ title: 'Tarifs ferry Cap Uto', body: grille, projectId: pid })
    expect((await db.inbox.toArray())[0].status).toBe('triaged')

    await A.setMeta('syncUrl', 'https://w.dev')
    await A.setMeta('syncToken', 'k')
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String(init.body))
      return new Response(JSON.stringify({ content: JSON.stringify({ confidence: 0.9, actions: [
        { type: 'task', title: 'Renvoyer le contrat signé', deadline: '2026-12-11T18:00', details: 'Merci de renvoyer le contrat' },
        { type: 'note', title: 'Mail agence', body: '@contenu' },
      ] }) }))
    }))
    const mail = 'Bonjour, merci de renvoyer le contrat signé avant vendredi. Cordialement'
    await A.captureInbox({ kind: 'text', text: `Jarvis crée les tâches\n---\n${mail}`, source: 'reminders' })
    const [r2] = await runPendingJarvisInbox()
    vi.unstubAllGlobals()
    expect(sent[0]).toContain('Contenu partagé')
    expect(sent[0]).toContain('renvoyer le contrat')
    expect(r2.ok).toBe(true)
    expect(r2.message).toMatch(/^Partage « crée les tâches » · 2 actions/)
    expect((await db.tasks.toArray()).find((t) => t.title === 'Renvoyer le contrat signé')?.details).toBe('Merci de renvoyer le contrat')
    expect((await db.notes.toArray()).find((x) => x.title === 'Mail agence')?.body).toBe(mail)
    await r2.undo!()
    expect(await db.tasks.count()).toBe(0)
  })
})

describe('V0.35 : plusieurs tâches en une capture, rangées dans leur projet', () => {
  it('« Avant jeudi 18h • A • B » : deux tâches, même échéance, projet Finlande trouvé tout seul ; Annuler retire les deux', async () => {
    const pid = await A.createProject({ name: 'Finlande' })
    await A.saveNote({ title: 'danse', body: 'Combat au stade Olympiastadion, cours chez Korhonen ou Coach Ville.', projectId: pid })
    const r = await runJarvis('Avant jeudi 18h • Les billets à Olympiastadion : prenez la place Club, environ 1 725 markkas sur Klook. • Le cours de danse de vendredi 10h : passez ou écrivez à Korhonen ou à Coach Ville pour l’horaire')
    expect(r.message).toMatch(/^2 tâches créées/)
    const tasks = await db.tasks.toArray()
    expect(tasks.map((t) => t.title).sort()).toEqual(['Le cours de danse de vendredi 10h', 'Les billets à Olympiastadion'])
    expect(tasks.every((t) => t.projectId === pid)).toBe(true)
    expect(tasks.every((t) => t.hardDeadline === tasks[0].hardDeadline && !!t.hardDeadline)).toBe(true)
    expect(tasks.find((t) => t.title === 'Les billets à Olympiastadion')!.details).toContain('place Club')
    await r.undo!()
    expect(await db.tasks.filter((t) => !t.deletedAt).count()).toBe(0)
  })
})
