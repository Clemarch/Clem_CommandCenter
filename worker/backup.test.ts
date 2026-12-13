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
})
