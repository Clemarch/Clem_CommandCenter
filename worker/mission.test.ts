import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle, MailGate, resetBudgetCache } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { advance, handleMission, LIMITS } from './mission.js'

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
type Ask = { model: string; system: string[]; messages: Array<{ content: string }>; tools?: Array<{ name: string; max_uses: number }> }
type Reply = { text: string; usd: number; searches?: number; urls?: string[] }
const PLAN = { title: 'Hôtels à Annecy', steps: [{ text: 'Chercher les hôtels', search: 'hôtels Annecy 4 janvier moins de 40 €' }, { text: 'Lire les avis', search: 'avis hôtels Annecy' }, { text: 'Comparer', search: null }], question: 'Avec petit-déjeuner ?' }
const FOUND = { items: [{ name: 'Hôtel du Lac', facts: ['calme'], price: '38 €', url: 'https://ok.example/lac' }, { name: 'Hôtel inventé', facts: [], url: 'https://faux.example/x' }], missing: ['disponibilité'] }
const END = {
  pick: 'Hôtel du Lac', why: 'Le moins cher.', table: { cols: ['Prix', 'Avis'], rows: [{ name: 'Hôtel du Lac', cells: ['38 €'], url: 'https://ok.example/lac' }, { name: 'Autre', cells: ['39 €', 'bien'], url: 'https://faux.example/x' }] },
  plan: [], unverified: ['Prix à confirmer'], actions: [{ type: 'task', title: 'Réserver l’hôtel', at: '2027-01-03T10:00' }, { type: 'pay', title: 'Payer' }, { type: 'place', name: 'Hôtel du Lac', url: 'https://faux.example/x', list: 'Hôtels' }, { type: 'event', title: 'Sans heure' }],
}
const T0 = new Date('2027-01-02T04:00:00Z')
const later = (min: number) => new Date(T0.getTime() + min * 60_000)

function setup(script: Partial<{ plan: object; search: (a: Ask, n: number) => Reply; end: (a: Ask, n: number) => Reply }> = {}, budget = { usd: 1, cap: 10 }) {
  const env = { DB: fakeD1() }
  const asks: Ask[] = []
  const n = { search: 0, end: 0 }
  const ask = vi.fn(async (a: Ask): Promise<Reply> => {
    asks.push(a)
    if (a.system[0].includes('Écris le plan')) return { text: JSON.stringify(script.plan ?? PLAN), usd: 0.02 }
    if (a.tools) return script.search?.(a, ++n.search) ?? { text: JSON.stringify(FOUND), usd: 0.02, searches: 2, urls: ['https://ok.example/lac'] }
    return script.end?.(a, ++n.end) ?? { text: JSON.stringify(END), usd: 0.03 }
  })
  const wake = vi.fn(async () => undefined)
  const call = async (path: string, body?: object, now = T0) => {
    const r: Response = await handleMission(new Request(`https://b.example/mission/${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}) }), env, `/mission/${path}`, (b: string, status = 200) => new Response(b, { status }), { now, ask, wake, budget: async () => budget })
    const t = await r.text()
    return { status: r.status, body: r.ok ? JSON.parse(t) : t }
  }
  const go = async (now = T0, max = 12) => { let i = 0; while (i++ < max && (await advance(env, { now, ask })) !== null); return i }
  const fresh = async () => (await call('list')).body.missions[0]
  return { env, ask, asks, wake, call, go, fresh }
}

describe('V0.80 : confier une mission', () => {
  it('plan d’abord : rien ne part sans accord, puis étapes, résultat et message', async () => {
    const { env, call, go, fresh, asks, wake } = setup()
    const m = (await call('new', { ask: 'Trouve 3 hôtels à Annecy', context: 'Agenda : dîner avec Camille', tz: 'Asia/Jakarta' })).body
    expect(m).toMatchObject({ title: 'Hôtels à Annecy', state: 'plan', question: 'Avec petit-déjeuner ?' })
    expect(m.estimate).toBeGreaterThan(0.05)
    expect(m).not.toHaveProperty('context')
    expect(await advance(env, { now: T0, ask: async () => { throw new Error('non') } })).toBeNull()

    expect((await call('start', { id: m.id })).body.state).toBe('running')
    expect(wake).toHaveBeenCalledOnce()
    await go()
    const end = await fresh()
    expect(end).toMatchObject({ state: 'done', searches: 4, sources: ['https://ok.example/lac'] })
    expect(end.usd).toBeCloseTo(0.09)
    expect(end.steps.map((s: { state: string }) => s.state)).toEqual(['done', 'done', 'done'])
    // Une adresse jamais ouverte n'est pas une source ; une cellule manquante se voit ; payer n'existe pas
    expect(end.result.table.rows).toEqual([{ name: 'Hôtel du Lac', cells: ['38 €', '?'], url: 'https://ok.example/lac' }, { name: 'Autre', cells: ['39 €', 'bien'] }])
    expect(end.result.actions).toEqual([{ type: 'task', title: 'Réserver l’hôtel', at: '2027-01-03T10:00' }, { type: 'place', name: 'Hôtel du Lac', list: 'Hôtels' }])
    // Celui qui lit le web ne connaît ni l'agenda ni la demande d'origine
    const web = asks.filter((a) => a.tools)
    expect(web).toHaveLength(2)
    expect(JSON.stringify(web)).not.toContain('Camille')
    expect(web.every((a) => a.model === 'fast' && a.tools!.every((t) => ['web_search', 'web_fetch'].includes(t.name)))).toBe(true)
    // Celui qui conclut n'a aucun outil
    expect(asks.at(-1)).not.toHaveProperty('tools')
    const push = await env.DB.prepare('SELECT id, due, body FROM push_queue').all() as { results: Array<{ id: string; due: string; body: string }> }
    expect(push.results).toHaveLength(1)
    expect(push.results[0]).toMatchObject({ id: `mission:${m.id}`, due: T0.toISOString() })
    expect(JSON.parse(push.results[0].body)).toMatchObject({ title: 'Mission terminée : Hôtels à Annecy', url: '?go=mission' })
  })

  it('finie la nuit : le message attend le matin', async () => {
    const { env, call, go } = setup()
    const night = new Date('2027-01-02T16:30:00Z') // 23h30 à Helsinki
    const m = (await call('new', { ask: 'Trouve 3 hôtels', tz: 'Asia/Jakarta' }, night)).body
    await call('start', { id: m.id }, night)
    await go(night)
    expect((await env.DB.prepare('SELECT due FROM push_queue').first())).toMatchObject({ due: '2027-01-03T00:31:00.000Z' })
  })

  it('une étape qui échoue est retentée une fois, puis la mission continue sans elle', async () => {
    const { call, go, fresh } = setup({ search: (_, n) => { if (n <= 2) throw Object.assign(new Error('coupé'), { usd: 0.03, searches: 1 }); return { text: JSON.stringify(FOUND), usd: 0.01, searches: 1, urls: [] } } })
    const m = (await call('new', { ask: 'Trouve 3 hôtels' })).body
    await call('start', { id: m.id })
    await go()
    const end = await fresh()
    expect(end.state).toBe('done')
    expect(end.steps.map((s: { state: string }) => s.state)).toEqual(['failed', 'done', 'done'])
    expect(end.usd).toBeCloseTo(0.02 + 0.06 + 0.01 + 0.03)
  })

  it('budget, recherches, durée : à la limite, il conclut avec ce qu’il a et le dit', async () => {
    const dear = setup({ search: () => ({ text: JSON.stringify(FOUND), usd: 0.45, searches: 1, urls: [] }) })
    const a = (await dear.call('new', { ask: 'Trouve 3 hôtels' })).body
    await dear.call('start', { id: a.id })
    await dear.go()
    expect(await dear.fresh()).toMatchObject({ state: 'done', short: 'le budget de 0,50 $ est presque atteint', steps: [{ state: 'done' }, { state: 'failed' }, { state: 'done' }] })
    expect(dear.asks.filter((x) => x.tools)).toHaveLength(1)

    const many = setup({ search: () => ({ text: JSON.stringify(FOUND), usd: 0.01, searches: 10, urls: [] }) })
    const b = (await many.call('new', { ask: 'Trouve 3 hôtels' })).body
    await many.call('start', { id: b.id })
    await many.go()
    expect(await many.fresh()).toMatchObject({ state: 'done', short: 'les 10 recherches sont faites' })
    expect(many.asks.find((x) => x.tools)!.tools![0].max_uses).toBeLessThanOrEqual(4)

    const slow = setup()
    const c = (await slow.call('new', { ask: 'Trouve 3 hôtels' })).body
    await slow.call('start', { id: c.id })
    await slow.go(later(16))
    expect(await slow.fresh()).toMatchObject({ state: 'done', short: 'les 15 minutes sont passées' })
    expect(slow.asks.some((x) => x.tools)).toBe(false)
  })

  it('arrêtée pendant une recherche, elle garde la trouvaille et reprend après', async () => {
    const box: { stop?: () => Promise<unknown> } = {}
    const s = setup()
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    await s.call('start', { id: m.id })
    box.stop = () => s.call('stop', { id: m.id })
    await advance(s.env, { now: T0, ask: async (a: Ask) => { await box.stop!(); return s.ask(a) } })
    expect(await s.fresh()).toMatchObject({ state: 'stopped', steps: [{ state: 'done' }, { state: 'todo' }, { state: 'todo' }] })
    expect(await advance(s.env, { now: T0, ask: s.ask })).toBeNull()
    await s.call('start', { id: m.id })
    await s.go()
    expect((await s.fresh()).state).toBe('done')
    expect(s.asks.filter((x) => x.tools)).toHaveLength(2)
  })

  it('une coupure reprend à l’étape en cours, sans la faire deux fois en même temps', async () => {
    const s = setup()
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    await s.call('start', { id: m.id })
    // Le serveur tombe pendant l'étape : rien n'est écrit après
    void advance(s.env, { now: T0, ask: () => new Promise(() => undefined) })
    await vi.waitFor(async () => expect((await s.fresh()).steps[0].state).toBe('doing'))
    expect(await advance(s.env, { now: later(1), ask: s.ask })).toBeGreaterThan(60_000)
    await s.go(later(5))
    expect(await s.fresh()).toMatchObject({ state: 'done', steps: [{ state: 'done' }, { state: 'done' }, { state: 'done' }] })
  })

  it('répondre à la question : pendant la mission, ou après, sans nouvelle recherche', async () => {
    const s = setup()
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    await s.call('start', { id: m.id })
    await s.go()
    expect((await s.call('answer', { id: m.id, answer: 'Oui, inclus' })).body).toMatchObject({ state: 'running', answer: 'Oui, inclus' })
    await s.go()
    expect((await s.fresh()).state).toBe('done')
    expect(s.asks.filter((x) => x.tools)).toHaveLength(2)
    expect(s.asks.at(-1)!.messages[0].content).toContain('Sa réponse : Oui, inclus')
  })

  it('sans conclusion lisible, les trouvailles restent', async () => {
    const s = setup({ end: () => ({ text: 'désolé', usd: 0.02 }) })
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    await s.call('start', { id: m.id })
    await s.go()
    const end = await s.fresh()
    expect(end.state).toBe('done')
    expect(end.result.plan[0]).toBe('Hôtel du Lac, 38 € : calme')
    expect(s.asks.filter((a) => a.system[0].includes('conclus'))).toHaveLength(2)
  })

  it('budget du mois : les missions s’arrêtent avant Jarvis ; effacer ne remet pas le compteur à zéro', async () => {
    const poor = setup({}, { usd: 9.6, cap: 10 })
    expect(await poor.call('new', { ask: 'Trouve 3 hôtels' })).toMatchObject({ status: 402 })
    expect(poor.ask).not.toHaveBeenCalled()
    const s = setup()
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    await s.call('delete', { id: m.id })
    expect((await s.call('list')).body).toMatchObject({ missions: [], month: { usd: 0.02, cap: LIMITS.month } })
    await s.env.DB.prepare('UPDATE mission_spend SET usd = 3.97').run()
    expect((await s.call('new', { ask: 'Trouve 3 hôtels' })).body).toContain('repartent le 1er')
  })

  it('corriger le plan, refuser, et tenir l’ordre des états', async () => {
    const s = setup()
    const m = (await s.call('new', { ask: 'Trouve 3 hôtels' })).body
    expect((await s.call('revise', { id: m.id, change: 'moins de 30 €' })).body.state).toBe('plan')
    expect(s.asks.at(-1)!.messages[0].content).toContain('moins de 30 €')
    expect((await s.call('stop', { id: m.id })).status).toBe(409)
    expect((await s.call('new', { ask: 'x' })).status).toBe(400)
    const no = setup({ plan: { title: 'Payer', steps: [], refuse: 'Je ne paie jamais à ta place.' } })
    expect((await no.call('new', { ask: 'Paie mon loyer' })).body).toMatchObject({ state: 'failed', reason: 'Je ne paie jamais à ta place.' })
    // Un plan qui finit par une recherche reçoit sa conclusion ; cinq étapes au plus
    const long = setup({ plan: { title: 'Long', steps: Array.from({ length: 7 }, (_, i) => ({ text: `Étape ${i}`, search: `q${i}` })) } })
    const steps = (await long.call('new', { ask: 'Trouve 3 hôtels' })).body.steps
    expect(steps).toHaveLength(5)
    expect(steps[4]).toMatchObject({ text: 'Comparer et conclure' })
  })
})

describe('V0.80 : la mission dans le Worker', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetBudgetCache() })
  it('les pages vues sont relevées dans les réponses de l’API, l’alarme mène les étapes', async () => {
    const sent: Array<{ model: string; tools?: unknown; container?: string }> = []
    const message = (content: unknown[], more: object = {}) => Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'x', content, stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 1 } }, ...more })
    const text = (o: object) => ({ type: 'text', text: JSON.stringify(o) })
    const api = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as (typeof sent)[number]
      sent.push(b)
      const web = sent.filter((x) => x.tools).length
      if (!b.tools) return message([text(sent.length === 1 ? PLAN : END)])
      if (web === 1) return message([{ type: 'web_search_tool_result', tool_use_id: 't', content: [{ type: 'web_search_result', url: 'https://ok.example/lac', title: 'Lac' }] }], { stop_reason: 'pause_turn', container: { id: 'c1', expires_at: '' } })
      return message([text(FOUND)])
    })
    vi.stubGlobal('fetch', api)
    let alarm: number | null = null
    const env: Record<string, unknown> = { TOKEN: 't', ANTHROPIC_KEY: 'k', DB: fakeD1() }
    const gate = new MailGate({ storage: { setAlarm: async (t: number) => { alarm = t } } }, env)
    env.MAILGATE = { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i?: RequestInit) => gate.fetch(new Request(u, i)) }) }
    const call = async (path: string, body?: object) => {
      const r: Response = await handle(new Request(`https://box.example/mission/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, api)
      expect(r.status).toBe(200)
      return r.json()
    }
    const m = await call('new', { ask: 'Trouve 3 hôtels' })
    expect(m.usd).toBeGreaterThan(0)
    await call('start', { id: m.id })
    expect(alarm).not.toBeNull()
    for (let i = 0; i < 6 && alarm !== null; i++) { alarm = null; await gate.alarm() }
    const [end] = (await call('list')).missions
    expect(end).toMatchObject({ state: 'done', sources: ['https://ok.example/lac'], result: { pick: 'Hôtel du Lac' } })
    expect(sent[2].container).toBe('c1')
    expect(sent.filter((x) => x.tools).every((x) => x.model.includes('haiku'))).toBe(true)
    // Le Worker refuse toujours sans jeton
    expect((await handle(new Request('https://box.example/mission/list'), env, api)).status).toBe(401)
  })
})
