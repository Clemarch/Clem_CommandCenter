import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { format } from 'date-fns'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from '../domain/actions'
import { runPendingJarvisInbox } from '../domain/jarvis/inbox'
import { flushJarvisQueue } from '../domain/jarvis/run'
import { exportForReminders } from './bridgeService'
import { pullInbox, type MailboxEntry } from './mailbox'

/**
 * V1.04 : l'app relève d'un coup tous les dépôts de Rappels arrivés depuis sa dernière ouverture, et Rappels renvoie une case
 * cochée pendant 7 jours. Une case compte une fois, le jour où elle a été cochée.
 */
const cfg = { url: 'https://box.example', token: 'k' }
const day = (iso?: string) => format(new Date(iso!), 'yyyy-MM-dd HH:mm')
const ago = (days: number, h: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, h, 0) }

let db: CockpitDB
let box: MailboxEntry[] = []
let seq = 0
const drop = (at: Date | undefined, ...lines: string[]) => box.push({ seq: ++seq, ...(at ? { at: at.toISOString() } : {}), text: ['COCKPIT/1 TO_COCKPIT', ...lines].join('\n') })
const say = (at: Date, text: string) => box.push({ seq: ++seq, at: at.toISOString(), text })
const pull = () => pullInbox(cfg)

beforeEach(async () => {
  db = new CockpitDB(`ticks-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  box = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/ack')) { box = []; return new Response('ok') }
    return new Response(JSON.stringify({ cursor: seq, entries: box }))
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('V1.04 : une case cochée dans Rappels', () => {
  it('compte une fois, le soir où elle a été cochée, même si trois dépôts la renvoient', async () => {
    const reading = await A.createResolution({ name: 'Aquarelle' })
    const task = await A.createTask({ title: 'Lire un chapitre', recurrence: { mode: 'fixed', every: 1, unit: 'day' }, dueAt: ago(2, 21).toISOString() })
    const thread = await A.createTask({ title: 'Trier les photos', kind: 'thread' })
    for (const id of [task, thread]) await A.updateTask(id, { resolutionId: reading })
    const list = await A.createList('Valise')
    const socks = await A.addListItem(list, 'Chaussettes')
    const lines = [`Tâches|1|ccid:${task}|Lire un chapitre`, `Tâches|1|ccid:${thread}.s0|Trier les photos`, `Valise|1|ccid:${socks}|Chaussettes`]
    drop(ago(2, 22), `Tâches|0|ccid:${task}|Lire un chapitre`)
    for (const at of [ago(1, 22), ago(1, 23), ago(0, 0)]) drop(at, ...lines)

    expect((await pull()).checked).toBe(3)
    const plus = await db.resolutionEntries.where('resolutionId').equals(reading).toArray()
    expect(plus.map((e) => [e.comment, day(e.at)]).sort()).toEqual([['Lire un chapitre', day(ago(1, 22).toISOString())], ['Trier les photos', day(ago(1, 22).toISOString())]])
    expect(await db.threadSessions.count()).toBe(1)
    expect(day((await db.listItems.get(socks))!.doneAt)).toBe(day(ago(1, 22).toISOString()))
    // Une seule suite, et jamais avant aujourd'hui
    const next = await db.tasks.filter((t) => t.seriesId === task && t.status === 'active').toArray()
    expect(next.map((t) => day(t.dueAt))).toEqual([day(ago(0, 21).toISOString())])
    // Le même dépôt encore le lendemain : plus rien
    drop(ago(0, 0), ...lines)
    expect((await pull()).checked).toBe(0)
  })

  it('une série cochée il y a cinq jours reprend aujourd’hui, sans retard inventé', async () => {
    const task = await A.createTask({ title: 'Arroser le jardin', recurrence: { mode: 'afterCompletion', every: 2, unit: 'day' }, dueAt: ago(6, 9).toISOString() })
    drop(ago(5, 9), `Tâches|1|ccid:${task}|Arroser le jardin`)
    await pull()
    const [next] = await db.tasks.filter((t) => t.seriesId === task && t.status === 'active').toArray()
    expect(day(next.dueAt)).toBe(day(ago(0, 9).toISOString()))
    // Remise à faire : la suite née de cette coche s'efface toujours
    await A.reopenTask(task)
    expect((await db.tasks.get(next.id))!.deletedAt).toBeTruthy()
  })

  it('un élément décoché ne se recoche pas tout seul, un élément supprimé n’est pas « fait »', async () => {
    const list = await A.createList('Valise')
    const [socks, hat] = [await A.addListItem(list, 'Chaussettes'), await A.addListItem(list, 'Bonnet')]
    await exportForReminders()
    drop(ago(0, 0), `Valise|1|ccid:${socks}|Chaussettes`)
    await pull()
    await A.toggleListItem(socks)
    await A.deleteListItem(hat)
    const { text } = await exportForReminders()
    // Un rappel neuf à cocher ; l'ancien reste coché
    expect(text).toMatch(new RegExp(`^ccid:${socks}\\.r1\\|Valise\\|Aucune\\|\\|0\\|Chaussettes$`, 'm'))
    expect(text).toMatch(new RegExp(`^ccid:${socks}\\|Valise\\|Aucune\\|\\|1\\|Chaussettes$`, 'm'))
    drop(ago(0, 0), `Valise|1|ccid:${socks}|Chaussettes`, `Valise|1|ccid:${hat}|Bonnet`)
    expect((await pull()).checked).toBe(0)
    expect((await db.listItems.get(socks))!.done).toBe(false)
    expect((await db.listItems.get(hat))!.done).toBe(false)
    drop(ago(0, 0), `Valise|1|ccid:${socks}.r1|Chaussettes`)
    expect((await pull()).checked).toBe(1)
    expect((await db.listItems.get(socks))!.done).toBe(true)
  })

  it('sans date (boîte aux lettres d’avant), ou datée du futur : maintenant', async () => {
    const [a, b] = [await A.createTask({ title: 'Un' }), await A.createTask({ title: 'Deux' })]
    drop(ago(1, 8), `Tâches|0|ccid:${a}|Un`)
    drop(undefined, `Tâches|1|ccid:${a}|Un`)
    drop(ago(-2, 8), `Tâches|1|ccid:${b}|Deux`)
    await pull()
    for (const id of [a, b]) expect(Math.abs(Date.parse((await db.tasks.get(id))!.completedAt!) - Date.now())).toBeLessThan(5000)
  })
})

describe('V1.04 : une phrase dite hors de l’app, ou hors ligne', () => {
  it('« Jarvis, +1 aquarelle » dit hier soir compte pour hier soir', async () => {
    const reading = await A.createResolution({ name: 'Aquarelle' })
    say(ago(1, 23), 'Jarvis +1 aquarelle')
    await pull()
    expect(day((await db.inbox.toArray())[0].createdAt)).toBe(day(ago(1, 23).toISOString()))
    const [r] = await runPendingJarvisInbox()
    expect(r.message).toContain('Aquarelle +1')
    const [e] = await db.resolutionEntries.where('resolutionId').equals(reading).toArray()
    expect(day(e.at)).toBe(day(ago(1, 23).toISOString()))
    await r.undo?.()
    expect(await db.resolutionEntries.where('resolutionId').equals(reading).count()).toBe(0)
  })

  it('une demande gardée hors ligne garde son heure en se rejouant', async () => {
    const reading = await A.createResolution({ name: 'Aquarelle' })
    await db.meta.put({ key: 'jarvisQueue', value: [{ said: '+1 aquarelle', at: ago(1, 22).toISOString() }] })
    await flushJarvisQueue()
    const [e] = await db.resolutionEntries.where('resolutionId').equals(reading).toArray()
    expect(day(e.at)).toBe(day(ago(1, 22).toISOString()))
  })
})

describe('V1.04 : les rendez-vous passés', () => {
  const cal = (at: Date, ...rows: Array<[string, Date]>) => box.push({ seq: ++seq, at: at.toISOString(), text: `COCKPIT-CAL/1\n${JSON.stringify(rows.map(([t, s]) => ({ id: t, t, s: s.toISOString(), e: new Date(s.getTime() + 3_600_000).toISOString() })))}` })

  it('l’app fermée trois jours : un rendez-vous ajouté entre-temps est gardé, un rendez-vous annulé ne l’est pas', async () => {
    const at = (d: number, h: number) => new Date(2027, 2, d, h)
    vi.useFakeTimers({ toFake: ['Date'], now: at(1, 9) })
    try {
      cal(at(1, 8), ['Yoga', at(1, 10)], ['Dîner', at(2, 19)], ['Cinéma', at(3, 20)])
      await pull()
      // Le lendemain matin, le cinéma n'est plus au calendrier, et un café s'y ajoute ; l'app ne s'ouvre que le 4
      cal(at(2, 9), ['Café', at(2, 15)], ['Dîner', at(2, 19)])
      cal(at(4, 9), ['Piscine', at(4, 18)])
      vi.setSystemTime(at(4, 10))
      await pull()
      expect((await db.past.orderBy('start').toArray()).map((e) => e.title)).toEqual(['Yoga', 'Café', 'Dîner'])
      expect(((await db.meta.get('calendar'))!.value as { events: Array<{ title: string }> }).events.map((e) => e.title)).toEqual(['Piscine'])
    } finally { vi.useRealTimers() }
  })
})
