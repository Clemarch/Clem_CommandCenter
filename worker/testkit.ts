/** Outils des tests du Worker : base D1 en mémoire et serveur IMAP simulé. */
import { DatabaseSync } from 'node:sqlite'

export function fakeD1() {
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

export const PARCEL = [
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
export const PROMO = ['From: Boutique <newsletter@shop.example>', 'Subject: -50% ce week-end', 'List-Unsubscribe: <mailto:x@y>', 'Content-Type: text/plain', '', 'Toutes nos offres.', ''].join('\r\n')

const bytes = (t: string) => new TextEncoder().encode(t).length
const split = (raw: string) => { const i = raw.indexOf('\r\n\r\n'); return { head: raw.slice(0, i + 2), text: raw.slice(i + 4) } }

/** Serveur IMAP simulé : répond aux commandes du client, ligne par ligne (lecture, dossiers, déplacements). */
export function fakeImap(mails: Record<number, string>, log: string[], refuse: boolean | ((user: string) => boolean) = false, opts: { move?: boolean; folders?: string[]; uidplus?: boolean; refusal?: string } = {}) {
  let push: (s: string) => void = () => {}
  const readable = new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(new TextEncoder().encode(s)) } })
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim()
      if (!line) return
      log.push(line.replace(/LOGIN (\S+) .*/, 'LOGIN $1 ***').replace(/XOAUTH2 \S+/, 'XOAUTH2 ***'))
      const [tag, ...rest] = line.split(' ')
      const cmd = rest.join(' ')
      if (/^LOGIN|^AUTHENTICATE/.test(cmd)) push((typeof refuse === 'function' ? refuse(cmd.split(' ')[1]) : refuse) ? `${tag} NO ${opts.refusal ?? '[AUTHENTICATIONFAILED] Invalid credentials'}\r\n` : `${tag} OK connecté\r\n`)
      // La Réception a l'UIDVALIDITY 7, les autres dossiers 9 ; un message déplacé y prend l'UID 100 + le sien (V0.38)
      else if (/^EXAMINE|^SELECT/.test(cmd)) push(`* 3 EXISTS\r\n* OK [UIDVALIDITY ${/^\S+ "?INBOX"?$/i.test(cmd) ? 7 : 9}] ok\r\n${tag} OK fait\r\n`)
      else if (/^CAPABILITY/.test(cmd)) push(`* CAPABILITY IMAP4rev1${opts.uidplus === false ? '' : ' UIDPLUS'}${opts.move === false ? '' : ' MOVE'}\r\n${tag} OK\r\n`)
      else if (/^LIST/.test(cmd)) push(`${(opts.folders ?? ['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren \\Trash) "/" "Deleted Messages"', '* LIST (\\HasNoChildren \\Archive) "/" "Archive"', '* LIST (\\HasNoChildren) "/" "Factures"', '* LIST (\\HasNoChildren) "/" "&AMk-l&AOk-ments"']).join('\r\n')}\r\n${tag} OK\r\n`)
      else if (/^UID SEARCH/.test(cmd)) push(`* SEARCH ${Object.keys(mails).join(' ')}\r\n${tag} OK\r\n`)
      else if (/^UID FETCH \S+ \(UID FLAGS BODY\.PEEK\[HEADER/.test(cmd)) {
        for (const uid of cmd.split(' ')[2].split(',').map(Number)) {
          const { head, text } = split(mails[uid])
          push(`* ${uid} FETCH (UID ${uid} FLAGS (\\Seen) BODY[HEADER.FIELDS (FROM)] {${bytes(head)}}\r\n${head} BODY[TEXT]<0> {${bytes(text)}}\r\n${text})\r\n`)
        }
        push(`${tag} OK\r\n`)
      } else if (/^UID FETCH/.test(cmd)) {
        const uid = +cmd.split(' ')[2]
        const raw = mails[uid] ?? mails[uid - 100]
        push(`* ${uid} FETCH (UID ${uid} BODY[]<0> {${bytes(raw)}}\r\n`)
        push(raw)
        push(`)\r\n${tag} OK\r\n`)
      } else if (/^UID (MOVE|COPY) /.test(cmd)) {
        const set = cmd.split(' ')[2].split(',').map(Number).filter((u) => mails[u] || mails[u - 100])
        const copyuid = set.length ? `[COPYUID ${/"?INBOX"?$/i.test(cmd) ? 7 : 9} ${set.join(',')} ${set.map((u) => (u > 100 ? u - 100 : u + 100)).join(',')}] ` : ''
        push(/^UID MOVE/.test(cmd) ? `${copyuid ? `* OK ${copyuid}déplacé\r\n` : ''}${tag} OK\r\n` : `${tag} OK ${copyuid}copié\r\n`)
      } else if (/^UID (STORE|EXPUNGE)|^EXPUNGE|^CREATE/.test(cmd)) push(`${tag} OK\r\n`)
      else if (/^LOGOUT/.test(cmd)) push(`* BYE\r\n${tag} OK\r\n`)
      else push(`${tag} BAD inconnu\r\n`)
    },
  })
  setTimeout(() => push('* OK IMAP prêt\r\n'), 0)
  return { readable, writable, close() {} }
}

