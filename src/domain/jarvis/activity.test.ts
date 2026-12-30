import { describe, expect, it } from 'vitest'
import type { InboxItem } from '../../db/types'
import type { CalDraft } from '../calendar'
import { buildActivity, type ActivityInput } from './activity'
import type { JournalEntry } from './journal'

const now = new Date('2026-12-23T10:00:00')
const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString()
const entry = (id: string, e: Partial<JournalEntry> = {}): JournalEntry => ({ id, at: ago(1), said: 'dis', kind: 'command', reply: 'Fait', ok: true, ...e })
const ask = (id: string, e: Partial<JournalEntry> = {}) => entry(id, { ok: false, clarify: { question: 'J’applique ?', options: ['Oui', 'Non'] }, ...e })
const item = (id: string, i: Partial<InboxItem> = {}) => ({ id, status: 'new', kind: 'text', text: 'Pain', createdAt: ago(1), ...i }) as InboxItem
const draft = (id: string, status: CalDraft['status'], d: Partial<CalDraft> = {}) => ({ id, status, title: id, start: ago(0), end: ago(0), ...d }) as CalDraft
const build = (x: Partial<ActivityInput>) => buildActivity({ journal: [], inbox: [], drafts: [], queued: [], hygiene: false, now, ...x })
const ids = (l: Array<{ id: string }>) => l.map((x) => x.id)

describe('page Jarvis : à toi de décider', () => {
  it('garde les questions ouvertes, la plus récente d’abord', () => {
    const a = build({ journal: [ask('vieux'), ask('neuf'), ask('repondu', { clarify: { question: '?', options: ['Oui'], answered: 'Oui' } }), ask('annule', { undoneAt: ago(0) })] })
    expect(ids(a.todo.asks)).toEqual(['neuf', 'vieux'])
  })
  it('écarte les comptes rendus et ce qui a déjà sa carte', () => {
    const a = build({ journal: [ask('c', { source: 'check' }), ask('d', { source: 'digest' }), ask('h', { source: 'hygiene' }), ask('i', { pending: [{ summary: 's', commands: [], inboxId: 'x' }] })] })
    expect(a.todo.count).toBe(0)
  })
  it('laisse tomber le plan d’hier et les questions de plus d’une semaine', () => {
    const a = build({ journal: [ask('plan-hier', { source: 'autoplan', at: ago(24) }), ask('plan', { source: 'autoplan' }), ask('ancienne', { at: ago(24 * 8) }), ask('mardi', { at: ago(24) })] })
    expect(ids(a.todo.asks)).toEqual(['mardi', 'plan'])
  })
  it('compte captures, propositions, événements et santé des données', () => {
    const a = build({
      inbox: [item('a-lire'), item('perdu', { autoTried: true }), item('propose', { autoTried: true, aiPlan: { commands: [{ kind: 'tidy' }], summary: 's', confidence: 1 } }), item('range', { status: 'triaged' })],
      drafts: [draft('confirmer', 'draft'), draft('refuse', 'error'), draft('part', 'pending'), draft('ok', 'added'), draft('tache', 'pending', { taskId: 't' })],
      hygiene: true, queued: [{ said: 'plus tard' }],
    })
    expect(ids(a.todo.unsorted)).toEqual(['perdu'])
    expect(ids(a.todo.proposals)).toEqual(['propose'])
    expect(ids(a.todo.events)).toEqual(['confirmer', 'refuse'])
    expect(a.todo.count).toBe(5)
    expect(ids(a.doing.inbox)).toEqual(['a-lire'])
    expect(ids(a.doing.events)).toEqual(['part'])
    expect(a.doing.queued).toEqual(['plus tard'])
  })
})

describe('page Jarvis : fait', () => {
  it('ne montre que ce qui a changé quelque chose', () => {
    const a = build({ journal: [
      entry('question', { kind: 'question' }), entry('bavardage'), entry('rate', { ok: false, kinds: ['task'] }),
      entry('tache', { kinds: ['task'] }), entry('seul', { source: 'auto' }),
      entry('controle', { source: 'check', reply: 'Tout va bien.' }), entry('corrige', { source: 'check', reply: 'Santé 90/100. Fait seul : 2 notes titrées.', clarify: { question: '?', options: ['Voir le détail'] } }),
    ] })
    expect(ids(a.done)).toEqual(['corrige', 'seul', 'tache'])
  })
})
