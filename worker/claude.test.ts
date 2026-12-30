import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle, claudeModelFor, jsonOnly, monthCost, resetBudgetCache } from './mailbox.js'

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
function fakeApis(opts: { claudeStatus?: number; text?: string; haikuText?: string; haikuStatus?: number } = {}) {
  const calls: Call[] = []
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '')
    const body = typeof raw === 'string' && raw.startsWith('{') ? JSON.parse(raw) : {}
    calls.push({ url, body })
    if (url.includes('api.anthropic.com')) {
      if (opts.haikuStatus && body.model === 'claude-haiku-5-5') return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } }), { status: opts.haikuStatus, headers: { 'content-type': 'application/json' } })
      if (opts.claudeStatus) return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } }), { status: opts.claudeStatus, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({
        id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: (body.model === 'claude-haiku-5-5' && opts.haikuText) || (opts.text ?? 'Voici : {"confidence":0.9,"actions":[]}') }],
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
  it('choisit le modèle : Haiku par défaut, Sonnet pour les demandes difficiles ou sur demande', () => {
    expect(claudeModelFor(base, {})).toBe('claude-haiku-5-5')
    expect(claudeModelFor(base, { engine: 'auto' })).toBe('claude-haiku-5-5')
    expect(claudeModelFor(base, { tier: 'heavy' })).toBe('claude-sonnet-5-5')
    expect(claudeModelFor(base, { engine: 'sonnet' })).toBe('claude-sonnet-5-5')
    expect(claudeModelFor(base, { engine: 'groq' })).toBe('claude-haiku-5-5')
    expect(claudeModelFor({ ...base, ANTHROPIC_KEY: undefined }, {})).toBeNull()
    expect(jsonOnly('```json\n{"a":1}\n```')).toBe('{"a":1}')
  })

  it('/ai/chat passe par Claude : consigne en cache, JSON nettoyé, jetons comptés, journal par fonction', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis()
    const res = await handle(req('/ai/chat', { ...chat, tier: 'heavy', feature: 'commande' }), env, api.fetch)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: '{"confidence":0.9,"actions":[]}', model: 'claude-sonnet-5-5' })
    const sent = api.calls.find((c) => c.url.includes('anthropic'))!
    expect(sent.body.model).toBe('claude-sonnet-5-5')
    expect(sent.body.fallbacks).toBe('default')
    expect(sent.body.output_config).toEqual({ effort: 'medium' })
    expect((sent.body.system as Array<{ text: string; cache_control: unknown }>)[0]).toMatchObject({ cache_control: { type: 'ephemeral' } })
    expect((sent.body.system as Array<{ text: string }>)[0].text).toMatch(/^Consigne fixe[\s\S]*objet JSON valide/)
    expect((sent.body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['user'])
    const status = await (await handle(req('/ai/status'), env, api.fetch)).json()
    expect(status).toMatchObject({ claude: true, groq: true, today: { sonnet: 1, 'in:claude-sonnet-5-5': 1200, 'out:claude-sonnet-5-5': 80, 'cache:claude-sonnet-5-5': 900 } })
    expect(status.calls).toEqual([expect.objectContaining({ feature: 'commande', model: 'claude-sonnet-5-5', n: 1, tin: 1200, tout: 80, esc: 0, err: 0 })])
  })

  it('Haiku par défaut, sans fallbacks (non pris en charge) ; JSON illisible ou panne : Sonnet reprend', async () => {
    const env = { ...base, DB: fakeD1() }
    const ok = fakeApis()
    await handle(req('/ai/chat', chat), env, ok.fetch)
    expect(ok.calls[0].body.model).toBe('claude-haiku-5-5')
    expect(ok.calls[0].body.fallbacks).toBeUndefined()
    const bad = fakeApis({ haikuText: 'je ne sais pas' })
    const r = await handle(req('/ai/chat', { ...chat, feature: 'commande' }), env, bad.fetch)
    expect(await r.json()).toEqual({ content: '{"confidence":0.9,"actions":[]}', model: 'claude-sonnet-5-5' })
    expect(bad.calls.map((c) => c.body.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5'])
    const down = fakeApis({ haikuStatus: 529 })
    expect((await (await handle(req('/ai/chat', chat), env, down.fetch)).json()).model).toBe('claude-sonnet-5-5')
    const status = await (await handle(req('/ai/status'), env, ok.fetch)).json()
    expect(status.today.escalade).toBe(2)
    expect(status.calls.find((c: { feature: string; model: string }) => c.feature === 'commande' && c.model === 'claude-sonnet-5-5').esc).toBe(1)
  })

  it('plus de Groq pour comprendre : sans clé Claude, refus clair ; Claude en panne, erreur', async () => {
    const api = fakeApis({ claudeStatus: 529 })
    expect((await handle(req('/ai/chat', chat), { ...base, DB: fakeD1() }, api.fetch)).status).toBe(502)
    expect(api.calls.some((c) => c.url.includes('groq'))).toBe(false)
    const res = await handle(req('/ai/chat', chat), { ...base, ANTHROPIC_KEY: undefined, DB: fakeD1() }, api.fetch)
    expect(res.status).toBe(503)
    expect(await res.text()).toMatch(/ANTHROPIC_KEY/)
    expect((await handle(req('/ai/read', { pdf: 'x' }), { ...base, DB: fakeD1() }, api.fetch)).status).toBe(404)
  })

  it('recherche web : outil de recherche de Claude, sans sortie JSON', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis({ text: 'Le site officiel : https://example.org' })
    const r = await handle(req('/ai/chat', { messages: [{ role: 'user', content: 'site pour réserver' }], json: true, search: true }), env, api.fetch)
    expect((await r.json()).content).toBe('Le site officiel : https://example.org')
    expect(api.calls[0].body.tools).toEqual([{ type: 'web_search_20260318', name: 'web_search', max_uses: 3 }])
    expect(api.calls[0].body.model).toBe('claude-haiku-5-5')
  })

  it('V0.76 : images montrées avec la demande, les fausses ignorées ; une seule recherche pour un lieu', async () => {
    const api = fakeApis({ text: '{"actions":[]}' })
    const env = { ...base, DB: fakeD1() }
    const images = [{ type: 'image/jpeg', data: 'aW1hZ2U=' }, { type: 'text/html', data: 'aW1hZ2U=' }, { type: 'image/png', data: 'pas du base64 !' }, null]
    expect((await handle(req('/ai/chat', { ...chat, images }), env, api.fetch)).status).toBe(200)
    const messages = api.calls.find((c) => c.url.includes('anthropic'))!.body.messages as Array<{ content: unknown }>
    expect(messages.at(-1)!.content).toMatchObject([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'aW1hZ2U=' } }, { type: 'text', text: 'range mes tâches' }])
    api.calls.length = 0
    await handle(req('/ai/chat', { ...chat, json: false, search: true, maxSearch: 1 }), env, api.fetch)
    expect(api.calls.find((c) => c.url.includes('anthropic'))!.body.tools).toMatchObject([{ name: 'web_search', max_uses: 1 }])
  })

  it('un PDF partagé par le raccourci n’est pas lu par l’IA : le fichier est gardé entier, avec la consigne', async () => {
    const env = { ...base, DB: fakeD1() }
    const api = fakeApis()
    const form = new FormData()
    form.append('consigne', 'note ça pour la Finlande')
    form.append('fichier', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], { type: 'application/pdf' }), 'billet.pdf')
    await handle(new Request('https://box.example/capture', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: form }), env, api.fetch)
    expect(api.calls).toHaveLength(0)
    // Une seule entrée : le fichier, rien en double dans le casier des textes
    expect((await (await handle(req('/box/to-cockpit?format=json'), env, api.fetch)).json()).entries).toEqual([])
    expect(await (await handle(req('/inbound'), env, api.fetch)).json()).toMatchObject([{ name: 'billet.pdf', type: 'application/pdf', size: 5, parts: 1, kind: 'doc', consigne: 'note ça pour la Finlande' }])
  })
})

describe('V0.29 : plafond mensuel de dépense Claude', () => {
  it('au-delà du plafond, Claude n’est plus appelé et la réponse le dit ; le mois suivant repart de zéro', async () => {
    const env = { ...base, DB: fakeD1(), AI_MONTHLY_CAP: '5' }
    resetBudgetCache()
    const day = new Date().toISOString().slice(0, 10)
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))').run()
    // 400 000 jetons de sortie Sonnet (4 $) + 20 M d'entrée Haiku (2 $) = 6 $
    await env.DB.prepare('INSERT INTO ai_usage (day, kind, n) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)').bind(day, 'out:claude-sonnet-5-5', 400000, day, 'in:claude-haiku-5-5', 20000000, '2000-01-01', 'out:claude-sonnet-5-5', 99000000).run()
    expect(await monthCost(env.DB)).toBeCloseTo(6, 5)
    const apis = fakeApis()
    const res = await handle(req('/ai/chat', chat), env, apis.fetch)
    expect(res.status).toBe(402)
    expect(await res.text()).toMatch(/plafond mensuel de 5 \$ atteint/)
    expect(apis.calls.filter((c) => c.url.includes('anthropic'))).toHaveLength(0)
    resetBudgetCache()
    const ok = await handle(req('/ai/chat', chat), { ...env, AI_MONTHLY_CAP: '50' }, apis.fetch)
    expect(ok.status).toBe(200)
    resetBudgetCache()
  })
})

describe('V0.75 : un seul délai, et la réponse au fil de l’écriture', () => {
  const sse = (model: string, parts: string[]) => {
    const ev = (o: { type: string }) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`
    return new Response([
      ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } } as never),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as never),
      ...parts.map((text) => ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } as never)),
      ev({ type: 'content_block_stop', index: 0 } as never),
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } } as never),
      ev({ type: 'message_stop' }),
    ].join(''), { headers: { 'content-type': 'text/event-stream' } })
  }
  const lines = async (r: Response) => (await r.text()).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const body = async (input: string | URL | Request, init?: RequestInit) => JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}'))) as { model: string; stream?: boolean }

  it('les morceaux arrivent, puis la réponse nettoyée', async () => {
    const env = { ...base, DB: fakeD1() }
    const r = await handle(req('/ai/chat', { ...chat, stream: true, deadline: 57000 }), env, async (i: string, o: RequestInit) => sse((await body(i, o)).model, ['{"answer":', '"oui"}']))
    expect(r.headers.get('content-type')).toMatch(/ndjson/)
    expect(await lines(r)).toEqual([{ t: '' }, { t: '{"answer":' }, { t: '"oui"}' }, { content: '{"answer":"oui"}', model: 'claude-haiku-5-5' }])
    expect((await (await handle(req('/ai/status'), env, fetch)).json()).today).toMatchObject({ haiku: 1, 'in:claude-haiku-5-5': 10 })
  })
  it('JSON illisible : Sonnet recommence, et l’app le sait ; une panne est dite dans le flux', async () => {
    const env = { ...base, DB: fakeD1() }
    const r = await handle(req('/ai/chat', { ...chat, stream: true, deadline: 57000 }), env, async (i: string, o: RequestInit) => { const b = await body(i, o); return sse(b.model, [b.model.includes('haiku') ? 'bof' : '{"a":1}']) })
    expect(await lines(r)).toEqual([{ t: '' }, { t: 'bof' }, { restart: true }, { t: '{"a":1}' }, { content: '{"a":1}', model: 'claude-sonnet-5-5' }])
    const down = fakeApis({ claudeStatus: 400 })
    expect((await lines(await handle(req('/ai/chat', { ...chat, stream: true }), env, down.fetch))).at(-1)).toMatchObject({ status: 502 })
  })
  it('le serveur s’arrête avant l’app : 504, sans passer la main à Sonnet trop tard', async () => {
    const env = { ...base, DB: fakeD1() }
    let n = 0
    const never = (_i: string, o: RequestInit) => { n++; return new Promise<Response>((_, no) => o.signal!.addEventListener('abort', () => no(new DOMException('x', 'AbortError')))) }
    const r = await handle(req('/ai/chat', { ...chat, deadline: 5000 }), env, never)
    expect(r.status).toBe(504)
    expect(n).toBe(1)
  })
  it('le socle et les règles du sujet : deux blocs gardés en cache', async () => {
    const api = fakeApis()
    await handle(req('/ai/chat', { json: true, messages: [{ role: 'system', content: 'Socle' }, { role: 'system', content: 'Voyage' }, { role: 'user', content: 'x' }] }), { ...base, DB: fakeD1() }, api.fetch)
    const system = api.calls[0].body.system as Array<{ text: string; cache_control: unknown }>
    expect(system.map((b) => b.text.slice(0, 6))).toEqual(['Socle\n', 'Voyage'])
    expect(system.every((b) => b.cache_control)).toBe(true)
  })
})
