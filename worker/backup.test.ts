import { describe, expect, it } from 'vitest'
import { gzipSync, gunzipSync } from 'node:zlib'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { copiesToKeep } from './backup.js'
import { fakeD1 } from './testkit'

const env = { TOKEN: 'cle-principale', SHORTCUT_TOKEN: 'cle-raccourcis', DB: fakeD1() }
const call = (path: string, init: RequestInit = {}, key = 'cle-principale') =>
  handle(new Request(`https://box.example${path}`, { ...init, headers: { Authorization: `Bearer ${key}` } }), env) as Promise<Response>

describe('V0.31 : sauvegarde automatique dans la boîte aux lettres', () => {
  it('rend la plus récente, garde les deux dernières d’un même jour, refuse ce qui n’est pas gzip et la clé des raccourcis', async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await call('/backup', { method: 'POST', body: gzipSync(JSON.stringify({ n: i })) })
      expect(r.status).toBe(200)
      await new Promise((ok) => setTimeout(ok, 2))
    }
    const list = await (await call('/backup')).json() as Array<{ at: string; size: number; parts: number }>
    expect(list.map((c) => c.parts)).toEqual([1, 1])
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

describe('V1.04 : une copie par jour, en morceaux', () => {
  /** Une copie chaque matin pendant deux ans ; après chacune, ce qui est de trop part. */
  it('garde 7 jours, 4 semaines, 3 mois, puis une par trimestre : 16 copies au bout de deux ans, jamais plus de 21', () => {
    let kept: string[] = []
    let most = 0
    for (let i = 0; i < 730; i++) {
      const now = new Date(Date.UTC(2027, 0, 1 + i, 7))
      kept = [...copiesToKeep([...kept, now.toISOString()], now)] as string[]
      most = Math.max(most, kept.length)
    }
    const days = kept.map((at) => at.slice(0, 10)).sort().reverse()
    expect(days.slice(0, 7)).toEqual(['2028-12-30', '2028-12-29', '2028-12-28', '2028-12-27', '2028-12-26', '2028-12-25', '2028-12-24'])
    // Le dernier jour de chaque trimestre passé reste, aussi vieux soit-il
    for (const end of ['2027-03-31', '2027-06-30', '2027-09-30', '2027-12-31', '2028-03-31', '2028-06-30', '2028-09-30']) expect(days).toContain(end)
    expect(kept.length).toBeLessThanOrEqual(most)
    expect(most).toBeLessThanOrEqual(21)
  })

  it('n’apparaît qu’entière ; le dernier morceau renvoyé deux fois ne casse rien ; l’ancienne app la relit d’un bloc', async () => {
    const env3 = { TOKEN: 'cle-principale', SHORTCUT_TOKEN: 'cle-raccourcis', DB: fakeD1() }
    const go = (path: string, init: RequestInit = {}, key = 'cle-principale') => handle(new Request(`https://box.example${path}`, { ...init, headers: { Authorization: `Bearer ${key}` } }), env3) as Promise<Response>
    const whole = gzipSync(Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7919) % 251)))
    const cut = [whole.subarray(0, 40), whole.subarray(40, 90), whole.subarray(90)]
    const put = (q: string, body: Uint8Array) => go(`/backup/part?${q}`, { method: 'POST', body: new Uint8Array(body) })
    const { at } = await (await put('part=0&parts=3', cut[0])).json() as { at: string }
    const rest = (n: number) => `at=${encodeURIComponent(at)}&part=${n}&parts=3`
    expect(await (await put(rest(1), cut[1])).json()).toEqual({ at })
    expect(await (await go('/backup')).json()).toEqual([])
    expect((await go('/backup/latest')).status).toBe(404)
    for (let i = 0; i < 2; i++) expect(await (await put(rest(2), cut[2])).json()).toEqual({ at, size: whole.length })
    expect(await (await go('/backup')).json()).toEqual([{ at, size: whole.length, parts: 3 }])
    expect(Buffer.from(await (await go('/backup/latest')).arrayBuffer()).equals(whole)).toBe(true)
    const pieces = await Promise.all([0, 1, 2].map(async (n) => { const r = await go(`/backup/part?at=${encodeURIComponent(at)}&part=${n}`); expect(r.headers.get('X-Parts')).toBe('3'); return Buffer.from(await r.arrayBuffer()) }))
    expect(Buffer.concat(pieces).equals(whole)).toBe(true)

    expect((await put('part=0&parts=3', new Uint8Array([1, 2, 3]))).status).toBe(400)
    expect((await put('part=1&parts=3', cut[1])).status).toBe(400)
    expect((await put('part=0&parts=21', cut[0])).status).toBe(413)
    expect((await go('/backup/part?at=x&part=0')).status).toBe(400)
    expect((await go(`/backup/part?at=${encodeURIComponent(at)}&part=9`)).status).toBe(404)
    expect((await go(`/backup/part?at=${encodeURIComponent(at)}&part=0`, {}, 'cle-raccourcis')).status).toBe(403)
  })

  it('les morceaux d’un envoi abandonné partent avec une copie suivante, pas ceux de l’envoi en cours', async () => {
    const env3 = { TOKEN: 'cle-principale', DB: fakeD1() }
    const go = (path: string, body: Uint8Array) => handle(new Request(`https://box.example${path}`, { method: 'POST', body: new Uint8Array(body), headers: { Authorization: 'Bearer cle-principale' } }), env3) as Promise<Response>
    await go('/backup/part?part=0&parts=2', gzipSync('en cours'))
    await env3.DB.prepare('INSERT INTO backup_parts (at, part, size, data) VALUES (?, 0, 1, ?)').bind('2026-01-01T00:00:00.000Z', new Uint8Array([1])).run()
    await go('/backup', gzipSync('entière'))
    const { results } = await env3.DB.prepare('SELECT at FROM backup_parts').all() as { results: Array<{ at: string }> }
    expect(results).toHaveLength(1)
    expect(results[0].at > '2026-06-01').toBe(true)
  })
})
