import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle, claudeModelFor, jsonOnly } from './mailbox.js'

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

type Call = { url: string; body: Record<string, unknown> }
function fakeApis(opts: { claudeStatus?: number; text?: string } = {}) {
  const calls: Call[] = []
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '')
    const body = typeof raw === 'string' && raw.startsWith('{') ? JSON.parse(raw) : {}
    calls.push({ url, body })
    if (url.includes('api.anthropic.com')) {
      if (opts.claudeStatus) return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } }), { status: opts.claudeStatus, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({
        id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: opts.text ?? 'Voici : {"confidence":0.9,"actions":[]}' }],
        usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"groq":true}' } }] }), { headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetch: f }
}

const base = { TOKEN: 't', GROQ_KEY: 'gsk', ANTHROPIC_KEY: 'sk-ant-test' }
const req = (path: string, body?: unknown) => new Request(`https://box.example${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
const chat = { messages: [{ role: 'system', content: 'Consigne fixe' }, { role: 'assistant', content: 'bonjour' }, { role: 'user', content: 'range mes tâches' }], json: true }

describe('Claude dans la boîte aux lettres (V0.23)', () => {
  it('choisit le modèle : Sonnet par défaut, Haiku en Auto pour le simple, Groq sans clé ou pour la recherche web', () => {
    expect(claudeModelFor(base, {})).toBe('claude-sonnet-5-5')
    expect(claudeModelFor(base, { engine: 'auto' })).toBe('claude-haiku-5-5')
    expect(claudeModelFor(base, { engine: 'auto', tier: 'heavy' })).toBe('claude-sonnet-5-5')
    expect(claudeModelFor(base, { engine: 'groq' })).toBeNull()
    expect(claudeModelFor(base, { search: true })).toBeNull()
    expect(claudeModelFor({ ...base, ANTHROPIC_KEY: undefined }, {})).toBeNull()
    expect(jsonOnly('```json\n{"a":1}\n```')).toBe('{"a":1}')
  })

  it('/ai/chat passe par Claude : consigne en cache, JSON nettoyé, jetons comptés', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis()
    const res = await handle(req('/ai/chat', { ...chat, tier: 'heavy' }), env, api.fetch)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: '{"confidence":0.9,"actions":[]}', model: 'claude-sonnet-5-5' })
    const sent = api.calls.find((c) => c.url.includes('anthropic'))!
    expect(sent.body.model).toBe('claude-sonnet-5-5')
    expect(sent.body.fallbacks).toBe('default')
    expect(sent.body.output_config).toEqual({ effort: 'medium' })
    expect((sent.body.system as Array<{ text: string; cache_control: unknown }>)[0]).toMatchObject({ cache_control: { type: 'ephemeral' } })
    expect((sent.body.system as Array<{ text: string }>)[0].text).toMatch(/^Consigne fixe[\s\S]*objet JSON valide/)
    // le premier tour est celui de l'utilisateur
    expect((sent.body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['user'])
    const status = await (await handle(req('/ai/status'), env, api.fetch)).json()
    expect(status).toMatchObject({ claude: true, groq: true, today: { sonnet: 1, 'in:claude-sonnet-5-5': 1200, 'out:claude-sonnet-5-5': 80, 'cache:claude-sonnet-5-5': 900 } })
  })

  it('Claude en panne : Groq prend le relais', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis({ claudeStatus: 529 })
    const res = await handle(req('/ai/chat', chat), env, api.fetch)
    expect(res.status).toBe(200)
    expect((await res.json()).content).toBe('{"groq":true}')
  })

  it('/ai/read : Claude lit le PDF envoyé', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis({ text: '# Réservation\n- Hôtel Bangkok, 12 déc.' })
    const res = await handle(req('/ai/read', { pdf: 'JVBERi0xLjQK', consigne: 'garde les dates' }), env, api.fetch)
    expect(await res.json()).toEqual({ text: '# Réservation\n- Hôtel Bangkok, 12 déc.' })
    const content = (api.calls[0].body.messages as Array<{ content: Array<{ type: string; source?: { media_type: string } }> }>)[0].content
    expect(content[0]).toMatchObject({ type: 'document', source: { media_type: 'application/pdf' } })
    expect((await handle(req('/ai/read', { pdf: 'x' }), { ...env, ANTHROPIC_KEY: undefined }, api.fetch)).status).toBe(503)
  })

  it('un PDF partagé par le raccourci est lu et déposé pour le Cockpit', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis({ text: 'Vol TG 123 le 12 décembre' })
    const form = new FormData()
    form.append('consigne', 'note ça pour la Thaïlande')
    form.append('fichier', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], { type: 'application/pdf' }), 'billet.pdf')
    const res = await handle(new Request('https://box.example/capture', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: form }), env, api.fetch)
    expect(await res.text()).toMatch(/1 PDF lu/)
    const box = await (await handle(req('/box/to-cockpit'), env, api.fetch)).text()
    expect(box).toMatch(/PDF « billet\.pdf » :\nVol TG 123 le 12 décembre/)
  })
})
