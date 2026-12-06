import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'

/** Mini adaptateur D1 au-dessus de node:sqlite (mêmes méthodes que celles utilisées par le Worker). */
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

const env = { TOKEN: 'secret-de-test', DB: fakeD1() }
const call = (path: string, init: RequestInit = {}, auth = true) =>
  handle(new Request(`https://box.example${path}`, { ...init, headers: { ...(auth ? { Authorization: 'Bearer secret-de-test' } : {}), ...(init.headers ?? {}) } }), env) as Promise<Response>

describe('boîte aux lettres', () => {
  it('répond à /health sans clé et refuse une mauvaise clé', async () => {
    expect(await (await call('/health', {}, false)).text()).toBe('ok cockpit-mailbox 2 · base OK · clé OK')
    expect(await (await handle(new Request('https://box.example/health'), {})).text()).toContain('clé manquante')
    expect((await call('/box/to-cockpit', {}, false)).status).toBe(401)
    expect((await handle(new Request('https://box.example/box/to-cockpit?key=faux'), env)).status).toBe(401)
    expect((await handle(new Request('https://box.example/box/to-cockpit?key=secret-de-test'), env)).status).toBe(200)
  })

  it('empile, relève en texte avec curseur, puis acquitte sans perdre un dépôt arrivé entre-temps', async () => {
    await call('/box/to-cockpit', { method: 'POST', body: 'Acheter du pain' })
    await call('/box/to-cockpit', { method: 'POST', body: 'COCKPIT/1 TO_COCKPIT\nCockpit · Inbox|0|ccin:1|Rappeler Paul' })
    const text = await (await call('/box/to-cockpit')).text()
    const lines = text.split('\n')
    expect(lines[0]).toBe('Acheter du pain')
    const cursor = Number(lines.at(-1)!.replace('#cursor:', ''))
    expect(cursor).toBeGreaterThan(0)
    await call('/box/to-cockpit', { method: 'POST', body: 'Arrivé après la relève' })
    expect(await (await call(`/box/to-cockpit/ack?upto=${cursor}`, { method: 'POST' })).text()).toBe('ok 2')
    const json = await (await call('/box/to-cockpit?format=json')).json()
    expect(json.entries.map((e: { text: string }) => e.text)).toEqual(['Arrivé après la relève'])
  })

  it('replace=1 ne garde que le dernier paquet', async () => {
    await call('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS a\nccid:1|L|Haute||0|Un' })
    await call('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS b\nccid:1|L|Haute||1|Un' })
    const json = await (await call('/box/to-reminders?format=json')).json()
    expect(json.entries).toHaveLength(1)
    expect(json.entries[0].text).toContain('TO_REMINDERS b')
  })

  it('refuse les casiers inconnus et les corps vides', async () => {
    expect((await call('/box/autre')).status).toBe(404)
    expect((await call('/box/to-cockpit', { method: 'POST', body: '  ' })).status).toBe(400)
    expect((await call('/box/to-cockpit', { method: 'OPTIONS' }, false)).status).toBe(204)
  })
})
