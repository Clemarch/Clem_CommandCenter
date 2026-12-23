import { describe, expect, it } from 'vitest'
import { buildExportPacket, parseImportPacket, planImport, selectForExport, INBOX_LIST } from './remindersBridge'
import type { List, ListItem, Task } from '../db/types'

const NOW = new Date(2026, 11, 6, 10)
const iso = NOW.toISOString()
const task = (p: Partial<Task>): Task => ({ id: 'x', kind: 'task', title: 'T', status: 'active', importance: 0, importanceSource: 'rule', urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: iso, updatedAt: iso, ...p })
const courses: List = { id: 'L1', name: 'Courses', slug: 'courses', order: 0, builtIn: true, mirrorToReminders: true, createdAt: iso, updatedAt: iso }
const item = (p: Partial<ListItem>): ListItem => ({ id: 'i', listId: 'L1', text: 'Lait', done: false, order: 0, createdAt: iso, updatedAt: iso, ...p })

describe('export vers Rappels', () => {
  it('exporte les tâches importantes/urgentes et les items de listes miroirs', () => {
    const out = selectForExport({
      tasks: [task({ id: 'a', title: 'Impôts | urgent', importance: 2, urgency: 3 }), task({ id: 'b', title: 'Rien' })],
      lists: [courses],
      listItems: [item({ id: 'i1' }), item({ id: 'i2', done: true })],
    }, NOW)
    expect(out.map((o) => o.ccid)).toEqual(['a', 'i1'])
    expect(out[0].priority).toBe('Haute')
    const packet = buildExportPacket(out, NOW, ['Courses'])
    expect(packet.split('\n')[1]).toBe('#lists:Inbox|Tâches|Courses')
    expect(packet.split('\n')[2]).toMatch(/^ccid:a\|Tâches\|Haute\|.+\|0\|Impôts ¦ urgent$/)
    expect(packet.split('\n')[3]).toBe('ccid:i1|Courses|Aucune||0|Lait')
  })
  it('une tâche importante à échéance lointaine sonne quand elle remonte, pas chaque matin', () => {
    const due = (p: Partial<Task>) => selectForExport({ tasks: [task({ importance: 2, urgency: 1, ...p })], lists: [], listItems: [] }, NOW)[0].dueAt
    expect(due({ hardDeadline: new Date(2027, 0, 31, 12).toISOString() })).toBe(new Date(2027, 0, 24, 9).toISOString())
    expect(due({ hardDeadline: new Date(2026, 11, 11, 12).toISOString() })).toBe(new Date(2026, 11, 7, 9).toISOString())
    expect(due({})).toBe(new Date(2026, 11, 7, 9).toISOString())
  })
  it('exporte la relance et la sonnerie après la priorité', () => {
    const t = { ...task({ id: 'l', title: 'Lentilles', dueAt: new Date(2026, 11, 7, 8, 30).toISOString() }), followUpMin: 5, alarm: true } as Task
    const out = selectForExport({ tasks: [t], lists: [], listItems: [] }, NOW)
    expect(buildExportPacket(out, NOW).split('\n')[1]).toBe('ccid:l|Tâches|Aucune;r5;alarme|2026-12-07 08:30|0|Lentilles')
  })
  it('renvoie une tâche faite déjà exportée pour la cocher dans Rappels', () => {
    const out = selectForExport({ tasks: [task({ id: 'a', status: 'done', remindersHash: 'h' })], lists: [], listItems: [] }, NOW)
    expect(out[0].done).toBe(true)
  })
})

describe('fils continus dans Rappels', () => {
  const th = (p: Partial<Task>) => task({ id: 'f1', kind: 'thread', title: 'Trier les photos', nudgeEveryDays: 3, lastSessionAt: new Date(2026, 11, 1, 18).toISOString(), ...p })
  const out = (tasks: Task[], now = NOW) => selectForExport({ tasks, lists: [], listItems: [] }, now).map((r) => [r.ccid, r.done, r.dueAt && new Date(r.dueAt).toString().slice(4, 21)])
  it('en attente : daté d’aujourd’hui, puis du lendemain le soir ; pas encore : le jour prévu ; reporté : à l’heure choisie', () => {
    expect(out([th({})])).toEqual([['f1.s0', false, 'Dec 06 2026 10:00']])
    expect(out([th({})], new Date(2026, 11, 6, 21, 30))).toEqual([['f1.s0', false, 'Dec 07 2026 10:00']])
    expect(out([th({ nudgeEveryDays: 14 })])).toEqual([['f1.s0', false, 'Dec 15 2026 10:00']])
    expect(out([th({ dueAt: new Date(2026, 11, 6, 11, 20).toISOString() })])).toEqual([['f1.s0', false, 'Dec 06 2026 11:20']])
  })
  it('chaque fil a son heure', () => {
    expect(out(['f1', 'f2', 'f3'].map((id) => th({ id }))).map((x) => String(x[2]).slice(-5))).toEqual(['10:00', '13:00', '16:00'])
  })
  it('après une séance : l’ancien rappel se coche, le tour suivant est daté ; fil supprimé : tout se coche', () => {
    expect(out([th({ threadRun: 1, lastSessionAt: iso })])).toEqual([['f1.s1', false, 'Dec 09 2026 10:00'], ['f1.s0', true, undefined]])
    expect(out([th({ threadRun: 1, deletedAt: iso })])).toEqual([['f1.s1', true, undefined], ['f1.s0', true, undefined]])
  })
  it('un rappel coché note une séance, une seule fois, et ne termine jamais le fil', () => {
    const c = (threadRun: number) => ({ knownExternalIds: new Set<string>(), tasks: new Map([['f1', th({ threadRun })]]), listItems: new Map(), listsByReminderName: new Map() })
    const { items } = parseImportPacket('COCKPIT/1 TO_COCKPIT\nTâches|1|ccid:f1.s0|Trier les photos')
    expect(planImport([...items, ...items], c(0))).toMatchObject({ sessions: ['f1'], completeTasks: [] })
    expect(planImport(items, c(1))).toMatchObject({ sessions: [], completeTasks: [], skipped: 1 })
  })
})

describe('import depuis Rappels', () => {
  const ctx = () => ({
    knownExternalIds: new Set(['ccin:old']),
    tasks: new Map([['t1', { id: 't1', status: 'active' as const }]]),
    listItems: new Map([['i1', { id: 'i1', done: false }]]),
    listsByReminderName: new Map([['Courses', 'L1']]),
  })
  it('lit le format ligne à ligne et évite les doublons', () => {
    const packet = [
      'COCKPIT/1 TO_COCKPIT',
      `${INBOX_LIST}|Non|ccin:new1|Rappeler le plombier`,
      `${INBOX_LIST}|Non|ccin:new1|Rappeler le plombier`,
      `${INBOX_LIST}|Oui|ccin:old|Déjà importé`,
      'Tâches|Oui|ccid:t1|Impôts',
      'Courses|1|ccid:i1|Lait',
      'Cockpit · Courses|0||Beurre | doux', // ancien nom : le préfixe est retiré
    ].join('\n')
    const parsed = parseImportPacket(packet)
    expect(parsed.kind).toBe('packet')
    const plan = planImport(parsed.items, ctx())
    expect(plan.captures).toEqual([{ text: 'Rappeler le plombier', externalId: 'ccin:new1' }])
    expect(plan.completeTasks).toEqual(['t1'])
    expect(plan.checkItems).toEqual(['i1'])
    expect(plan.newListItems).toEqual([{ listId: 'L1', text: 'Beurre | doux', externalId: 'Courses|Beurre | doux' }])
    expect(plan.skipped).toBe(2)
  })
  it('accepte du texte libre (une capture par ligne)', () => {
    const p = parseImportPacket('acheter du pain\n\nidée cadeau')
    expect(p.kind).toBe('plain')
    expect(p.items).toHaveLength(2)
  })
  it('accepte le JSON', () => {
    const p = parseImportPacket(JSON.stringify({ format: 'cockpit-reminders', v: 1, items: [{ title: 'A', list: INBOX_LIST, notes: 'x\nccin:abc', done: false }] }))
    expect(p.items[0]).toMatchObject({ title: 'A', ccin: 'abc' })
  })
})
