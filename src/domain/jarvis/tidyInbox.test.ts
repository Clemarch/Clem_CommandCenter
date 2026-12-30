import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import type { InboxItem, ListItem } from '../../db/types'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { addressesAhead, addressLine, arrivalAddresses, nearHotel } from './addresses'
import { MAIL_CONSIGNE } from './capture'
import { applyGroup, prepareTidy, tidyInbox, untouched, weeklyTidy } from './tidyInbox'

const NOW = new Date(2027, 0, 8, 10, 0)
let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`tidy-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const wait = async (text: string, commands: unknown[], more: Partial<NonNullable<InboxItem['aiPlan']>> = {}) => {
  const id = await A.captureInbox({ kind: 'text', text })
  await db.inbox.update(id, { autoTried: true, aiPlan: { commands, summary: text, confidence: 0.7, ...more } })
  return id
}
const listOf = async (name: string) => { await A.createList(name); return (await db.lists.filter((l) => l.name === name).first())!.id }
const add = (listId: string, item: string) => ({ kind: 'listAdd', listId, items: [item] })

describe('V0.78 : vider l’Inbox en quelques décisions', () => {
  it('regroupe ce qui est compris, laisse à part ce qui a un doute ou un choix', async () => {
    const envies = await listOf('Envies')
    await A.addListItem(envies, 'Lampe de bureau')
    await wait('Vélo', [add(envies, 'Vélo')])
    await wait('Lampe', [add(envies, 'Lampe de bureau')], { doubts: ['« Lampe de bureau » est déjà dans ta liste « Envies ».'] })
    await wait('Vieux concert', [{ kind: 'event', title: 'Concert', start: new Date(2027, 0, 5, 20).toISOString() }])
    await wait('Concert à venir', [{ kind: 'event', title: 'Concert', start: new Date(2027, 0, 25, 20).toISOString() }])
    await wait('Garage', [{ kind: 'task', title: 'Appeler le garage', tags: [] }])
    await wait('Idée', [{ kind: 'note', title: 'Idée', body: 'x', tags: [] }])
    await wait('Doute', [{ kind: 'task', title: 'Payer', tags: [] }], { doubts: ['Quel jour ?'] })
    await wait('Choix', [{ kind: 'task', title: 'Acheter', tags: [] }], { choices: [] })
    await wait('Rien', [])
    const t = await tidyInbox(NOW)
    expect(t.groups.map((g) => [g.key, g.rows.map((r) => r.label)])).toEqual([
      ['drop', expect.arrayContaining(['Lampe', 'Vieux concert'])], ['lists', ['Vélo']], ['todo', expect.arrayContaining(['Concert à venir', 'Garage'])], ['notes', ['Idée']],
    ])
    expect(t.rest).toBe(3)
    expect(t.groups[1].rows[0].detail).toBe('« Envies »')
  })
  it('un groupe se range d’un coup, sauf ce que tu décoches, avec un seul Annuler', async () => {
    const a = await wait('A', [{ kind: 'task', title: 'Appeler le garage', tags: [] }])
    const b = await wait('B', [{ kind: 'task', title: 'Acheter un câble', tags: [] }])
    const c = await wait('C', [{ kind: 'task', title: 'Laissée', tags: [] }])
    const r = await applyGroup('todo', [a, b])
    expect(r.message).toBe('2 éléments rangés')
    const open = () => db.tasks.filter((t) => !t.deletedAt && ['Appeler le garage', 'Acheter un câble', 'Laissée'].includes(t.title)).count()
    expect(await open()).toBe(2)
    expect((await db.inbox.get(c))!.status).toBe('new')
    await r.undo!()
    expect(await open()).toBe(0)
    expect((await db.inbox.get(a))!.status).toBe('new')
    const d = await applyGroup('drop', [c])
    expect((await db.inbox.get(c))!.status).toBe('dismissed')
    await d.undo!()
    expect((await db.inbox.get(c))!.status).toBe('new')
  })
  it('l’IA ne regarde que ce qu’elle n’a pas compris, jamais un e-mail, et ne range rien d’elle-même', async () => {
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname !== '/ai/chat') return new Response('', { status: 404 })
      sent.push(String(init?.body))
      return new Response(JSON.stringify({ content: JSON.stringify({ confidence: 0.99, actions: [{ type: 'task', title: 'Appeler le garage' }] }) }))
    }))
    const id = await A.captureInbox({ kind: 'text', text: 'garage pneus' })
    const mail = await A.captureInbox({ kind: 'text', text: `Jarvis ${MAIL_CONSIGNE}\n---\nBonjour, c’est Paul` })
    for (const x of [id, mail]) await db.inbox.update(x, { autoTried: true })
    expect((await untouched()).map((i) => i.id)).toEqual([id])
    expect(await prepareTidy()).toBe(1)
    expect(sent).toHaveLength(1)
    expect(await db.inbox.get(id)).toMatchObject({ status: 'new', aiPlan: { commands: [{ kind: 'task', title: 'Appeler le garage' }] } })
    expect(await db.tasks.filter((t) => t.title === 'Appeler le garage').count()).toBe(0)
  })
  it('une fois par semaine, et seulement si ça en vaut la peine', async () => {
    await wait('1', [{ kind: 'task', title: 'Un', tags: [] }])
    expect(await weeklyTidy(NOW)).toBeNull()
    for (const n of ['Deux', 'Trois', 'Quatre']) await wait(n, [{ kind: 'task', title: n, tags: [] }])
    expect((await weeklyTidy(NOW))!.message).toBe('Ton Inbox peut se vider en 1 décision : 4 éléments sont prêts')
    expect(await weeklyTidy(new Date(NOW.getTime() + 6 * 864e5))).toBeNull()
    expect(await weeklyTidy(new Date(NOW.getTime() + 7 * 864e5))).not.toBeNull()
  })
})

describe('V0.78 : tes adresses là où tu arrives', () => {
  const trip = { t: { key: 't', title: 'Alpes', projectId: 'p', start: '2027-01-07', end: '2027-01-12', notes: {}, tasks: {}, importedAt: NOW.toISOString(), days: [
    { date: '2027-01-08', label: 'VEN', title: 'Lyon', place: 'Lyon' }, { date: '2027-01-09', label: 'SAM', title: 'Route', place: 'Annecy', sleep: 'Hôtel des Marmottes, rue Sommeiller' },
  ] } }
  const put = async (listId: string, text: string, more: Partial<ListItem> = {}) => { const id = await A.addListItem(listId, text); await db.listItems.update(id, more); return id }
  it('celles de la ville, non cochées, les plus proches de l’hôtel d’abord ; dites une seule fois', async () => {
    await A.setMeta('trips', trip)
    const lieux = await listOf('Lieux Annecy')
    const films = await listOf('Films')
    await put(lieux, 'Café Nong', { kind: 'place', info: { address: '12 rue du Lac, Annecy' } })
    await put(lieux, 'Boulangerie du Pont', { kind: 'place', info: { address: '4 rue Sommeiller, Annecy' } })
    await put(lieux, 'Musée', { kind: 'place', done: true })
    await put(films, 'Un été à Annecy')
    const [s, ...others] = await addressesAhead(NOW)
    expect(others).toEqual([])
    expect(s).toMatchObject({ place: 'Annecy', here: false, day: '2027-01-09' })
    expect(s.items.map((i) => [i.text, i.near])).toEqual([['Boulangerie du Pont', true], ['Café Nong', false]])
    expect(addressLine(s)).toBe('2 adresses gardées, dont 1 près de ton hôtel')
    expect((await arrivalAddresses(NOW))!.message).toBe('Tu arrives à Annecy : 2 adresses gardées, dont 1 près de ton hôtel. Elles sont sur l’accueil.')
    expect(await arrivalAddresses(NOW)).toBeNull()
    expect((await addressesAhead(new Date(2027, 0, 9, 18)))[0].here).toBe(true)
  })
  it('« près » ne vient jamais du nom de la ville ou du pays', () => {
    expect(nearHotel('12 rue du Lac, Annecy, France', 'Hôtel Annecy France', 'Annecy')).toBe(false)
    expect(nearHotel('12 rue du Lac', undefined, 'Annecy')).toBe(false)
    expect(nearHotel('Iso Puu Piha, Kallio, Vanha Rauma', 'Guesthouse Kallio Vanha Rauma', 'Vanha Rauma')).toBe(true)
  })
})
