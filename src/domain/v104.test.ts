/**
 * V1.04 « Ne rien perdre » : chaque fait garde son jour, son nom et sa place, en voyage, au retour et après une restauration.
 * Tout est inventé : une année, avec un voyage en Finlande et au Maroc, et deux îles lointaines pour les cas extrêmes.
 */
import Dexie from 'dexie'
import { format } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import { exportBackup, importBackup, parseBackup, type BackupFile } from '../lib/backup'
import { here, offsetOf, wallClock } from '../lib/localTime'
import * as A from './actions'
import { entriesHere } from './entries'
import { dayLog } from './life/past'
import { loadLife } from './life/lifeData'
import { keepPast, pastEvents } from './life/pastStore'
import type { CalEvent } from './rules/dashboard'
import { goalProgress, heatmap } from './rules/goals'
import { keepTripDays } from './tripDays'

const { env } = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process
const HOME = env.TZ
const go = (zone: string) => { env.TZ = zone }
const day = (d: string | Date) => format(new Date(d), 'yyyy-MM-dd')
const PLACES = ['Europe/Paris', 'Europe/Helsinki', 'Africa/Casablanca', 'Pacific/Auckland', 'Pacific/Honolulu']

let db: CockpitDB
const fresh = async () => { db = new CockpitDB(`v104-${Math.random()}`); A.useDb(db); await seed(db); return db }
beforeEach(async () => { go('Europe/Paris'); await fresh() })
afterEach(() => { if (HOME === undefined) delete env.TZ; else env.TZ = HOME })

describe('l’heure là où tu étais', () => {
  it('se relit partout avec le jour et l’heure de l’endroit', () => {
    go('Europe/Helsinki')
    const at = new Date(2026, 0, 1, 0, 30)
    const off = offsetOf(at)
    expect(off).toBe(120)
    for (const zone of PLACES) { go(zone); expect(format(wallClock(at.toISOString(), off), 'yyyy-MM-dd HH:mm')).toBe('2026-01-01 00:30') }
    go('Europe/Paris')
    // Sans décalage connu (avant la V1.04), l'instant tel quel ; au même endroit, rien ne change, même après l'heure d'été
    expect(day(wallClock(at.toISOString()))).toBe('2025-12-31')
    const summer = new Date(2026, 6, 14, 23, 50)
    expect(wallClock(summer.toISOString(), offsetOf(summer)).getTime()).toBe(summer.getTime())
  })

  it('un fait noté à l’instant plus à l’est compte tout de suite, sans tomber dans le futur', () => {
    go('Europe/Helsinki')
    const at = new Date(2026, 0, 1, 0, 10)
    const row = { at: at.toISOString(), off: offsetOf(at) }
    go('Europe/Paris')
    const now = new Date(at.getTime() + 60_000)
    expect(here([row], now)[0].at).toBe(now.toISOString())
    // Une heure plus tard, il a repris sa place : le 1er janvier à 0 h 10
    expect(format(new Date(here([row], new Date(now.getTime() + 3_600_000))[0].at), 'yyyy-MM-dd HH:mm')).toBe('2026-01-01 00:10')
  })
})

describe('une année inventée', () => {
  /** Où était l'iPhone, à partir de quel jour. */
  const STAYS: Array<[string, string]> = [['2025-01-01', 'Europe/Paris'], ['2025-02-10', 'Europe/Helsinki'], ['2025-03-03', 'Africa/Casablanca'], ['2025-03-31', 'Europe/Paris'], ['2025-08-01', 'Pacific/Auckland'], ['2025-08-20', 'Pacific/Honolulu'], ['2025-09-01', 'Europe/Paris']]
  const zoneOn = (d: string) => STAYS.filter(([from]) => from <= d).at(-1)![1]
  const random = (seedling: number) => () => { seedling = (seedling * 1103515245 + 12345) % 2147483648; return seedling / 2147483648 }

  it('donne les mêmes comptes en voyage, au retour, et après une restauration sur un téléphone vide', async () => {
    const rnd = random(2025)
    const id = await A.createResolution({ name: 'Lecture' })
    const lived = new Map<string, number>()
    for (let i = 0; i < 365; i++) {
      go('Europe/Paris')
      const date = new Date(2025, 0, 1 + i)
      go(zoneOn(day(date)))
      for (let n = Math.floor(rnd() * 2.2); n > 0; n--) {
        // Surtout autour de minuit : c'est là qu'un fuseau change le jour
        const hour = rnd() < 0.7 ? [22, 23, 0, 1, 2][Math.floor(rnd() * 5)] : Math.floor(rnd() * 24)
        const at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, Math.floor(rnd() * 60))
        await A.incrementResolution(id, 1, undefined, undefined, at)
        lived.set(day(at), (lived.get(day(at)) ?? 0) + 1)
      }
    }
    const total = [...lived.values()].reduce((a, b) => a + b, 0)
    expect(total).toBeGreaterThan(200)
    const counted = async (rows = entriesHere(id)) => { const m = new Map<string, number>(); for (const e of await rows) m.set(day(e.at), (m.get(day(e.at)) ?? 0) + 1); return m }
    const sorted = (m: Map<string, number>) => [...m].sort(([a], [b]) => a.localeCompare(b))

    // Lue comme avant, l'année se trompe : c'est ce que cette version corrige
    go('Europe/Paris')
    expect(sorted(await counted(db.resolutionEntries.where('resolutionId').equals(id).toArray()))).not.toEqual(sorted(lived))
    for (const zone of PLACES) { go(zone); expect(sorted(await counted())).toEqual(sorted(lived)) }

    go('Europe/Paris')
    const end = new Date(2025, 11, 31, 23, 59)
    expect(goalProgress(await entriesHere(id), { n: 300, per: 'year' }, end).done).toBe(total)
    const file = parseBackup(await (await exportBackup(false)).text())
    await fresh()
    await importBackup(file)
    for (const zone of ['Europe/Paris', 'Pacific/Auckland']) { go(zone); expect(sorted(await counted())).toEqual(sorted(lived)) }
    go('Europe/Paris')
    const cells = heatmap(await entriesHere(id), end, 53).flat()
    expect(cells.reduce((n, c) => n + c.n, 0)).toBe(total)
  })

  it('le « Fil du Cockpit » ne compte pas deux fois le jour retrouvé en volant vers l’ouest', async () => {
    go('Pacific/Auckland')
    const landing = new Date(2026, 1, 2, 6)
    expect(await A.trackAppUsage(landing)).toBe(true)
    go('Pacific/Honolulu')
    expect(day(landing)).toBe('2026-02-01')
    expect(await A.trackAppUsage(landing)).toBe(false)
    expect(await A.trackAppUsage(new Date(2026, 1, 2, 9))).toBe(false)
    expect(await A.trackAppUsage(new Date(2026, 1, 3, 9))).toBe(true)
  })

  it('le journal de vie range une tâche faite, une séance et un rendez-vous au jour vécu', async () => {
    go('Europe/Helsinki')
    const at = new Date(2025, 5, 14, 0, 20)
    const task = await A.createTask({ title: 'Réserver le sauna' })
    const thread = await A.createTask({ title: 'Trier les photos', kind: 'thread' })
    await A.completeTask(task, at)
    await A.logThreadSession(thread, undefined, at)
    await keepPast([{ id: 'e1', title: 'Fête du solstice', start: at.toISOString(), end: new Date(at.getTime() + 3_600_000).toISOString() }], new Date(2025, 5, 14, 9))
    go('Europe/Paris')
    const life = await loadLife(new Date(2025, 5, 20))
    const log = dayLog(life, new Date(2025, 5, 14))
    expect(log.done).toEqual(['Réserver le sauna'])
    expect(log.events).toEqual(['Fête du solstice'])
    expect(day(life.sessions[0].at)).toBe('2025-06-14')
    expect(dayLog(life, new Date(2025, 5, 13)).empty).toBe(true)
  })
})

describe('le voyage en cours, une fois', () => {
  const trip = (start: string, end: string) => A.setMeta('trips', { t: { key: 't', title: 'Finlande et Maroc', start, end } })

  it('ce qui a été noté depuis le lendemain du départ garde son jour ; avant, et sans voyage, rien ne bouge', async () => {
    const id = await A.createResolution({ name: 'Lecture' })
    const note = (at: Date) => db.resolutionEntries.add({ id: `e${at.getTime()}`, resolutionId: id, at: at.toISOString(), delta: 1 })
    await note(new Date(2026, 0, 3, 22))
    go('Europe/Helsinki')
    await note(new Date(2026, 0, 12, 0, 30))
    await db.past.add({ key: 'e@x', id: 'e', title: 'Patinoire', start: new Date(2026, 0, 13, 0, 15).toISOString(), end: new Date(2026, 0, 13, 1).toISOString() })
    const now = new Date(2026, 0, 15, 9)
    expect(await keepTripDays(now)).toBe(0)
    await trip('2026-01-05', '2026-01-25')
    expect(await keepTripDays(now)).toBe(2)
    expect(await keepTripDays(now)).toBe(0)
    go('Europe/Paris')
    expect((await entriesHere(id)).map((e) => day(e.at))).toEqual(['2026-01-03', '2026-01-12'])
    expect(day((await pastEvents())[0].start)).toBe('2026-01-13')
  })
})

describe('le journal des choses faites', () => {
  const done = async (id: string) => (await db.events.where('entityId').equals(id).sortBy('at')).filter((e) => /completed|done|checked|reopened|unchecked|session|status/.test(e.type))
    .map((e) => [e.type, (e.payload as { title?: string } | undefined)?.title])

  it('garde le nom de ce qui est fait : tâche, élément de liste, séance, projet', async () => {
    const list = await A.createList('Livres')
    const book = await A.addListItem(list, 'Le vent dans les voiles')
    const task = await A.createTask({ title: 'Payer le camping', projectId: undefined })
    const thread = await A.createTask({ title: 'Trier les photos', kind: 'thread' })
    const project = await A.createProject({ name: 'Refaire la cuisine' })
    await A.toggleListItem(book)
    await A.completeTask(task)
    await A.logThreadSession(thread)
    await A.updateProject(project, { status: 'done' })
    expect(await done(book)).toEqual([['listItem.checked', 'Le vent dans les voiles']])
    expect(await done(task)).toEqual([['task.completed', 'Payer le camping']])
    expect(await done(thread)).toEqual([['thread.session', 'Trier les photos']])
    expect(await done(project)).toEqual([['project.status', 'Refaire la cuisine']])
  })

  it('avant un effacement définitif : le titre qui manquait, la coche oubliée et celle annulée', async () => {
    const list = await A.createList('Livres')
    const [old, missing, undone] = [await A.addListItem(list, 'Ancien livre'), await A.addListItem(list, 'Livre jamais noté'), await A.addListItem(list, 'Coché par erreur')]
    // Une coche d'avant la V1.04, sans titre ; une autre faite hors du journal ; une troisième, annulée sans trace
    await db.listItems.update(old, { done: true, doneAt: '2025-01-01T20:00:00.000Z' })
    await db.events.add({ id: 'ev-old', at: '2025-01-01T20:00:00.000Z', type: 'listItem.checked', entityType: 'listItem', entityId: old })
    await db.listItems.update(missing, { done: true, doneAt: '2025-01-02T20:00:00.000Z' })
    await db.events.add({ id: 'ev-undone', at: '2025-01-03T20:00:00.000Z', type: 'listItem.checked', entityType: 'listItem', entityId: undone })
    for (const id of [old, missing, undone]) await db.listItems.update(id, { deletedAt: '2025-01-05T08:00:00.000Z' })
    await A.purgeTrash(new Date('2025-02-10T08:00:00Z'))
    expect(await db.listItems.bulkGet([old, missing, undone])).toEqual([undefined, undefined, undefined])
    expect(await done(old)).toEqual([['listItem.checked', 'Ancien livre']])
    expect(await done(missing)).toEqual([['listItem.checked', 'Livre jamais noté']])
    expect((await db.events.where('entityId').equals(missing).filter((e) => e.type === 'listItem.checked').first())!.at).toBe('2025-01-02T20:00:00.000Z')
    expect((await done(undone)).map(([type]) => type)).toEqual(['listItem.checked', 'listItem.unchecked'])
  })
})

describe('les rendez-vous passés', () => {
  const ev = (id: string, start: Date, extra: Partial<CalEvent> = {}): CalEvent => ({ id, title: id, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), ...extra })

  it('n’ont plus de limite, ne se réécrivent pas pour rien, et gardent l’heure de l’endroit', async () => {
    const now = new Date(2026, 5, 1, 12)
    const many = Array.from({ length: 4500 }, (_, i) => ev(`r${i}`, new Date(2024, 0, 1, 9 + i * 4)))
    expect(await keepPast(many, now)).toBe(4500)
    expect((await pastEvents())[0].id).toBe('r0')
    go('Europe/Helsinki')
    const swim = ev('piscine', new Date(2026, 4, 20, 0, 10))
    expect(await keepPast([swim], now)).toBe(1)
    go('Europe/Paris')
    expect(await keepPast([swim], now)).toBe(0)
    // Corrigé après coup dans le Calendrier : le titre suit, le décalage de l'endroit reste
    expect(await keepPast([{ ...swim, title: 'Piscine en mer' }], now)).toBe(1)
    const last = (await pastEvents()).at(-1)!
    expect([last.title, day(last.start)]).toEqual(['Piscine en mer', '2026-05-20'])
    expect(await keepPast([ev('demain', new Date(2026, 5, 2)), ev('deep:1', new Date(2026, 4, 1))], now)).toBe(0)
  })

  it('une base et une copie d’avant : l’ancien réglage rejoint la table, sans doublon', async () => {
    const old = [{ id: 'd1', title: 'Dentiste', start: '2025-11-20T10:00:00.000Z', end: '2025-11-20T10:30:00.000Z' }]
    const name = `v4-${Math.random()}`
    const v4 = new Dexie(name)
    v4.version(4).stores({ meta: 'key', kept: 'id' })
    await v4.table('meta').put({ key: 'calPast', value: old })
    v4.close()
    const up = new CockpitDB(name)
    A.useDb(up)
    expect((await pastEvents()).map((e) => e.title)).toEqual(['Dentiste'])
    expect(await A.getMeta('calPast')).toEqual(old)

    await fresh()
    const file: BackupFile = { format: 'cockpit-backup', schema: 2, exportedAt: '2026-01-01T00:00:00.000Z', withAttachments: false, tables: { meta: [{ key: 'calPast', value: old }] } }
    await importBackup(file)
    await importBackup(file)
    expect((await pastEvents()).map((e) => e.title)).toEqual(['Dentiste'])
    expect(await A.getMeta('calPast')).toBeUndefined()
  })
})
