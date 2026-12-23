import { describe, expect, it } from 'vitest'
import { gzipSync, gunzipSync } from 'node:zlib'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { fakeD1 } from './testkit'

const env = { TOKEN: 'cle-principale', SHORTCUT_TOKEN: 'cle-raccourcis', DB: fakeD1() }
const call = (path: string, init: RequestInit = {}, key = 'cle-principale') =>
  handle(new Request(`https://box.example${path}`, { ...init, headers: { Authorization: `Bearer ${key}` } }), env) as Promise<Response>

describe('V0.31 : sauvegarde automatique dans la boîte aux lettres', () => {
  it('garde les 4 dernières, rend la plus récente, refuse ce qui n’est pas gzip et la clé des raccourcis', async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await call('/backup', { method: 'POST', body: gzipSync(JSON.stringify({ n: i })) })
      expect(r.status).toBe(200)
      await new Promise((ok) => setTimeout(ok, 2))
    }
    const list = await (await call('/backup')).json() as Array<{ at: string; size: number }>
    expect(list).toHaveLength(4)
    const latest = await call('/backup/latest')
    expect(latest.headers.get('Content-Type')).toBe('application/gzip')
    expect(JSON.parse(gunzipSync(Buffer.from(await latest.arrayBuffer())).toString())).toEqual({ n: 5 })
    expect((await call('/backup', { method: 'POST', body: '{"n":6}' })).status).toBe(400)
    expect((await call('/backup', { method: 'POST', body: gzipSync('x') }, 'cle-raccourcis')).status).toBe(403)
    expect((await call('/backup', {}, 'mauvaise')).status).toBe(401)
  })

  it('V0.58 : médias en morceaux, seulement les fichiers complets, un iPhone vide n’efface rien', async () => {
    const env2 = { TOKEN: 'cle-principale', SHORTCUT_TOKEN: 'cle-raccourcis', DB: fakeD1() }
    const go = (path: string, init: RequestInit = {}, key = 'cle-principale') => handle(new Request(`https://box.example${path}`, { ...init, headers: { Authorization: `Bearer ${key}` } }), env2) as Promise<Response>
    const put = (q: string, n = 10) => go(`/backup/media?${q}`, { method: 'POST', body: new Uint8Array(n).fill(7) })
    expect((await put('id=a&part=0&parts=2')).status).toBe(200)
    expect(await (await go('/backup/media')).json()).toEqual([])
    expect((await put('id=a&part=1&parts=2', 5)).status).toBe(200)
    expect(await (await go('/backup/media')).json()).toEqual([{ id: 'a', size: 15 }])
    const part = await go('/backup/media?id=a&part=1')
    expect(part.headers.get('X-Parts')).toBe('2')
    expect((await part.arrayBuffer()).byteLength).toBe(5)
    expect((await put('id=a&part=2&parts=2')).status).toBe(400)
    expect((await put('id=b&part=0&parts=1', 1_900_001)).status).toBe(413)
    expect((await go('/backup/media', {}, 'cle-raccourcis')).status).toBe(403)
    const keep = async (ids: string[]) => (await go('/backup/media/keep', { method: 'POST', body: JSON.stringify({ ids }) })).json()
    await env2.DB.prepare('UPDATE media SET seen = ?').bind('2026-01-01T00:00:00.000Z').run()
    expect(await keep([])).toEqual({ removed: 0 })
    expect(await keep(['a'])).toEqual({ removed: 0 })
    await env2.DB.prepare('UPDATE media SET seen = ?').bind('2026-01-01T00:00:00.000Z').run()
    expect(await keep(['autre'])).toEqual({ removed: 2 })
  })
})
