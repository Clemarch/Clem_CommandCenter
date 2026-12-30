import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle, allowedOrigin } from './mailbox.js'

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
const call = (path: string, key: string, init: RequestInit = {}) =>
  handle(new Request(`https://box.example${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) } }), env) as Promise<Response>

describe('origine autorisée (CORS)', () => {
  it('autorise l’app, le développement local, et refuse le reste', () => {
    expect(allowedOrigin('https://clemarch.github.io')).toBe('https://clemarch.github.io')
    expect(allowedOrigin('http://localhost:5173')).toBe('http://localhost:5173')
    expect(allowedOrigin('https://evil.example')).toBe('null')
    expect(allowedOrigin(null)).toBe('https://clemarch.github.io')
  })
  it('ALLOWED_ORIGINS ajoute un domaine ou rouvre tout', () => {
    expect(allowedOrigin('https://cockpit.example', { ALLOWED_ORIGINS: 'https://cockpit.example/' })).toBe('https://cockpit.example')
    expect(allowedOrigin('https://evil.example', { ALLOWED_ORIGINS: '*' })).toBe('*')
  })
  it('pose l’origine sur chaque réponse, préflight compris', async () => {
    const pre = await handle(new Request('https://box.example/box/to-cockpit', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env)
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('null')
    const ok = await handle(new Request('https://box.example/health', { headers: { Origin: 'https://clemarch.github.io' } }), env)
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://clemarch.github.io')
    expect(ok.headers.get('Vary')).toBe('Origin')
  })
})

describe('clé des raccourcis', () => {
  it('peut déposer dans to-cockpit, rien d’autre', async () => {
    expect((await call('/box/to-cockpit', 'cle-raccourcis', { method: 'POST', body: 'Acheter du pain' })).status).toBe(200)
    expect((await call('/box/to-cockpit', 'cle-raccourcis')).status).toBe(403)
    expect((await call('/box/to-cockpit?replace=1', 'cle-raccourcis', { method: 'POST', body: 'x' })).status).toBe(403)
    expect((await call('/box/to-cockpit/ack?upto=99', 'cle-raccourcis', { method: 'POST' })).status).toBe(403)
    expect((await call('/box/to-reminders', 'cle-raccourcis', { method: 'POST', body: 'x' })).status).toBe(403)
    expect((await call('/ai/plan', 'cle-raccourcis', { method: 'POST', body: '{}' })).status).toBe(403)
    expect((await call('/mail/status', 'cle-raccourcis')).status).toBe(403)
  })
  it('passe par /capture', async () => {
    const form = new FormData()
    form.set('texte', 'Idée de cadeau : un livre')
    const r = await call('/capture', 'cle-raccourcis', { method: 'POST', body: form })
    expect(r.status).toBe(200)
    expect(await r.text()).toContain('Envoyé au Cockpit')
  })
  it('la clé principale garde tout, une autre clé est refusée', async () => {
    const r = await call('/box/to-cockpit?format=json', 'cle-principale')
    expect(r.status).toBe(200)
    const json = await r.json()
    expect(json.entries.length).toBe(2)
    expect((await call('/box/to-cockpit', 'autre')).status).toBe(401)
  })
  it('/health signale la clé des raccourcis', async () => {
    expect(await (await handle(new Request('https://box.example/health'), env)).text()).toContain('clé raccourcis OK')
  })
})
