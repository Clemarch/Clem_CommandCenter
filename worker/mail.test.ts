import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { decodeWords, parseMail, worthReading } from './mail.js'
// @ts-expect-error module JS autonome, sans types
import { handle, pollMail } from './mailbox.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let a: unknown[] = []
      const s = {
        bind(...x: unknown[]) { a = x; return s },
        async run() { const r = sql.prepare(q).run(...(a as never[])); return { meta: { changes: Number(r.changes) } } },
        async all() { return { results: sql.prepare(q).all(...(a as never[])) } },
        async first() { return sql.prepare(q).get(...(a as never[])) ?? null },
      }
      return s
    },
  }
}

const PARCEL = [
  'From: =?UTF-8?Q?Mondial_Relay?= <noreply@mondialrelay.fr>',
  'Subject: =?UTF-8?B?Vm90cmUgY29saXMgdm91cyBhdHRlbmQ=?=',
  'Date: Fri, 11 Dec 2026 18:02:00 +0100',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<p>Votre colis Zalando est disponible au <b>Relais Tabac du Centre</b>, 12 rue Merci=C3=A8re, Lyon.</p><p>Horaires : lun-sam 9h-19h. A retirer avant le 21/12.</p>',
  '--b1--',
  '',
].join('\r\n')
const PROMO = ['From: Boutique <newsletter@shop.example>', 'Subject: -50% ce week-end', 'List-Unsubscribe: <mailto:x@y>', 'Content-Type: text/plain', '', 'Toutes nos offres.', ''].join('\r\n')

/** Serveur IMAP simulé : répond aux commandes du client, ligne par ligne. */
function fakeImap(mails: Record<number, string>, log: string[], refuse = false) {
  let push: (s: string) => void = () => {}
  const readable = new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(new TextEncoder().encode(s)) } })
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim()
      log.push(line.replace(/LOGIN .*/, 'LOGIN ***'))
      const [tag, ...rest] = line.split(' ')
      const cmd = rest.join(' ')
      if (/^LOGIN/.test(cmd)) push(refuse ? `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n` : `${tag} OK connecté\r\n`)
      else if (/^EXAMINE/.test(cmd)) push(`* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n${tag} OK [READ-ONLY] fait\r\n`)
      else if (/^UID SEARCH/.test(cmd)) push(`* SEARCH ${Object.keys(mails).join(' ')}\r\n${tag} OK\r\n`)
      else if (/^UID FETCH/.test(cmd)) {
        const uid = +cmd.split(' ')[2]
        const raw = mails[uid]
        push(`* ${uid} FETCH (UID ${uid} BODY[]<0> {${new TextEncoder().encode(raw).length}}\r\n`)
        push(raw)
        push(`)\r\n${tag} OK\r\n`)
      } else if (/^LOGOUT/.test(cmd)) push(`* BYE\r\n${tag} OK\r\n`)
    },
  })
  setTimeout(() => push('* OK IMAP prêt\r\n'), 0)
  return { readable, writable, close() {} }
}

describe('V0.27 : e-mails relevés en IMAP et triés', () => {
  it('lecture MIME : en-têtes encodés, HTML quoted-printable, texte lisible', () => {
    const m = parseMail(PARCEL)
    expect(m.from).toBe('Mondial Relay <noreply@mondialrelay.fr>')
    expect(m.subject).toBe('Votre colis vous attend')
    expect(m.text).toContain('Relais Tabac du Centre , 12 rue Mercière, Lyon.')
    expect(m.text).toContain('A retirer avant le 21/12.')
    expect(decodeWords('=?iso-8859-1?Q?R=E9servation?=')).toBe('Réservation')
    expect(worthReading(m)).toBe(true)
    expect(worthReading(parseMail(PROMO))).toBe(false)
  })

  it('relève : nouveaux messages seulement, rien marqué lu, pubs écartées, dépôt au format partage', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi', IMAP_PASS: 'secret' }
    const log: string[] = []
    const r = await pollMail(env, () => fakeImap({ 11: PARCEL, 12: PROMO }, log), new Date(2026, 11, 12, 9))
    expect(r).toEqual({ configured: true, read: 2, kept: 1 })
    expect(log.some((l) => /UID SEARCH SINCE 10-Dec-2026/.test(l))).toBe(true)
    expect(log.filter((l) => /BODY\.PEEK/.test(l))).toHaveLength(2)
    expect(log.join('\n')).not.toContain('secret')
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: { Authorization: 'Bearer k' } }), env)).json()
    expect(box.entries).toHaveLength(1)
    expect(box.entries[0].text).toMatch(/^Jarvis trie cet e-mail\n---\nE-mail reçu le Fri, 11 Dec 2026/)
    // Passage suivant : seulement après le dernier UID
    const log2: string[] = []
    await pollMail(env, () => fakeImap({ 13: PARCEL }, log2), new Date(2026, 11, 12, 9, 15))
    expect(log2.some((l) => /UID SEARCH UID 13:\*/.test(l))).toBe(true)
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: { Authorization: 'Bearer k' } }), env)).json()
    expect(st).toMatchObject({ configured: true, read: 3, kept: 2 })
  })

  it('identifiants refusés : erreur gardée pour les Réglages, sans le mot de passe', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi', IMAP_PASS: 'secret' }
    const bad = () => fakeImap({}, [], true)
    const r = await pollMail(env, bad)
    expect(r.configured).toBe(true)
    expect(typeof r.error).toBe('string')
    expect(r.error).toMatch(/AUTHENTICATIONFAILED/)
    expect(r.error).not.toContain('secret')
  })
})
