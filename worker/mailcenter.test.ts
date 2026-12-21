import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle, MailGate } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { actOn, diagnose, handleMail, keepSessions, olderMail, suggestRules, googleCallback, googleStart, mailAccounts, pollMail, probeMail, senderKey, unsubscribe } from './mailcenter.js'
// @ts-expect-error module JS autonome, sans types
import { attachmentData, attachmentsOf, classify, categoryOf, decodeFolder, parseMail, fetchParts, findFolder } from './mail.js'
import { fakeD1, fakeImap, PARCEL, PROMO } from './testkit'

const auth = { Authorization: 'Bearer k' }
const NEWS = (n: number) => [`From: Zara <newsletter@zara.com>`, `Subject: Nouveautés ${n}`, 'List-Unsubscribe: <https://zara.com/unsub?x=1>, <mailto:u@zara.com>', 'Content-Type: text/plain', '', 'La collection.', ''].join('\r\n')

async function setup(extra: Record<string, unknown> = {}) {
  const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@icloud.example', IMAP_PASS: 'secret', ...extra }
  const mails = { 11: PARCEL, 12: PROMO, 13: NEWS(1), 14: NEWS(2) }
  await pollMail(env, () => fakeImap(mails, []), new Date(2026, 11, 12, 9))
  const call = (path: string, init: RequestInit = {}) => handle(new Request(`https://w.dev${path}`, { ...init, headers: auth }), env) as Promise<Response>
  return { env, mails, call }
}

describe('V0.31 : centre e-mails', () => {
  it('lit une réponse FETCH à plusieurs sections et les noms de dossiers', () => {
    const r = '* 1 FETCH (UID 9 FLAGS (\\Seen) BODY[HEADER.FIELDS (FROM)] {9}\r\nFrom: a\r\n BODY[TEXT]<0> {5}\r\nhello)'
    expect(fetchParts(r)).toEqual({ uid: 9, seen: true, header: 'From: a\r\n', text: 'hello', full: '' })
    expect(fetchParts('* 1 FETCH (UID 3 BODY[TEXT]<0> "" BODY[HEADER.FIELDS (FROM)] NIL)')).toMatchObject({ uid: 3, seen: false, text: '' })
    expect(decodeFolder('&AMk-l&AOk-ments supprim&AOk-s')).toBe('Éléments supprimés')
    expect(findFolder([{ name: 'INBOX.Trash', label: 'INBOX.Trash' }], 'trash')).toMatchObject({ name: 'INBOX.Trash' })
    expect(findFolder([{ name: '[Gmail]/Tous les messages', label: '[Gmail]/Tous les messages', use: 'all' }], 'archive')).toMatchObject({ use: 'all' })
    expect(senderKey('Zara <newsletter@zara.com>')).toBe('zara.com')
    expect(senderKey('Léa <Lea@Example.fr>')).toBe('lea@example.fr')
  })

  it('liste par vue, compteurs, gros expéditeurs et lien de désabonnement', async () => {
    // Les compteurs « 7 j » dépendent de la date du jour : on la fixe au lendemain de la relève
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 13, 9))
    try { await views() } finally { vi.useRealTimers() }
  })
  async function views() {
    const { call } = await setup()
    const todo = await (await call('/mail/list')).json()
    expect(todo.counts).toMatchObject({ todo: 0, important: 1, aside: 3 })
    expect(todo.senders).toEqual([{ sender: 'zara.com', name: 'Zara <newsletter@zara.com>', n: 2, unsub: 'https://zara.com/unsub?x=1', id: expect.any(String) }])
    expect(todo.week.received).toBe(4)
    const aside = await (await call('/mail/list?view=aside')).json()
    expect(aside.messages).toHaveLength(3)
  }

  it('corbeille, archive et dossier : dans la boîte, par lot, avec MOVE ou COPY + suppression', async () => {
    const { env } = await setup()
    const ids = (await (await handle(new Request('https://w.dev/mail/list?view=aside', { headers: auth }), env)).json()).messages.map((m: { id: string }) => m.id)
    const log: string[] = []
    const r = await actOn(env, ids.slice(0, 2), 'trash', undefined, () => fakeImap({}, log))
    expect({ done: [...r.done].sort(), failed: r.failed }).toEqual({ done: ids.slice(0, 2).sort(), failed: [] })
    expect(log).toContain('c3 SELECT INBOX')
    expect(log.some((l) => /UID MOVE \d+,\d+ "Deleted Messages"/.test(l))).toBe(true)
    // Sans MOVE : copie, marque supprimé, efface seulement ces messages (UIDPLUS)
    const log2: string[] = []
    await actOn(env, [ids[2]], 'archive', undefined, () => fakeImap({}, log2, false, { move: false }))
    expect(log2.filter((l) => /UID (COPY|STORE|EXPUNGE)/.test(l)).map((l) => l.replace(/^\S+ /, '').replace(/ \d+/, ' N'))).toEqual(['UID COPY N "Archive"', 'UID STORE N +FLAGS.SILENT (\\Deleted)', 'UID EXPUNGE N'])
    // Pas d'archive dans la boîte : le dossier « Archives » est créé
    const log3: string[] = []
    await handle(new Request('https://w.dev/mail/act', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [ids[0]], action: 'restore' }) }), env)
    await actOn(env, [ids[0]], 'archive', undefined, () => fakeImap({}, log3, false, { folders: ['* LIST (\\HasNoChildren) "/" "INBOX"'] }))
    expect(log3.some((l) => /CREATE "Archives"/.test(l))).toBe(true)
    const done = await (await handle(new Request('https://w.dev/mail/list?view=done', { headers: auth }), env)).json()
    expect(done.messages.map((m: { state: string }) => m.state).sort()).toEqual(['archived', 'archived', 'trashed'])
  })

  it('corbeille introuvable : erreur claire, rien n’est effacé', async () => {
    const { env } = await setup()
    const [first] = (await (await handle(new Request('https://w.dev/mail/list?view=aside', { headers: auth }), env)).json()).messages
    const log: string[] = []
    const r = await actOn(env, [first.id], 'trash', undefined, () => fakeImap({}, log, false, { folders: ['* LIST (\\HasNoChildren) "/" "INBOX"'] }))
    expect(r.failed[0].error).toMatch(/Corbeille introuvable/)
    expect(log.join('\n')).not.toMatch(/STORE|EXPUNGE|MOVE/)
  })

  it('analyser à la demande : le message entier part vers Jarvis', async () => {
    const { env, mails } = await setup({})
    const [promo] = (await (await handle(new Request('https://w.dev/mail/list?view=aside', { headers: auth }), env)).json()).messages.filter((m: { subject: string }) => m.subject === '-50% ce week-end')
    const r = await actOn(env, [promo.id], 'analyse', undefined, () => fakeImap(mails, []))
    expect(r.done).toEqual([promo.id])
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: auth }), env)).json()
    expect(box.entries.at(-1).text).toMatch(/Objet : -50% ce week-end/)
  })

  it('lire un message, ménage par expéditeur avec règle, dossiers sans les spéciaux', async () => {
    const { env, mails, call } = await setup()
    const list = (await (await call('/mail/list?view=all')).json()).messages
    const parcel = list.find((m: { subject: string }) => m.subject === 'Votre colis vous attend')
    const read = await handle(new Request('https://w.dev/mail/read', { method: 'POST', headers: auth, body: JSON.stringify({ id: parcel.id }) }), env, undefined)
    expect(read.status).toBe(422) // pas de vrai serveur dans ce test : erreur propre, pas de plantage
    const r = await actOn(env, list.filter((m: { sender: string }) => m.sender === 'zara.com').map((m: { id: string }) => m.id), 'trash', undefined, () => fakeImap(mails, []))
    expect(r.done).toHaveLength(2)
    const rules = await (await call('/mail/rules')).json()
    expect(rules).toEqual({ important: [], aside: [], ignore: [] })
    const bad = await call('/mail/act', { method: 'POST', body: JSON.stringify({ ids: [], action: 'détruire' }) })
    expect(bad.status).toBe(400)
  })

  it('connexion Google : lien avec état à usage unique, échange du code, compte relevé en XOAUTH2', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }
    await expect(googleStart({ TOKEN: 'k', DB: fakeD1() }, 'https://w.dev')).rejects.toThrow(/GOOGLE_CLIENT_ID/)
    const link = new URL(await googleStart(env, 'https://w.dev', 'b0076@essec.edu'))
    expect(link.searchParams.get('redirect_uri')).toBe('https://w.dev/oauth/google/callback')
    expect(link.searchParams.get('scope')).toContain('https://mail.google.com/')
    expect(link.searchParams.get('access_type')).toBe('offline')
    expect(link.searchParams.get('login_hint')).toBe('b0076@essec.edu')
    const state = link.searchParams.get('state')!
    const idToken = `x.${btoa(JSON.stringify({ email: 'b0076@essec.edu' }))}.y`
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => {
      const p = new URLSearchParams(String(init.body))
      if (p.get('grant_type') === 'authorization_code') return new Response(JSON.stringify({ refresh_token: 'r-tok', id_token: idToken }))
      return new Response(JSON.stringify({ access_token: 'a-tok' }))
    })
    const bad = await googleCallback(env, new URL('https://w.dev/oauth/google/callback?state=faux&code=c'), fetchImpl)
    expect(bad.status).toBe(400)
    const ok = await googleCallback(env, new URL(`https://w.dev/oauth/google/callback?state=${state}&code=c`), fetchImpl)
    expect(ok.status).toBe(200)
    expect(await ok.text()).toContain('b0076@essec.edu')
    // L'état ne sert qu'une fois
    expect((await googleCallback(env, new URL(`https://w.dev/oauth/google/callback?state=${state}&code=c`), fetchImpl)).status).toBe(400)
    const accounts = await mailAccounts(env, fetchImpl)
    expect(accounts.map((a: { key: string; label: string; host: string }) => [a.key, a.label, a.host])).toEqual([['g:b0076@essec.edu', 'ESSEC', 'imap.gmail.com']])
    const log: string[] = []
    const r = await pollMail(env, () => fakeImap({ 11: PARCEL }, log), new Date(2026, 11, 12, 9), fetchImpl)
    expect(r).toMatchObject({ configured: true, read: 1, kept: 1 })
    expect(log.some((l) => /AUTHENTICATE XOAUTH2 \*\*\*/.test(l))).toBe(true)
    // Le jeton n'apparaît jamais dans l'état renvoyé
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st.boxes[0]).toMatchObject({ box: 'ESSEC', google: true })
    expect(JSON.stringify(st)).not.toMatch(/r-tok|a-tok/)
  })

  it('le retour Google est public mais ne sert à rien sans état valide', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }
    const r = await handle(new Request('https://w.dev/oauth/google/callback?state=x&code=y'), env)
    expect(r.status).toBe(400)
    expect(await r.text()).toContain('Lien expiré')
  })

  it('V0.31.1 : état de chaque boîte en direct, et d’où vient la panne (toi, le service, un réglage)', async () => {
    expect(diagnose('a1 NO [AUTHENTICATIONFAILED] Invalid credentials')).toBe('auth')
    expect(diagnose('Google refuse la connexion (invalid_grant) : reconnecte')).toBe('auth')
    expect(diagnose('Google injoignable (erreur 503) : nouvel essai automatique')).toBe('service')
    expect(diagnose('Pas de réponse du serveur en 12 s')).toBe('service')
    expect(diagnose('Serveur inconnu : ajoute le secret IMAP_HOST_2')).toBe('config')
    const { env, mails, call } = await setup()
    let st = await (await call('/mail/status')).json()
    expect(st.boxes[0]).toMatchObject({ state: 'ok', okAt: expect.any(String) })
    await probeMail(env, () => fakeImap(mails, [], true), new Date(2026, 11, 13, 9))
    st = await (await call('/mail/status')).json()
    expect(st.boxes[0]).toMatchObject({ state: 'auth', since: new Date(2026, 11, 13, 9).toISOString() })
    expect(st.boxes[0].error).not.toContain('secret')
    await probeMail(env, () => fakeImap(mails, [], true), new Date(2026, 11, 13, 10))
    expect((await (await call('/mail/status')).json()).boxes[0].since).toBe(new Date(2026, 11, 13, 9).toISOString())
    const log: string[] = []
    await probeMail(env, () => fakeImap(mails, log), new Date(2026, 11, 13, 11), fetch, true)
    st = await (await call('/mail/status')).json()
    expect(st.boxes[0]).toMatchObject({ state: 'ok', okAt: new Date(2026, 11, 13, 11).toISOString() })
    expect(st.boxes[0].error).toBeUndefined()
    expect(log.some((l) => /FETCH|EXAMINE/.test(l))).toBe(false)
  })

  it('V0.31.1 : pièces jointes listées à la lecture, et lues une à une pour être rangées', async () => {
    const pdf = Buffer.from('%PDF-1.4 billet').toString('base64')
    const TICKET = ['From: SNCF <billets@sncf.example>', 'Subject: Vos billets', 'Content-Type: multipart/mixed; boundary="z"', '', '--z', 'Content-Type: text/plain; charset=utf-8', '', 'Bon voyage', '--z', 'Content-Type: image/png; name="logo.png"', 'Content-Disposition: inline; filename="logo.png"', 'Content-Transfer-Encoding: base64', '', 'iVBORw0KGgo=', '--z', 'Content-Type: application/pdf; name="=?UTF-8?Q?billet_Paris-Lyon.pdf?="', 'Content-Disposition: attachment; filename="=?UTF-8?Q?billet_Paris-Lyon.pdf?="', 'Content-Transfer-Encoding: base64', '', pdf, '--z--', ''].join('\r\n')
    expect(attachmentsOf(TICKET)).toEqual([{ index: 0, name: 'billet Paris-Lyon.pdf', type: 'application/pdf', size: expect.any(Number) }])
    expect(new TextDecoder().decode(attachmentData(TICKET, 0).bytes)).toBe('%PDF-1.4 billet')
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@laposte.example', IMAP_PASS: 'secret' }
    const mails = { 21: TICKET }
    await pollMail(env, () => fakeImap(mails, []), new Date(2026, 11, 12, 9))
    const reply = (b: string, status = 200, type = 'text/plain') => new Response(b, { status, headers: { 'Content-Type': type } })
    const call = (path: string, body: unknown) => handleMail(new Request(`https://w.dev${path}`, { method: 'POST', body: JSON.stringify(body) }), env, path, new URL(`https://w.dev${path}`), reply, fetch, () => fakeImap(mails, [])) as Promise<Response>
    const list = await (await handleMail(new Request('https://w.dev/mail/list?view=all'), env, '/mail/list', new URL('https://w.dev/mail/list?view=all'), reply)).json()
    const id = list.messages[0].id
    const read = await (await call('/mail/read', { id })).json()
    expect(read.attachments).toHaveLength(1)
    const file = await (await call('/mail/attachment', { id, index: 0 })).json()
    expect(file).toMatchObject({ name: 'billet Paris-Lyon.pdf', type: 'application/pdf' })
    expect(Buffer.from(file.data, 'base64').toString()).toBe('%PDF-1.4 billet')
    expect((await call('/mail/attachment', { id, index: 3 })).status).toBe(422)
  })

  it('V0.31.2 : une promo reste « à lire » même si elle parle de rendez-vous ; un vrai colis reste à traiter', () => {
    const promo = parseMail(['From: Veepee <news@veepee.example>', 'Subject: Clément, votre rendez-vous avec Eminence, Mille…', 'List-Unsubscribe: <https://v.example/u>', 'Content-Type: text/plain', '', 'Jusqu’à -70% sur la collection. Livraison offerte dès 2 commandes.', ''].join('\r\n'))
    expect(classify(promo)).toBe('aside')
    expect(categoryOf(promo)).toBe('newsletter')
    expect(classify(parseMail(PARCEL))).toBe('jarvis')
    expect(parseMail(['From: a@b.c', 'Subject: x', 'Content-Type: text/html', '', '<p>Jusqu&rsquo;&agrave; &zwnj;&zwnj;-70%\u200b</p>', ''].join('\r\n')).text).toBe('Jusqu’à -70%')
  })

  it('V0.31.2 : reclasser apprend (consignes + corrections jointes aux analyses), suggère des règles, « Indésirable » va dans le dossier Junk', async () => {
    const { env, mails, call } = await setup({ IMAP_PASS: 'secret' })
    const all = (await (await call('/mail/list?view=all')).json()).messages as Array<{ id: string; subject: string; sender: string }>
    const parcel = all.find((m) => m.subject === 'Votre colis vous attend')!
    const news = all.filter((m) => m.sender === 'zara.com')
    // Le colis reclassé « à lire » : leçon gardée ; deux Zara reclassées → règle « À lire » suggérée
    await actOn(env, [parcel.id], 'toRead', undefined, () => fakeImap(mails, []))
    await actOn(env, news.map((m) => m.id), 'toRead', undefined, () => fakeImap(mails, []))
    expect((await (await call('/mail/list?view=aside')).json()).messages.some((m: { id: string }) => m.id === parcel.id)).toBe(true)
    const sugg = await suggestRules(env.DB)
    expect(sugg).toContainEqual(expect.objectContaining({ sender: 'zara.com', kind: 'aside', n: 2 }))
    await handle(new Request('https://w.dev/mail/guide', { method: 'POST', headers: auth, body: JSON.stringify({ text: 'Les mails de l’ESSEC sur les cours deviennent des tâches.' }) }), env)
    const guide = await (await call('/mail/guide')).json()
    expect(guide.lessons).toHaveLength(3)
    // Analyse : consignes et corrections partent avec le message
    await actOn(env, [parcel.id], 'analyse', undefined, () => fakeImap(mails, []))
    const box = await (await call('/box/to-cockpit?format=json')).json()
    const last = box.entries.at(-1).text as string
    expect(last).toContain('Mes consignes pour mes e-mails : Les mails de l’ESSEC')
    expect(last).toContain('→ à lire, rien à faire')
    // Indésirable : déplacé dans le dossier Junk de la boîte
    const log: string[] = []
    const promo = all.find((m) => m.subject === '-50% ce week-end')!
    const r = await actOn(env, [promo.id], 'spam', undefined, () => fakeImap(mails, log, false, { move: true, folders: ['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren \\Junk) "/" "Junk"'] }))
    expect(r.done).toEqual([promo.id])
    expect(log.some((l) => /MOVE .*Junk/.test(l))).toBe(true)
    // V0.34 : un indésirable n'est pas « archivé » : il a sa propre liste
    expect((await (await call('/mail/list?view=spam')).json()).messages[0]).toMatchObject({ id: promo.id, state: 'spam' })
    const done = await (await call('/mail/list?view=done')).json()
    expect(done.messages.some((m: { id: string }) => m.id === promo.id)).toBe(false)
    expect(done.counts).toMatchObject({ spam: 1, done: 0 })
  })

  it('V0.31.2 : billet publié par un lien privé, servi en PDF, puis retiré', async () => {
    const pdf = Buffer.from('%PDF-1.4 bus').toString('base64')
    const BUS = ['From: FlixBus <noreply@flixbus.example>', 'Subject: Votre reservation Paris - Lille', 'Content-Type: multipart/mixed; boundary="z"', '', '--z', 'Content-Type: text/plain', '', 'Depart samedi 19/12 a 08:15, gare de Bercy.', '--z', 'Content-Type: application/pdf; name="ticket.pdf"', 'Content-Disposition: attachment; filename="ticket.pdf"', 'Content-Transfer-Encoding: base64', '', pdf, '--z--', ''].join('\r\n')
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@laposte.example', IMAP_PASS: 'secret' }
    const mails = { 31: BUS }
    await pollMail(env, () => fakeImap(mails, []), new Date(2026, 11, 12, 9))
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: auth }), env)).json()
    expect(box.entries[0].text).toMatch(/\[cockpit-mail \S+ 0:application%2Fpdf:ticket\.pdf\]/)
    const reply = (b: string, status = 200, type = 'text/plain') => new Response(b, { status, headers: { 'Content-Type': type } })
    const id = box.entries[0].text.match(/\[cockpit-mail (\S+) /)[1]
    const file = await (await handleMail(new Request('https://w.dev/mail/attachment', { method: 'POST', body: JSON.stringify({ id, index: 0, publish: true }) }), env, '/mail/attachment', new URL('https://w.dev/mail/attachment'), reply, fetch, () => fakeImap(mails, []))).json()
    expect(file.url).toMatch(/^https:\/\/w\.dev\/f\/[A-Za-z0-9]{24}$/)
    const pub = await handle(new Request(file.url), env)
    expect(pub.headers.get('Content-Type')).toBe('application/pdf')
    expect(Buffer.from(await pub.arrayBuffer()).toString()).toBe('%PDF-1.4 bus')
    const fid = file.url.split('/f/')[1]
    await handle(new Request(`https://w.dev/files/${fid}/delete`, { method: 'POST', headers: auth }), env)
    expect((await handle(new Request(file.url), env)).status).toBe(404)
  })
})

describe('V0.32 : boîte filtrée, lots plus anciens, désabonnement en un geste, raison du tri', () => {
  it('dit pourquoi un message est rangé là, et filtre les compteurs par boîte', async () => {
    const { call } = await setup()
    const all = await (await call('/mail/list?view=all')).json()
    const zara = all.messages.find((m: { sender: string }) => m.sender === 'zara.com')
    expect(zara.why).toMatch(/newsletter|promo/i)
    const parcel = all.messages.find((m: { kind: string }) => m.kind === 'jarvis')
    expect(parcel.why).toMatch(/Mot d’action/)
    expect(all.open).toEqual({ imap: 4 })
    const none = await (await call('/mail/list?view=aside&acc=autre')).json()
    expect(none.counts).toMatchObject({ aside: 0, important: 0 })
    expect(none.messages).toHaveLength(0)
  })

  it('tout est traité : récupère les 30 suivants plus anciens, sans IA, puis s’arrête', async () => {
    const { env, mails } = await setup()
    const old = { 5: NEWS(5), 6: PARCEL.replace(/Subject: [^\r]+/, 'Subject: Votre colis 6 est disponible') }
    const r = await olderMail(env, '', () => fakeImap({ ...old, ...mails }, []), new Date(2026, 11, 12, 10))
    expect(r).toMatchObject({ added: 2, more: false })
    const todo = await (await handle(new Request('https://w.dev/mail/list?view=todo', { headers: auth }), env)).json()
    // Pas d'analyse automatique : le colis attend ta décision dans « À traiter »
    expect(todo.messages.some((m: { subject: string; state: string }) => /colis 6/.test(m.subject) && m.state === 'new')).toBe(true)
    const again = await olderMail(env, '', () => fakeImap({ ...old, ...mails }, []))
    expect(again).toMatchObject({ added: 0, more: false })
  })

  it('désabonnement : POST direct si l’expéditeur l’accepte, sinon sa page', async () => {
    const ONE = (n: number) => NEWS(n).replace('List-Unsubscribe:', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\nList-Unsubscribe:')
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@icloud.example', IMAP_PASS: 'secret' }
    await pollMail(env, () => fakeImap({ 21: ONE(1), 22: NEWS(2).replace(/zara/g, 'mango') }, []), new Date(2026, 11, 12, 9))
    const list = await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()
    const zara = list.messages.find((m: { sender: string }) => m.sender === 'zara.com')
    const mango = list.messages.find((m: { sender: string }) => m.sender === 'mango.com')
    expect(zara.oneClick).toBe(true)
    const posts: Array<{ url: string; body: string }> = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => { posts.push({ url, body: String(init.body) }); return new Response('ok') })
    expect(await unsubscribe(env, zara.id, fetchImpl)).toMatchObject({ ok: true, oneClick: true })
    expect(posts).toEqual([{ url: 'https://zara.com/unsub?x=1', body: 'List-Unsubscribe=One-Click' }])
    expect(await unsubscribe(env, mango.id, fetchImpl)).toEqual({ ok: false, oneClick: false, url: 'https://mango.com/unsub?x=1' })
    expect(posts).toHaveLength(1)
  })
})

describe('V0.34.1 : ne jamais faire bloquer un compte', () => {
  it('après un refus, plus aucune connexion avec le même mot de passe ; reprise si le secret change, essai forcé ou pause', async () => {
    const { env, mails, call } = await setup()
    const tries: string[] = []
    const refuse = () => fakeImap(mails, tries, true)
    await probeMail(env, refuse, new Date(2026, 11, 13, 9))
    expect(tries.filter((l) => /LOGIN/.test(l))).toHaveLength(1)
    // Relève et vérifications suivantes : rien n'est tenté (La Poste bloque le compte après des refus répétés)
    await probeMail(env, refuse, new Date(2026, 11, 13, 9, 1))
    await pollMail(env, refuse, new Date(2026, 11, 13, 9, 15))
    expect(tries.filter((l) => /LOGIN/.test(l))).toHaveLength(1)
    let st = await (await call('/mail/status')).json()
    // V0.43 : un seul nouvel essai automatique, 6 h plus tard
    expect(st.boxes[0]).toMatchObject({ state: 'auth', checkedAt: new Date(2026, 11, 13, 9).toISOString(), retryAt: new Date(2026, 11, 13, 15).toISOString() })
    // « Réessayer » : un essai, à la demande
    await probeMail(env, refuse, new Date(2026, 11, 13, 10), fetch, true)
    expect(tries.filter((l) => /LOGIN/.test(l))).toHaveLength(2)
    // Nouveau secret : reprise automatique
    const ok: string[] = []
    env.IMAP_PASS = 'nouveau'
    await probeMail(env, () => fakeImap(mails, ok), new Date(2026, 11, 13, 11))
    expect(ok.some((l) => /LOGIN/.test(l))).toBe(true)
    expect((await (await call('/mail/status')).json()).boxes[0]).toMatchObject({ state: 'ok' })
    // Pause : plus aucune connexion, même forcée, jusqu'à la reprise
    await call('/mail/pause', { method: 'POST', body: JSON.stringify({ acc: 'imap', paused: true }) })
    const paused: string[] = []
    await probeMail(env, () => fakeImap(mails, paused), new Date(2026, 11, 13, 12), fetch, true)
    await pollMail(env, () => fakeImap(mails, paused), new Date(2026, 11, 13, 12, 15))
    expect(paused).toHaveLength(0)
    st = await (await call('/mail/status')).json()
    expect(st.boxes[0]).toMatchObject({ state: 'paused', paused: true })
    await call('/mail/pause', { method: 'POST', body: JSON.stringify({ acc: 'imap', paused: false }) })
    await probeMail(env, () => fakeImap(mails, paused), new Date(2026, 11, 13, 13))
    expect(paused.some((l) => /LOGIN/.test(l))).toBe(true)
  })
})

describe('V0.35 : le moins de connexions possible', () => {
  it('une vérification au plus toutes les 10 min ; La Poste relevée une fois par heure en automatique', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_USER: 'moi@laposte.net', IMAP_PASS: 'secret' }
    const log: string[] = []
    const imap = () => fakeImap({ 11: PARCEL }, log)
    await pollMail(env, imap, new Date(2026, 11, 13, 9))
    const logins = () => log.filter((l) => /LOGIN/.test(l)).length
    const n = logins()
    await probeMail(env, imap, new Date(2026, 11, 13, 9, 5))
    expect(logins()).toBe(n)
    await probeMail(env, imap, new Date(2026, 11, 13, 9, 5), fetch, true)
    expect(logins()).toBe(n + 1)
    await pollMail(env, imap, new Date(2026, 11, 13, 9, 30), fetch, true)
    expect(logins()).toBe(n + 1)
    // V0.44.2 : La Poste relevée toutes les 2 h en automatique
    await pollMail(env, imap, new Date(2026, 11, 13, 10, 0), fetch, true)
    expect(logins()).toBe(n + 1)
    await pollMail(env, imap, new Date(2026, 11, 13, 11, 0), fetch, true)
    expect(logins()).toBeGreaterThan(n + 1)
  })
})

describe('V0.35 : e-mails en attente de réponse', () => {
  it('« J’attends une réponse » : sort des onglets ; la réponse clôt l’attente ; sans réponse, il revient avec l’idée de relancer', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@icloud.example', IMAP_PASS: 'secret' }
    const LEA = (n: number) => [`From: Léa <lea@essec.edu>`, `Subject: Projet ${n}`, 'Content-Type: text/plain', '', 'On se voit mardi ?', ''].join('\r\n')
    const mails: Record<number, string> = { 11: LEA(1) }
    await pollMail(env, () => fakeImap(mails, []), new Date(2026, 11, 13, 9))
    const list = async (view: string) => (await (await handle(new Request(`https://w.dev/mail/list?view=${view}`, { headers: auth }), env)).json())
    const id = (await list('all')).messages[0].id
    const until = new Date(Date.now() + 3 * 864e5).toISOString()
    expect((await actOn(env, [id], 'wait', until, () => fakeImap(mails, []))).done).toEqual([id])
    expect((await list('waiting')).messages[0]).toMatchObject({ id, state: 'waiting', until })
    // Léa répond : l'attente est close, sa réponse arrive À traiter avec la raison
    mails[12] = LEA(2)
    await pollMail(env, () => fakeImap(mails, []), new Date(2026, 11, 13, 10))
    expect((await list('waiting')).messages).toHaveLength(0)
    // (analysée par Jarvis tout de suite, comme tout message à traiter quand l'analyse auto est active)
    const reply = (await list('all')).messages.find((m: { subject: string }) => m.subject === 'Projet 2')
    expect(reply.why).toBe('Réponse à un e-mail que tu attendais')
    // Sans réponse à la date : retour À traiter, « relance »
    await actOn(env, [reply.id], 'wait', until, () => fakeImap(mails, []))
    await env.DB.prepare('UPDATE mail_msgs SET until = ? WHERE id = ?').bind('2020-01-01T00:00:00.000Z', reply.id).run()
    expect((await list('todo')).messages.find((m: { id: string }) => m.id === reply.id).why).toMatch(/relance/)
  })
})

describe('V0.34 : e-mails fiables', () => {
  it('fiche expéditeur : ses messages toutes vues confondues, puis Spam pour tous', async () => {
    const { env, mails, call } = await setup()
    const zara = await (await call('/mail/list?sender=zara.com&limit=30')).json()
    expect(zara.messages).toHaveLength(2)
    expect(zara.messages.every((m: { sender: string }) => m.sender === 'zara.com')).toBe(true)
    const log: string[] = []
    const r = await handleMail(new Request('https://w.dev/mail/sender', { method: 'POST', headers: auth, body: JSON.stringify({ sender: 'zara.com', action: 'spam', rule: 'ignore' }) }), env, '/mail/sender', new URL('https://w.dev/mail/sender'),
      (b: string, s = 200) => new Response(b, { status: s }), fetch, () => fakeImap(mails, log, false, { move: true, folders: ['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren \\Junk) "/" "Junk"'] }))
    expect((await r.json()).done).toHaveLength(2)
    expect((await (await call('/mail/list?view=spam')).json()).counts.spam).toBe(2)
    expect((await (await call('/mail/rules')).json()).ignore).toContain('zara.com')
  })

  it('créer une tâche : la consigne remplace « trie cet e-mail » dans ce que Jarvis reçoit', async () => {
    const { env, mails, call } = await setup()
    const parcel = (await (await call('/mail/list?view=all')).json()).messages.find((m: { subject: string }) => m.subject === 'Votre colis vous attend')
    await actOn(env, [parcel.id], 'analyse', 'crée une tâche à partir de cet e-mail : retirer avant samedi $1', () => fakeImap(mails, []))
    const box = await (await call('/box/to-cockpit?format=json')).json()
    const text = box.entries.at(-1).text as string
    expect(text.split('\n')[0]).toBe('Jarvis crée une tâche à partir de cet e-mail : retirer avant samedi 1')
    expect(text).toContain('Objet : Votre colis vous attend')
  })

  it('désabonnement par adresse (mailto) : rendu tel quel, jamais de POST', async () => {
    const MAILTO = NEWS(1).replace('<https://zara.com/unsub?x=1>, ', '')
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@icloud.example', IMAP_PASS: 'secret' }
    await pollMail(env, () => fakeImap({ 31: MAILTO }, []), new Date(2026, 11, 12, 9))
    const [m] = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    expect(m.unsub).toBe('mailto:u@zara.com')
    const fetchImpl = vi.fn()
    expect(await unsubscribe(env, m.id, fetchImpl)).toEqual({ ok: false, oneClick: false, url: 'mailto:u@zara.com' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('V0.33 : reporter un e-mail', () => {
  it('le message sort des onglets, attend dans « Reportés », puis revient tout seul à sa date', async () => {
    const { env } = await setup()
    const list = async (view: string) => (await (await handle(new Request(`https://w.dev/mail/list?view=${view}`, { headers: auth }), env)).json())
    const id = (await list('aside')).messages[0].id
    const until = new Date(Date.now() + 3600_000).toISOString()
    const r = await (await handle(new Request('https://w.dev/mail/act', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [id], action: 'snooze', until }) }), env)).json()
    expect(r.done).toEqual([id])
    expect((await list('aside')).messages.some((m: { id: string }) => m.id === id)).toBe(false)
    const later = await list('later')
    expect(later.messages[0]).toMatchObject({ id, state: 'snoozed', until })
    // Date passée : il revient dans À lire
    await env.DB.prepare('UPDATE mail_msgs SET until = ? WHERE id = ?').bind('2020-01-01T00:00:00.000Z', id).run()
    expect((await list('aside')).messages.some((m: { id: string }) => m.id === id)).toBe(true)
    const bad = await actOn(env, [id], 'snooze', '2020-01-01T00:00:00Z', () => fakeImap({}, []))
    expect(bad.failed[0].error).toBe('Date de retour invalide')
  })
})

describe('V0.43 : La Poste ne bloque plus le compte', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m)
  const laposte = () => ({ TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.laposte.net', IMAP_USER: 'moi@laposte.net', IMAP_PASS: 'secret' })
  const logins = (log: string[]) => log.filter((l) => /LOGIN/.test(l)).length

  it('« NO Invalid login » est un refus (plus une « panne ») ; La Poste : plus aucun essai seul (V0.44.2)', async () => {
    expect(diagnose('IMAP : NO Invalid connexion refusée')).toBe('auth')
    const env = laposte()
    const log: string[] = []
    const refuse = () => fakeImap({ 11: PARCEL }, log, true, { refusal: 'Invalid login or password' })
    const r = await pollMail(env, refuse, at(9), fetch, true)
    expect(r.error).toMatch(/connexion refusée par le serveur \(NO Invalid login or password\)/)
    const st = await mailAccounts(env, fetch, false, at(9, 5))
    expect(st[0].blocked).toBeTruthy()
    // Relèves automatiques, vérifications de l'écran E-mails, bouton Relever : plus rien, même des jours après
    for (const h of [9.25, 10, 12, 15, 20]) {
      await pollMail(env, refuse, at(Math.floor(h), (h % 1) * 60), fetch, true)
      await pollMail(env, refuse, at(Math.floor(h), (h % 1) * 60))
      await probeMail(env, refuse, at(Math.floor(h), (h % 1) * 60))
    }
    await pollMail(env, refuse, new Date(2026, 11, 25, 9), fetch, true)
    expect(logins(log)).toBe(1)
    // « Réessayer » : refusé moins d'une heure après le refus, permis ensuite (un essai)
    await probeMail(env, refuse, at(9, 30), fetch, true)
    expect(logins(log)).toBe(1)
    await probeMail(env, refuse, at(10, 1), fetch, true)
    expect(logins(log)).toBe(2)
    await probeMail(env, refuse, at(10, 30), fetch, true)
    expect(logins(log)).toBe(2)
    const ok: string[] = []
    env.IMAP_PASS = 'nouveau'
    await pollMail(env, () => fakeImap({ 11: PARCEL }, ok), new Date(2026, 11, 25, 9, 15), fetch, true)
    expect(logins(ok)).toBe(1)
  })

  it('une panne espace les essais : 15 min, 30 min, 1 h…', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi@icloud.example', IMAP_PASS: 'secret' }
    let tries = 0
    const down = () => { tries++; return { readable: new ReadableStream({ start(c) { c.close() } }), writable: new WritableStream(), close() {} } }
    await pollMail(env, down, at(9), fetch, true)
    expect(tries).toBe(1)
    await pollMail(env, down, at(9, 10), fetch, true)
    expect(tries).toBe(1)
    await pollMail(env, down, at(9, 15), fetch, true)
    expect(tries).toBe(2)
    await pollMail(env, down, at(9, 30), fetch, true)
    expect(tries).toBe(2)
    await pollMail(env, down, at(9, 45), fetch, true)
    expect(tries).toBe(3)
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st.boxes[0]).toMatchObject({ state: 'service', retryAt: at(10, 45).toISOString() })
  })

  it('une seule connexion par relève, un message relu sans se reconnecter, plafond de 3 connexions par 10 min', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at(9, 1))
    try { await budget() } finally { vi.useRealTimers() }
  })
  async function budget() {
    const env = laposte()
    const log: string[] = []
    const mails = { 11: PARCEL, 12: PROMO, 13: NEWS(1), 14: NEWS(2) }
    const imap = () => fakeImap(mails, log)
    // Relève + analyse du colis par Jarvis (message entier) : une connexion
    await pollMail(env, imap, at(9))
    expect(logins(log)).toBe(1)
    const list = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    const id = (s: string) => list.find((m: { subject: string }) => m.subject.includes(s)).id
    const read = (x: string) => handle(new Request('https://w.dev/mail/read', { method: 'POST', headers: auth, body: JSON.stringify({ id: x }) }), env, fetch, imap) as Promise<Response>
    // Le colis a déjà été lu en entier pour Jarvis : l'ouvrir ne reconnecte pas
    expect((await read(id('colis'))).status).toBe(200)
    expect(logins(log)).toBe(1)
    // Les autres : une connexion la première fois, aucune ensuite
    expect((await read(id('s 1'))).status).toBe(200)
    expect((await read(id('s 1'))).status).toBe(200)
    expect(logins(log)).toBe(2)
    expect((await read(id('s 2'))).status).toBe(200)
    expect(logins(log)).toBe(3)
    // Quatrième connexion en 10 minutes : refusée par le Cockpit lui-même, sans rien tenter
    expect((await read(id('-50%'))).status).toBe(422)
    expect(logins(log)).toBe(3)
    const r = await actOn(env, [id('s 1')], 'archive', undefined, imap, fetch, at(9, 5))
    expect(r.failed[0].error).toMatch(/3 connexions en 10 min, le Cockpit attend \d+ min/)
    expect(logins(log)).toBe(3)
    // Le plafond ne note pas de panne : la boîte reste « ok »
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st.boxes[0].state).toBe('ok')
  }

  it('dans la boîte aux lettres e-mails, une connexion ouverte sert aux gestes qui s’enchaînent', async () => {
    const { env, mails } = await setup()
    const log: string[] = []
    const imap = () => fakeImap(mails, log)
    const list = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    keepSessions(true)
    try {
      await actOn(env, [list[0].id], 'seen', undefined, imap)
      await actOn(env, [list[1].id], 'archive', undefined, imap)
      await actOn(env, [list[2].id], 'trash', undefined, imap)
      expect(logins(log)).toBe(1)
      // Deux gestes simultanés : jamais deux connexions à la fois
      await Promise.all([actOn(env, [list[3].id], 'seen', undefined, imap), actOn(env, [list[3].id], 'seen', undefined, imap)])
      expect(logins(log)).toBe(1)
    } finally { keepSessions(false) }
  })

  it('les connexions passent par la boîte aux lettres e-mails, créée en Europe de l’Ouest', async () => {
    const env: Record<string, unknown> = { TOKEN: 'k', DB: fakeD1() }
    const seen: { name: string; hint?: string; path: string }[] = []
    env.MAILGATE = {
      idFromName: (name: string) => name,
      get: (name: string, o: { locationHint?: string }) => ({
        fetch: async (req: Request) => { seen.push({ name, hint: o?.locationHint, path: new URL(req.url).pathname }); return new MailGate({}, env).fetch(req) },
      }),
    }
    try {
      const r = await handle(new Request('https://w.dev/mail/check', { method: 'POST', headers: auth }), env)
      expect(await r.json()).toEqual({ configured: false })
      await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)
      expect(seen).toEqual([{ name: 'boites-mail', hint: 'weur', path: '/mail/check' }])
    } finally { keepSessions(false) }
  })

  it('V0.43.1 : un refus noté par l’ancienne version compte comme un refus ; la lecture d’avance ne contacte jamais La Poste', async () => {
    const env = laposte()
    // État laissé par la V0.42 : refus pris pour une panne, sans empreinte du mot de passe
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS mail_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run()
    await env.DB.prepare('INSERT INTO mail_state (k, v) VALUES (?, ?)').bind('imap', JSON.stringify({ error: 'IMAP : NO Invalid connexion refusée', kind: 'service', checkedAt: at(8).toISOString(), at: at(8).toISOString() })).run()
    const log: string[] = []
    const imap = () => fakeImap({ 11: PARCEL, 13: NEWS(1) }, log)
    await pollMail(env, imap, at(10), fetch, true)
    await probeMail(env, imap, at(10, 30))
    expect(logins(log)).toBe(0)
    await pollMail(env, imap, at(14, 1), fetch, true)
    expect(logins(log)).toBe(1)
    // Lecture d'avance : rien de gardé, boîte sensible → 409 sans connexion ; ouverture volontaire → connexion
    const list = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    const news = list.find((m: { subject: string }) => m.subject.includes('s 1'))
    const soft = await handle(new Request('https://w.dev/mail/read', { method: 'POST', headers: auth, body: JSON.stringify({ id: news.id, soft: true }) }), env, fetch, imap)
    expect(soft.status).toBe(409)
    expect(logins(log)).toBe(1)
  })

  it('V0.43.1 : région de la boîte aux lettres e-mails réglable (MAIL_REGION)', async () => {
    const seen: string[] = []
    const env: Record<string, unknown> = { TOKEN: 'k', DB: fakeD1(), MAIL_REGION: 'apac' }
    env.MAILGATE = { idFromName: (n: string) => n, get: (n: string, o: { locationHint: string }) => ({ fetch: async () => { seen.push(`${n}@${o.locationHint}`); return new Response('{}') } }) }
    await handle(new Request('https://w.dev/mail/check', { method: 'POST', headers: auth }), env)
    env.MAIL_REGION = 'n importe quoi'
    await handle(new Request('https://w.dev/mail/check', { method: 'POST', headers: auth }), env)
    expect(seen).toEqual(['boites-mail-apac@apac', 'boites-mail@weur'])
  })

  it('V0.46.1 : relais depuis l’iPhone : rangé comme une relève, lu sans connexion à La Poste, tri dans le Cockpit (V0.47.2)', async () => {
    const env: Record<string, unknown> = { TOKEN: 'k', SHORTCUT_TOKEN: 'r', DB: fakeD1(), IMAP_HOST: 'imap.laposte.net', IMAP_USER: 'moi@laposte.net', IMAP_PASS: 'secret' }
    const push = (b: unknown, key = 'r') => handle(new Request('https://w.dev/mail/push', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(b) }), env, fetch, () => { throw new Error('aucune connexion attendue') }) as Promise<Response>
    const parcel = { from: 'Mondial Relay <noreply@mondialrelay.fr>', subject: 'Votre colis vous attend', date: '2026-12-19T09:00:00Z', body: 'Votre colis est disponible au Relais Tabac du Centre. A retirer avant le 21/12.' }
    const r1 = await (await push(parcel)).json()
    expect(r1.id).toMatch(/^relay:laposte:0:\d+$/)
    // Deux fois le même e-mail (automatisation relancée) : gardé une fois
    expect((await (await push(parcel)).json()).duplicate).toBe(true)
    // Sans date (Raccourcis ne la donne pas) : doublon reconnu quand même, même relayé plus tard
    const nodate = { from: 'Banque <info@banque.example>', subject: 'Relevé disponible', body: 'Votre relevé de décembre est disponible.' }
    await push(nodate)
    expect((await (await push(nodate)).json()).duplicate).toBe(true)
    await push({ from: 'Boutique <newsletter@shop.example>', subject: '-50% ce week-end', body: 'Toutes nos offres. Se désabonner.' })
    expect((await push({ subject: 'sans expéditeur' })).status).toBe(400)
    const list = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    expect(list).toHaveLength(3)
    expect(list.every((m: { box: string }) => m.box === 'La Poste')).toBe(true)
    // La clé des raccourcis ne lit rien
    expect((await handle(new Request('https://w.dev/mail/list', { headers: { Authorization: 'Bearer r' } }), env)).status).toBe(403)
    const read = await handle(new Request('https://w.dev/mail/read', { method: 'POST', headers: auth, body: JSON.stringify({ id: r1.id }) }), env)
    expect((await read.json()).text).toContain('Relais Tabac')
    // V0.47.2 : Archiver, Corbeille, Spam agissent dans le Cockpit (avant : échec silencieux) ; « Ranger dans… » reste dans Mail
    const shop = list.find((m: { sender: string }) => m.sender.includes('shop.example'))
    expect(shop.unsub).toBe(undefined)
    const moved = await actOn(env, [r1.id], 'move', 'Dossier', () => { throw new Error('aucune connexion attendue') })
    expect(moved.failed[0].error).toMatch(/range ce message dans Mail/)
    const nd = list.find((m: { sender: string }) => m.sender.includes('banque'))
    const r = await actOn(env, [nd.id], 'archive', undefined, () => { throw new Error('aucune connexion attendue') })
    expect(r.done).toEqual([nd.id])
    expect(r.local).toEqual([nd.id])
    const sp = await actOn(env, [shop.id], 'spam', undefined, () => { throw new Error('aucune connexion attendue') })
    expect(sp.local).toEqual([shop.id])
    // Pas de règle « ignorer » ajoutée en douce (elle pourrait couvrir tout un domaine)
    const rules = await (await handle(new Request('https://w.dev/mail/rules', { headers: auth }), env)).json()
    expect(rules.ignore).not.toContain(shop.sender)
    // Un e-mail relayé avec un lien de désabonnement dans son texte : « Désabonner » apparaît
    const promo = await (await push({ from: 'Promo <news@promo.example>', subject: 'Soldes', body: 'Nos offres.\nPour vous désabonner : https://promo.example/u?id=42.\nMerci' })).json()
    const after = (await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()).messages
    expect(after.find((m: { id: string }) => m.id === promo.id).unsub).toBe('https://promo.example/u?id=42')
    // Ce qui sert à en tirer des tâches reste possible, sans connexion
    expect((await actOn(env, [r1.id], 'toRead', undefined, () => { throw new Error('aucune connexion attendue') })).done).toHaveLength(1)
    expect((await actOn(env, [r1.id], 'seen', undefined, () => { throw new Error('aucune connexion attendue') })).done).toHaveLength(1)
  })
})
