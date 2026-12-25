import { describe, expect, it } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { fakeD1 } from './testkit'

describe('V0.72 : /ai/embed', () => {
  const ask = (texts: unknown, AI?: unknown, key = 't') => handle(new Request('https://box.example/ai/embed', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ texts }) }), { TOKEN: 't', SHORTCUT_TOKEN: 's', DB: fakeD1(), AI }) as Promise<Response>
  const ok = { run: async (_m: string, { text }: { text: string[] }) => ({ data: text.map(() => [0.5, -0.25, 0]) }) }

  it('rend un octet signé par dimension', async () => {
    const { vecs } = await (await ask(['a', 'b'], ok)).json() as { vecs: string[] }
    expect(vecs).toHaveLength(2)
    expect([...new Int8Array(Uint8Array.from(atob(vecs[0]), (c) => c.charCodeAt(0)))]).toEqual([127, -63, 0])
  })
  it('refuse sans clé principale, sans texte, ou trop de textes', async () => {
    expect((await ask(['a'], ok, 's')).status).toBe(403)
    expect((await ask([], ok)).status).toBe(400)
    expect((await ask(Array(9).fill('a'), ok)).status).toBe(400)
  })
  it('modèle absent ou quota atteint : dit lequel', async () => {
    expect((await ask(['a'])).status).toBe(503)
    expect((await ask(['a'], { run: async () => { throw new Error('you have used up your daily free allocation of 10,000 neurons') } })).status).toBe(429)
  })
})
