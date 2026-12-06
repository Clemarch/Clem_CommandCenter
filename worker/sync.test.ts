import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { CockpitDB } from '../src/db/schema'
import { seed } from '../src/db/seed'
import * as A from '../src/domain/actions'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { packetFingerprint, setMetaSync, splitEntries, syncNow } from '../src/bridge/mailbox'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let args: unknown[] = []
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt },
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}

const BASE = 'https://box.example'
let env: { TOKEN: string; DB: ReturnType<typeof fakeD1> }
let db: CockpitDB
const shortcut = (path: string, init: RequestInit = {}) =>
  handle(new Request(BASE + path, { ...init, headers: { Authorization: 'Bearer k' } }), env) as Promise<Response>

beforeEach(async () => {
  env = { TOKEN: 'k', DB: fakeD1() }
  db = new CockpitDB(`mb-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  await setMetaSync({ url: BASE, token: 'k' })
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => handle(new Request(input, init), env))
  vi.stubGlobal('navigator', { onLine: true })
})
afterEach(() => vi.unstubAllGlobals())

describe('splitEntries', () => {
  it('fusionne les paquets et garde chaque texte libre entier', () => {
    const r = splitEntries([
      { seq: 3, text: 'COCKPIT/1 TO_COCKPIT\nCockpit · Inbox|0|ccin:a|Un' },
      { seq: 4, text: 'Idée\nsur deux lignes' },
      { seq: 5, text: 'COCKPIT/1 TO_COCKPIT\nCockpit · Courses|0||Beurre' },
    ])
    expect(r.packet).toBe('COCKPIT/1 TO_COCKPIT\nCockpit · Inbox|0|ccin:a|Un\nCockpit · Courses|0||Beurre')
    expect(r.plain).toEqual([{ externalId: 'ccin:mb4', text: 'Idée\nsur deux lignes' }])
  })
  it("l'empreinte ignore l'horodatage de l'en-tête", () => {
    expect(packetFingerprint('COCKPIT/1 TO_REMINDERS 1\nx')).toBe(packetFingerprint('COCKPIT/1 TO_REMINDERS 2\nx'))
  })
})

describe('synchro de bout en bout avec le Worker', () => {
  it('relève les dépôts des Raccourcis, acquitte, et dépose le paquet vers Rappels une seule fois', async () => {
    await shortcut('/box/to-cockpit', { method: 'POST', body: 'Rappeler le plombier' })
    await shortcut('/box/to-cockpit', { method: 'POST', body: 'COCKPIT/1 TO_COCKPIT\nCockpit · Courses|Non||Beurre' })
    await A.createTask({ title: "Déclarer les impôts", important: true, urgent: true })

    const s = await syncNow()
    expect(s).toMatchObject({ received: 2, captured: 1, added: 1, pushed: true })
    expect((await db.inbox.toArray()).map((i) => i.text)).toContain('Rappeler le plombier')
    expect((await db.listItems.toArray()).map((i) => i.text)).toContain('Beurre')

    const left = await (await shortcut('/box/to-cockpit?format=json')).json()
    expect(left.entries).toHaveLength(0)
    const out = await (await shortcut('/box/to-reminders')).text()
    expect(out).toContain('Déclarer les impôts')
    expect(out).toMatch(/#cursor:\d+$/)

    // Rien n'a changé : pas de nouveau dépôt, et rejouer ne duplique rien.
    expect(await syncNow()).toMatchObject({ received: 0, pushed: false })
    expect((await db.inbox.toArray()).filter((i) => i.text === 'Rappeler le plombier')).toHaveLength(1)
  })

  it('hors service : garde une erreur lisible et ne marque rien', async () => {
    vi.stubGlobal('fetch', async () => new Response('x', { status: 401 }))
    expect(await syncNow()).toBeNull()
    expect(await A.getMeta('lastSyncError')).toBe('Clé refusée par la boîte aux lettres')
    expect(await A.getMeta('mailboxPushHash')).toBeFalsy()
  })
})
