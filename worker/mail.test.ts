import { describe, expect, it } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { classify, decodeWords, fromService, hostFor, mendText, parseMail, worthReading } from './mail.js'
// @ts-expect-error module JS autonome, sans types
import { handle, pollMail } from './mailbox.js'
import { fakeD1, fakeImap, PARCEL, PROMO } from './testkit'

describe('V0.27 : e-mails relevés en IMAP et triés', () => {
  it('lecture MIME : en-têtes encodés, HTML quoted-printable, texte lisible', () => {
    const m = parseMail(PARCEL)
    expect(m.from).toBe('Mondial Relay <noreply@mondialrelay.fr>')
    expect(m.subject).toBe('Votre colis vous attend')
    expect(m.text).toContain('**Relais Tabac du Centre**, 12 rue Mercière, Lyon.')
    expect(m.text).toContain('A retirer avant le 21/12.')
    expect(decodeWords('=?iso-8859-1?Q?R=E9servation?=')).toBe('Réservation')
    expect(worthReading(m)).toBe(true)
    expect(worthReading(parseMail(PROMO))).toBe(false)
  })

  it('V0.91 : accents des objets réparés (UTF-8 lu octet par octet, accent perdu par l’expéditeur)', () => {
    expect(mendText('RÃ©servation confirmÃ©e')).toBe('Réservation confirmée')
    expect(mendText('Inscription ï¿½ la newsletter')).toBe('Inscription à la newsletter')
    expect(mendText('Confirmation de crï¿½ation de votre compte')).toBe('Confirmation de création de votre compte')
    expect(mendText('Derni\ufffdre relance : votre re\ufffdu, apr\ufffds l\ufffdachat')).toBe('Dernière relance : votre reçu, après l’achat')
    // Un objet déjà juste ne bouge pas
    for (const s of ['Réservation à l’hôtel', 'Votre reçu', 'Order 206510', 'Café', '']) expect(mendText(s)).toBe(s)
    expect(parseMail('Subject: Inscription \xef\xbf\xbd la newsletter\r\nFrom: a@b.fr\r\n\r\nx').subject).toBe('Inscription à la newsletter')
  })

  it('relève : une seule commande de lecture, rien marqué lu, index de chaque message, analyse des importants', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi', IMAP_PASS: 'secret' }
    const log: string[] = []
    const r = await pollMail(env, () => fakeImap({ 11: PARCEL, 12: PROMO }, log), new Date(2026, 11, 12, 9))
    expect(r).toEqual({ configured: true, read: 2, kept: 1, aside: 1 })
    expect(log.some((l) => /UID SEARCH SINCE 5-Dec-2026/.test(l))).toBe(true)
    expect(log.filter((l) => /UID FETCH 11,12 \(UID FLAGS BODY\.PEEK\[HEADER\.FIELDS/.test(l))).toHaveLength(1)
    // Seul le colis est relu en entier, pour Jarvis
    expect(log.filter((l) => /UID FETCH 11 \(UID BODY\.PEEK\[\]/.test(l))).toHaveLength(1)
    expect(log.join('\n')).not.toMatch(/secret|STORE|SELECT/)
    const auth = { Authorization: 'Bearer k' }
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: auth }), env)).json()
    expect(box.entries).toHaveLength(1)
    expect(box.entries[0].text).toMatch(/^Jarvis trie cet e-mail\n---\nE-mail reçu le Fri, 11 Dec 2026/)
    expect(box.entries[0].text).toContain('Relais Tabac du Centre')
    const list = await (await handle(new Request('https://w.dev/mail/list?view=all', { headers: auth }), env)).json()
    // Les plus récents d'abord (la pub n'a pas de date : heure de la relève)
    expect(list.messages.map((m: { subject: string; kind: string; state: string; cat: string }) => [m.subject, m.kind, m.state, m.cat])).toEqual([
      ['-50% ce week-end', 'aside', 'new', 'newsletter'],
      ['Votre colis vous attend', 'jarvis', 'sent', 'action'],
    ])
    expect(list.counts).toMatchObject({ todo: 0, important: 1, aside: 1, done: 0 })
    // Passage suivant : seulement après le dernier UID
    const log2: string[] = []
    await pollMail(env, () => fakeImap({ 13: PROMO }, log2), new Date(2026, 11, 12, 9, 15))
    expect(log2.some((l) => /UID SEARCH UID 13:\*/.test(l))).toBe(true)
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st).toMatchObject({ configured: true, read: 3, kept: 1, aside: 2, auto: true })
  })

  it('analyse automatique coupée : rien ne part vers Jarvis sans ton geste', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.example', IMAP_USER: 'moi', IMAP_PASS: 'secret' }
    const auth = { Authorization: 'Bearer k' }
    await handle(new Request('https://w.dev/mail/prefs', { method: 'POST', headers: auth, body: JSON.stringify({ auto: false }) }), env)
    await pollMail(env, () => fakeImap({ 11: PARCEL }, []), new Date(2026, 11, 12, 9))
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: auth }), env)).json()
    expect(box.entries).toHaveLength(0)
    const list = await (await handle(new Request('https://w.dev/mail/list?view=todo', { headers: auth }), env)).json()
    expect(list.messages[0]).toMatchObject({ subject: 'Votre colis vous attend', state: 'new' })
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

  it('V0.29 : tri en trois (Jarvis, de côté, ignoré) et tes règles passent avant tout', () => {
    const parcel = parseMail(PARCEL), promo = parseMail(PROMO)
    expect(classify(parcel)).toBe('jarvis')
    expect(classify(promo)).toBe('aside')
    expect(classify(promo, { important: ['shop.example'] })).toBe('jarvis')
    expect(classify(parcel, { aside: ['mondialrelay'] })).toBe('aside')
    expect(classify(promo, { ignore: ['Boutique'] })).toBe('drop')
    // Une personne qui t'écrit : pour Jarvis
    expect(classify(parseMail(['From: Léa <lea@example.fr>', 'Subject: Dîner samedi ?', 'Content-Type: text/plain', '', 'On se voit samedi soir ?', ''].join('\r\n')))).toBe('jarvis')
    // Notification sans rien à faire : de côté
    expect(classify(parseMail(['From: Instagram <no-reply@mail.instagram.com>', 'Subject: Nouvelle connexion', 'Content-Type: text/plain', '', 'Quelqu’un a aimé ta photo.', ''].join('\r\n')))).toBe('aside')
    expect(hostFor('moi@gmail.com')).toEqual({ host: 'imap.gmail.com', label: 'Gmail' })
    expect(hostFor('moi@laposte.net')).toEqual({ host: 'imap.laposte.net', label: 'La Poste' })
    expect(hostFor('moi@icloud.com')).toEqual({ host: 'imap.mail.me.com', label: 'iCloud' })
  })

  it('V0.29 : plusieurs boîtes (Gmail, La Poste, iCloud), serveurs trouvés seuls, règles enregistrées', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_USER: 'a@gmail.com', IMAP_PASS: 'p1', IMAP_USER_2: 'b@laposte.net', IMAP_PASS_2: 'p2', IMAP_USER_3: 'c@icloud.com', IMAP_PASS_3: 'p3' }
    const auth = { Authorization: 'Bearer k' }
    await handle(new Request('https://w.dev/mail/rules', { method: 'POST', headers: auth, body: JSON.stringify({ ignore: ['shop.example'], important: [' ', 'x'] }) }), env)
    expect(await (await handle(new Request('https://w.dev/mail/rules', { headers: auth }), env)).json()).toEqual({ important: [], aside: [], ignore: ['shop.example'] })
    const hosts: string[] = []
    const log: string[] = []
    // iCloud refuse le nom court : la boîte réessaie avec l'adresse complète
    const r = await pollMail(env, (o: { hostname: string }) => { hosts.push(o.hostname); return fakeImap({ 11: PARCEL, 12: PROMO }, log, (u) => u === '"c"') }, new Date(2026, 11, 12, 9))
    // V0.43 : relève et relecture complète des colis sur la même connexion ; l'iCloud réessaie avec l'adresse complète
    expect(hosts).toEqual(['imap.gmail.com', 'imap.laposte.net', 'imap.mail.me.com', 'imap.mail.me.com'])
    expect(log.filter((l) => l.includes('LOGIN')).map((l) => l.replace(/^\S+ /, ''))).toEqual(['LOGIN "a@gmail.com" ***', 'LOGIN "b@laposte.net" ***', 'LOGIN "c" ***', 'LOGIN "c@icloud.com" ***'])
    // La pub est ignorée partout (règle), le colis part trois fois vers Jarvis
    expect(r).toMatchObject({ configured: true, read: 6, kept: 3, aside: 0 })
        expect(r.boxes.map((b: { box: string }) => b.box)).toEqual(['Gmail', 'La Poste', 'iCloud'])
    const box = await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: auth }), env)).json()
    expect(box.entries[0].text).toContain('(Gmail)')
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st.boxes).toHaveLength(3)
    expect(JSON.stringify(st)).not.toMatch(/p1|p2|p3/)
  })
})

describe('V0.75 : analysé tout seul seulement si c’est un service connu', () => {
  const m = (from: string, subject: string) => fromService({ from, subject, text: '', list: false })
  it.each([
    ['FlixBus <noreply@flixbus.fr>', 'Votre réservation Paris → Lille'], ['Colissimo <notification@notif-colissimo.example>', 'Votre colis arrive demain'],
    ['Boutique <commandes@boutique.example>', 'Confirmation de commande n° 118'], ['Énergie <ne-pas-repondre@energie.example>', 'Votre facture est disponible'],
  ])('%s : oui', (f, s) => expect(m(f, s)).toBe(true))
  it.each([
    ['Léa Martin <lea.martin@union.example>', 'Ta facture et les billets'], ['Paul <paul@gmail.com>', 'Votre colis'], ['Agence <contact@agence.example>', 'Votre réservation'],
    ['Plateforme <noreply@appli.example>', 'Du nouveau dans votre espace'], ['Ma banque <noreply@banque.example>', 'Votre facture est disponible'],
    ['Labo <noreply@labo.example>', 'Vos résultats d’analyse : facture'], ['Impôts <ne-pas-repondre@dgfip.finances.gouv.fr>', 'Votre échéance'], ['Sans adresse', 'Votre colis'],
  ])('%s « %s » : tu décides', (f, s) => expect(m(f, s)).toBe(false))
})
