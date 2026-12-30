import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let args: unknown[] = []
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt },
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}

const calls: Array<{ url: string; init: RequestInit }> = []
const fakeFetch = async (url: string, init: RequestInit) => {
  calls.push({ url, init })
  if (url.endsWith('/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: '{"actions":[]}' } }] }))
  return new Response(JSON.stringify({ text: ' Ajoute du pain aux courses ' }))
}
const env = { TOKEN: 'secret-de-test', DB: fakeD1(), GROQ_KEY: 'gsk_test' }
const req = (path: string, init: RequestInit = {}) => new Request(`https://box.example${path}`, { ...init, headers: { Authorization: 'Bearer secret-de-test', ...(init.headers ?? {}) } })

describe('Dictée (Whisper de Groq, seul usage restant de Groq)', () => {
  it('refuse sans clé, signale une IA non configurée', async () => {
    expect((await handle(new Request('https://box.example/ai/chat', { method: 'POST' }), env, fakeFetch)).status).toBe(401)
    expect((await handle(req('/ai/status'), { ...env, GROQ_KEY: undefined }, fakeFetch)).status).toBe(503)
    expect((await handle(req('/ai/transcribe', { method: 'POST', body: new Uint8Array([1]) }), { ...env, GROQ_KEY: undefined, ANTHROPIC_KEY: 'k' }, fakeFetch)).status).toBe(503)
  })
  it('transcrit un mémo', async () => {
    const r = await handle(req('/ai/transcribe', { method: 'POST', body: new Uint8Array([1, 2, 3]), headers: { 'Content-Type': 'audio/mp4' } }), env, fakeFetch)
    expect(await r.json()).toEqual({ text: 'Ajoute du pain aux courses' })
  })
})
