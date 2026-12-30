import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { cleanSnapshot, newShareId, renderShare } from './share.js'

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

const env = { TOKEN: 'cle-principale', SHORTCUT_TOKEN: 'cle-raccourcis', DB: fakeD1() }
const post = (path: string, body: unknown, key = 'cle-principale') =>
  handle(new Request(`https://box.example${path}`, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${key}` } }), env) as Promise<Response>
const open = (id: string) => handle(new Request(`https://box.example/s/${id}`), env) as Promise<Response>

const snap = {
  title: 'Recommandations Finlande',
  updatedAt: '2026-12-12T10:00:00.000Z',
  items: [
    { text: 'Lohi Keitto <Mummo Aino>', kind: 'place', summary: 'Le meilleur lohi keitto', info: { address: 'Aleksi Rd' }, url: 'https://maps.example/khao' },
    { text: 'Piège', url: 'javascript:alert(1)', kind: 'pirate', secret: 'jamais affiché' },
    { text: 'Déjà vu', done: true },
  ],
}

describe('listes partagées en lecture seule', () => {
  it('nettoie la photo de la liste', () => {
    const c = cleanSnapshot(snap)
    expect(c.items).toHaveLength(3)
    expect(c.items[1]).toEqual({ text: 'Piège', kind: 'item', done: false, summary: '', url: '', info: {} })
    expect(cleanSnapshot({ title: '', items: [] })).toBeNull()
  })
  it('échappe tout le texte de la page', () => {
    const html = renderShare(cleanSnapshot(snap))
    expect(html).toContain('Lohi Keitto &lt;Mummo Aino&gt;')
    expect(html).not.toContain('<Khun')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('maps.apple.com')
    expect(html).toContain('Déjà fait (1)')
  })
  it('ids longs et aléatoires', () => {
    const a = newShareId()
    expect(a).toMatch(/^[A-Za-z0-9]{24}$/)
    expect(newShareId()).not.toBe(a)
  })
  it('publie, sert sans clé, met à jour au même lien, puis retire', async () => {
    const r = await post('/share', snap)
    expect(r.status).toBe(200)
    const { id } = await r.json()
    const page = await open(id)
    expect(page.status).toBe(200)
    expect(page.headers.get('Content-Type')).toContain('text/html')
    expect(page.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    expect(await page.text()).toContain('Recommandations Finlande')

    const again = await (await post('/share', { ...snap, id, title: 'Finlande 2027' })).json()
    expect(again.id).toBe(id)
    expect(await (await open(id)).text()).toContain('Finlande 2027')

    expect((await post(`/share/${id}/delete`, {})).status).toBe(200)
    expect((await open(id)).status).toBe(404)
  })
  it('refuse sans la clé principale', async () => {
    expect((await post('/share', snap, 'cle-raccourcis')).status).toBe(403)
    expect((await post('/share', snap, 'faux')).status).toBe(401)
    expect((await open('court')).status).toBe(404)
  })
})
