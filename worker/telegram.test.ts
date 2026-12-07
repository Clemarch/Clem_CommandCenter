import { beforeEach, describe, expect, it } from 'vitest'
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
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}

let env: Record<string, unknown>
let sent: Array<{ chat_id: string; text: string }>
let calls: string[]
let header = ''

/** Faux Telegram + faux Groq. */
const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = String(input)
  calls.push(u.replace(/bot[^/]+/, 'bot***'))
  const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : {}
  if (u.endsWith('/getMe')) return Response.json({ ok: true, result: { username: 'cockpit_jarvis_bot' } })
  if (u.endsWith('/setWebhook')) { header = body.secret_token; return Response.json({ ok: true }) }
  if (u.endsWith('/sendMessage')) { sent.push(body); return Response.json({ ok: true }) }
  if (u.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'voice/file_1.oga' } })
  if (u.includes('/file/bot')) return new Response(new Uint8Array([1, 2, 3]))
  if (u.includes('audio/transcriptions')) return Response.json({ text: 'ajoute du pain aux courses' })
  return new Response('?', { status: 404 })
}

const call = (path: string, init: RequestInit = {}) => handle(new Request(`https://box.example${path}`, init), env, fakeFetch) as Promise<Response>
const tg = (message: object, secret = header) => call('/telegram', { method: 'POST', body: JSON.stringify({ update_id: 1, message: { chat: { id: 42 }, ...message } }), headers: { 'X-Telegram-Bot-Api-Secret-Token': secret } })
const inbox = async () => ((await (await call('/box/to-cockpit?format=json', { headers: { Authorization: 'Bearer k' } })).json()) as { entries: Array<{ text: string }> }).entries.map((e) => e.text)

beforeEach(() => {
  env = { TOKEN: 'k', DB: fakeD1(), TG_TOKEN: '123:abc', GROQ_KEY: 'g' }
  sent = []
  calls = []
  header = ''
})

describe('bot Telegram « Jarvis »', () => {
  it('se branche avec la clé, puis se lie à une seule conversation par code', async () => {
    expect((await call('/telegram/setup')).status).toBe(401)
    const setup = await (await call('/telegram/setup?key=k')).text()
    expect(setup).toMatch(/^ok · bot @cockpit_jarvis_bot branché\.\nDans Telegram, ouvre @cockpit_jarvis_bot et envoie : \/start \d{6}$/)
    expect(calls.some((c) => c.endsWith('/setWebhook'))).toBe(true)
    const code = setup.match(/\/start (\d{6})/)![1]
    // Sans le bon secret d'en-tête : refusé
    expect((await tg({ text: 'salut' }, 'faux')).status).toBe(401)
    // Pas encore liée : rien n'est déposé
    await tg({ text: 'ajoute du lait aux courses' })
    expect(await inbox()).toEqual([])
    await tg({ text: '/start 000000' })
    expect(sent.at(-1)!.text).toMatch(/code à 6 chiffres/)
    await tg({ text: `/start ${code}` })
    expect(sent.at(-1)!.text).toMatch(/^C'est relié ✓/)
    // Un autre chat reste ignoré
    await call('/telegram', { method: 'POST', body: JSON.stringify({ message: { chat: { id: 7 }, text: 'coucou' } }), headers: { 'X-Telegram-Bot-Api-Secret-Token': header } })
    expect(await inbox()).toEqual([])
  })

  it('dépose texte et vocaux pour Jarvis, répond à « j’ai quoi aujourd’hui ? »', async () => {
    const setup = await (await call('/telegram/setup?key=k')).text()
    await tg({ text: `/start ${setup.match(/\/start (\d{6})/)![1]}` })
    await tg({ text: 'appeler le plombier demain 18h' })
    expect(sent.at(-1)!.text).toMatch(/^Noté ✓/)
    await tg({ voice: { file_id: 'v1' } })
    expect(sent.at(-1)!.text).toMatch(/^🎙 « ajoute du pain aux courses »/)
    await tg({ photo: [{ file_id: 'p' }], caption: 'reçu du garage à payer avant le 15' })
    expect(await inbox()).toEqual(['Jarvis appeler le plombier demain 18h', 'Jarvis ajoute du pain aux courses', 'Jarvis note : reçu du garage à payer avant le 15'])
    // Question du jour : réponse immédiate depuis le résumé du widget
    await tg({ text: 'j’ai quoi aujourd’hui ?' })
    expect(sent.at(-1)!.text).toMatch(/pas encore le résumé/)
    await call('/box/widget?replace=1', { method: 'POST', body: JSON.stringify({ at: new Date().toISOString(), focus: [{ t: 'Impôts' }], next: [{ h: '08:30', t: 'Lentilles' }], late: 1, inbox: 2, alerts: [] }), headers: { Authorization: 'Bearer k' } })
    await tg({ text: "j'ai quoi aujourd'hui ?" })
    expect(sent.at(-1)!.text).toBe("À venir : 08:30 Lentilles\nFocus : Impôts\n1 en retard\n2 à trier dans l'Inbox")
    expect((await inbox()).length).toBe(3)
  })

  it('sans jeton Telegram : 503 ; le casier de liaison n’est pas lisible par /box', async () => {
    env.TG_TOKEN = undefined
    expect((await call('/telegram/setup?key=k')).status).toBe(503)
    expect((await call('/box/tg-chat', { headers: { Authorization: 'Bearer k' } })).status).toBe(404)
  })
})
