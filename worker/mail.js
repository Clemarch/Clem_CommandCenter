/**
 * E-mails → Cockpit (V0.27) : la boîte aux lettres relève ta messagerie en IMAP toutes les 15 minutes.
 *
 * - Identifiants : secrets Cloudflare IMAP_USER et IMAP_PASS (mot de passe d'application), puis
 *   IMAP_USER_2 / IMAP_PASS_2, IMAP_USER_3 / IMAP_PASS_3 (V0.29) pour d'autres boîtes. Le serveur est
 *   trouvé d'après l'adresse (Gmail, La Poste, iCloud…) ; IMAP_HOST(_2…) et IMAP_PORT(_2…) facultatifs. Rien n'est envoyé ailleurs, rien n'est marqué comme lu (BODY.PEEK).
 * - Seuls les nouveaux messages (UID au-delà du dernier relevé) sont lus, 30 au plus par passage, en une
 *   seule commande : en-têtes utiles et début du texte (12 ko), pour rester sous la limite de calcul du
 *   Worker gratuit. Premier passage : les 7 derniers jours. Le message complet est lu à la demande.
 * - V0.31 : le Worker peut aussi agir dans la boîte (corbeille, archive, dossier, lu), à ta demande seulement.
 * - Tri local, 0 € : pubs et newsletters sans rien d'actionnable sont écartées avant toute IA.
 * - Chaque message gardé part dans le casier « to-cockpit » au format d'un partage
 *   (« Jarvis <consigne> --- <contenu> ») : le Cockpit le comprend comme les autres partages
 *   (situation, tâches calées sur l'agenda, événements, alertes, Inbox en cas de doute).
 */

import { cleanMailText, htmlToMarkdown, safeHtml } from './mailtext.js'

const MAX_PER_RUN = 30
const FIRST_DAYS = 7
const TEXT_BYTES = 12 * 1024
export const FULL_BYTES = 300 * 1024
const TEXT_MAX = 6000
export const MAIL_CONSIGNE = 'trie cet e-mail'

// ─── Client IMAP minimal (lecture seule) ─────────────────────────────────────

const enc = new TextEncoder()
/** Octets → chaîne « binaire » (un caractère par octet) : sûr pour les littéraux IMAP. */
const bin = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s }

export class Imap {
  constructor(socket) {
    this.socket = socket
    this.reader = socket.readable.getReader()
    this.writer = socket.writable.getWriter()
    this.buf = ''
    this.n = 0
  }
  async more() {
    // Un serveur muet ne bloque pas la boîte aux lettres : 20 s au plus par réponse
    let timer
    const { value, done } = await Promise.race([
      this.reader.read(),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('IMAP : le serveur ne répond pas')), 20000) }),
    ]).finally(() => clearTimeout(timer))
    if (done) throw new Error('IMAP : connexion fermée')
    this.buf += bin(value)
  }
  /** Une réponse complète (ligne + littéraux {n}). */
  async response() {
    let out = ''
    for (;;) {
      let i = this.buf.indexOf('\r\n')
      while (i < 0) { await this.more(); i = this.buf.indexOf('\r\n') }
      const line = this.buf.slice(0, i)
      this.buf = this.buf.slice(i + 2)
      const lit = line.match(/\{(\d+)\}$/)
      if (!lit) return out + line
      const len = +lit[1]
      while (this.buf.length < len) await this.more()
      out += line + '\r\n' + this.buf.slice(0, len)
      this.buf = this.buf.slice(len)
    }
  }
  async greet() {
    const g = await this.response()
    if (!/^\* (OK|PREAUTH)/i.test(g)) throw new Error('IMAP : accueil refusé')
  }
  /** Envoie une commande ; renvoie les réponses « * » et lève une erreur si le serveur dit NO/BAD. */
  async cmd(text) {
    const tag = `c${++this.n}`
    await this.writer.write(enc.encode(`${tag} ${text}\r\n`))
    const untagged = []
    for (;;) {
      const r = await this.response()
      // Continuation (« + ») : seulement après un AUTHENTICATE refusé ; une ligne vide clôt l'échange
      if (r.startsWith('+')) { await this.writer.write(enc.encode('\r\n')); continue }
      if (r.startsWith(`${tag} `)) {
        // V0.43 : la réponse du serveur est gardée telle quelle (elle ne contient jamais le mot de passe) :
        // « NO Invalid login » devenait « NO Invalid connexion refusée » et passait pour une panne du service
        if (!/^\S+ OK/i.test(r)) throw new Error(`IMAP : ${r.slice(tag.length + 1, 160)}`)
        // V0.38 : la ligne finale porte parfois une information utile (COPYUID après un UID COPY)
        this.done = r
        return untagged
      }
      untagged.push(r)
    }
  }
  /** Connexion : mot de passe (LOGIN) ou jeton Google (XOAUTH2). */
  /** V0.43 : un refus à cette étape est marqué `login` : identifiants refusés ou compte bloqué par le fournisseur. */
  async login(auth) {
    try {
      if (auth.token) {
        const sasl = btoa(`user=${auth.user}\x01auth=Bearer ${auth.token}\x01\x01`)
        await this.cmd(`AUTHENTICATE XOAUTH2 ${sasl}`)
      } else await this.cmd(`LOGIN ${quote(auth.user)} ${quote(auth.pass)}`)
    } catch (e) {
      const said = String(e?.message ?? e).replace(/^IMAP : /, '')
      if (/connexion fermée|ne répond pas/.test(said)) throw e
      throw Object.assign(new Error(`IMAP : connexion refusée par le serveur (${said})`), { login: true })
    }
  }
  async close() {
    try { await this.cmd('LOGOUT') } catch { /* déjà fermée */ }
    try { this.socket.close() } catch { /* rien */ }
  }
}

const quote = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`
/** Un dossier à ouvrir : INBOX tel quel (comme toujours), les autres entre guillemets. */
const mailbox = (f) => (/^inbox$/i.test(f) ? 'INBOX' : quote(f))
const imapDate = (d) => `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`

const HEAD_FIELDS = 'FROM TO SUBJECT DATE CONTENT-TYPE CONTENT-TRANSFER-ENCODING LIST-UNSUBSCRIBE LIST-UNSUBSCRIBE-POST PRECEDENCE'

/** Littéraux d'une réponse FETCH, rangés par section (« HEADER », « TEXT », « BODY[] »). */
export function fetchParts(r) {
  const out = { uid: +(r.match(/UID (\d+)/)?.[1] ?? 0), seen: /FLAGS \([^)]*\\Seen/i.test(r), header: '', text: '', full: '' }
  const re = /(BODY\[[^\]]*\](?:<\d+>)?) (?:\{(\d+)\}\r\n|"((?:[^"\\]|\\.)*)"|NIL)/g
  let m
  while ((m = re.exec(r))) {
    let value = m[3] ?? ''
    if (m[2]) {
      const at = m.index + m[0].length
      value = r.slice(at, at + Number(m[2]))
      re.lastIndex = at + Number(m[2])
    }
    if (/HEADER/i.test(m[1])) out.header = value
    else if (/TEXT/i.test(m[1])) out.text = value
    else out.full = value
  }
  return out
}

/**
 * V0.43 : une session déjà ouverte (`Imap`) est réutilisée telle quelle et laissée ouverte ;
 * sinon `src` est une connexion neuve : on s'y connecte puis on la ferme. Une seule connexion par relève.
 */
async function using(src, auth, run) {
  if (src instanceof Imap) return run(src)
  const imap = await openImap(src, auth)
  try { return await run(imap) } finally { await imap.close() }
}

export async function openImap(socket, auth) {
  const imap = new Imap(socket)
  try {
    await imap.greet()
    await imap.login(auth)
    return imap
  } catch (e) {
    await imap.close()
    throw e
  }
}

/**
 * Relève les nouveaux messages. `state` : { validity, last } (dernier UID lu).
 * Une seule commande FETCH : en-têtes utiles + début du texte. Renvoie les messages bruts et le nouvel état.
 */
export async function fetchNew(socket, auth, state = {}, now = new Date()) {
  return using(socket, auth, async (imap) => {
    const sel = (await imap.cmd('EXAMINE INBOX')).join('\n')
    const validity = +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0)
    const fresh = !state.last || state.validity !== validity
    const search = (await imap.cmd(fresh ? `UID SEARCH SINCE ${imapDate(new Date(now.getTime() - FIRST_DAYS * 864e5))}` : `UID SEARCH UID ${state.last + 1}:*`)).join(' ')
    const uids = (search.match(/^\* SEARCH ?(.*)$/im)?.[1] ?? '').split(/\s+/).map(Number).filter((u) => u > (fresh ? 0 : state.last)).sort((a, b) => a - b)
    const take = uids.slice(-MAX_PER_RUN)
    const messages = []
    if (take.length) {
      const rows = await imap.cmd(`UID FETCH ${take.join(',')} (UID FLAGS BODY.PEEK[HEADER.FIELDS (${HEAD_FIELDS})] BODY.PEEK[TEXT]<0.${TEXT_BYTES}>)`)
      for (const r of rows) {
        if (!/^\* \d+ FETCH/i.test(r)) continue
        const p = fetchParts(r)
        if (!p.uid || !take.includes(p.uid)) continue
        messages.push({ uid: p.uid, seen: p.seen, raw: `${p.header.replace(/\s+$/, '')}\r\n\r\n${p.text}` })
      }
      messages.sort((a, b) => a.uid - b.uid)
    }
    const last = uids.length ? Math.max(uids[uids.length - 1], state.last ?? 0) : (fresh ? 0 : state.last)
    return { messages, state: { validity, last } }
  })
}

/**
 * V0.32 : lot suivant de messages plus anciens encore dans la boîte de réception (Inbox Zero, à rebours) :
 * les `max` plus récents parmi ceux d'UID inférieur à `before`. Ils sont encore là, donc pas encore traités.
 */
export async function fetchOlder(socket, auth, { validity, before, max = MAX_PER_RUN }) {
  return using(socket, auth, async (imap) => {
    const sel = (await imap.cmd('EXAMINE INBOX')).join('\n')
    const v = +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0)
    if (validity && v !== validity) return { messages: [], validity: v, more: false, before: 0 }
    if (before <= 1) return { messages: [], validity: v, more: false, before }
    const search = (await imap.cmd(`UID SEARCH UID 1:${before - 1}`)).join(' ')
    const uids = (search.match(/^\* SEARCH ?(.*)$/im)?.[1] ?? '').split(/\s+/).map(Number).filter((u) => u > 0 && u < before).sort((a, b) => a - b)
    const take = uids.slice(-max)
    const messages = []
    if (take.length) {
      const rows = await imap.cmd(`UID FETCH ${take.join(',')} (UID FLAGS BODY.PEEK[HEADER.FIELDS (${HEAD_FIELDS})] BODY.PEEK[TEXT]<0.${TEXT_BYTES}>)`)
      for (const r of rows) {
        if (!/^\* \d+ FETCH/i.test(r)) continue
        const p = fetchParts(r)
        if (!p.uid || !take.includes(p.uid)) continue
        messages.push({ uid: p.uid, seen: p.seen, raw: `${p.header.replace(/\s+$/, '')}\r\n\r\n${p.text}` })
      }
    }
    return { messages, validity: v, more: uids.length > take.length, before: take.length ? take[0] : before }
  })
}

/** Messages entiers, lus à la demande (« Lire », « Analyser avec Jarvis ») : uid → message brut. */
export async function fetchFull(socket, auth, { uids, validity, max = FULL_BYTES, folder = 'INBOX' }) {
  return using(socket, auth, async (imap) => {
    // V0.38 : un message rangé par le Cockpit (dossier « À lire ») se relit dans son dossier
    const sel = (await imap.cmd(`EXAMINE ${mailbox(folder)}`)).join('\n')
    const v = +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0)
    if (validity && v !== validity) throw new Error('Message introuvable : la boîte a été réorganisée')
    const out = new Map()
    // Un par un : chaque message peut peser jusqu'à 300 ko
    for (const uid of uids) {
      const rows = await imap.cmd(`UID FETCH ${uid} (UID BODY.PEEK[]<0.${max}>)`)
      const p = fetchParts(rows.find((r) => /^\* \d+ FETCH/i.test(r)) ?? '')
      if (p.full) out.set(uid, p.full)
    }
    return out
  })
}

// ─── Dossiers et actions dans la boîte (V0.31) ───────────────────────────────

/** Nom de dossier IMAP (UTF-7 modifié, RFC 3501) → texte lisible. */
export function decodeFolder(name) {
  return String(name).replace(/&([^-]*)-/g, (_, b) => {
    if (!b) return '&'
    const bytes = atob(b.replace(/,/g, '/') + '==='.slice((b.length + 3) % 4))
    let out = ''
    for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1))
    return out
  })
}

export async function listFolders(imap) {
  const rows = await imap.cmd('LIST "" "*"')
  const out = []
  for (const r of rows) {
    const m = r.match(/^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (?:"((?:[^"\\]|\\.)*)"|(\S+))$/i)
    if (!m) continue
    const name = (m[2] ?? m[3]).replace(/\\(["\\])/g, '$1')
    const attrs = m[1].split(/\s+/).filter(Boolean)
    if (attrs.some((a) => /\\Noselect|\\NonExistent/i.test(a))) continue
    out.push({ name, label: decodeFolder(name), use: attrs.find((a) => /\\(Trash|Archive|All|Junk|Sent|Drafts|Flagged)/i.test(a))?.slice(1).toLowerCase() })
  }
  return out
}

// V0.37.1 : noms reconnus n'importe où dans le chemin (« INBOX/Indésirables », « Dossiers.Spam »…)
const TRASH_NAME = /(^|[./])(trash|corbeille|deleted messages|deleted items|éléments supprimés|bin)$/i
const ARCHIVE_NAME = /(^|[./])(archives?)$/i
const JUNK_NAME = /(^|[./])(junk|junk e-?mail|spam|pourriels?|ind[ée]sirables?|courrier ind[ée]sirable|bulk mail|quarantaine)$/i

/** Le dossier qui sert d'indésirables, de corbeille ou d'archive (attribut spécial d'abord, puis le nom). */
export function findFolder(folders, kind) {
  if (kind === 'junk') return folders.find((f) => f.use === 'junk') ?? folders.find((f) => JUNK_NAME.test(f.label))
  if (kind === 'trash') return folders.find((f) => f.use === 'trash') ?? folders.find((f) => TRASH_NAME.test(f.label))
  return folders.find((f) => f.use === 'archive') ?? folders.find((f) => ARCHIVE_NAME.test(f.label)) ?? folders.find((f) => f.use === 'all')
}

/** Correspondance proposée (actions du Cockpit → dossiers de la boîte), à confirmer par toi. */
export function guessFolders(folders) {
  return { junk: findFolder(folders, 'junk')?.name ?? '', trash: findFolder(folders, 'trash')?.name ?? '', archive: findFolder(folders, 'archive')?.name ?? '' }
}

/** Le message qui renvoie vers l'écran de correspondance (reconnu par l'app). */
export const MAP_HINT = 'choisis-le dans « Dossiers de la boîte »'

/**
 * Agit sur des messages de la boîte de réception : corbeille, archive, autre dossier, lu.
 * Rien d'irréversible : « supprimer » déplace dans la corbeille de la boîte.
 */
export async function applyAction(imap, { uids, validity, action, folder, map, from = 'INBOX' }) {
  const caps = (await imap.cmd('CAPABILITY')).join(' ').toUpperCase()
  const sel = (await imap.cmd(`SELECT ${mailbox(from)}`)).join('\n')
  const v = +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0)
  if (validity && v !== validity) throw new Error('La boîte a été réorganisée : relève-la puis réessaie')
  const set = uids.join(',')
  if (action === 'seen') { await imap.cmd(`UID STORE ${set} +FLAGS.SILENT (\\Seen)`); return { folder: null } }
  const kind = action === 'trash' ? 'trash' : action === 'spam' ? 'junk' : 'archive'
  // V0.37.1 : le dossier choisi pour cette boîte (écran « Dossiers de la boîte ») passe avant toute devinette
  let target = folder || map?.[kind] || ''
  if (!target) {
    const folders = await listFolders(imap)
    let f = findFolder(folders, kind)
    if (!f && action === 'archive') {
      await imap.cmd('CREATE "Archives"')
      f = { name: 'Archives', label: 'Archives' }
    }
    if (!f) throw new Error(`${action === 'spam' ? 'Dossier Indésirables' : 'Corbeille'} introuvable : ${MAP_HINT}`)
    target = f.name
  }
  if (caps.includes(' MOVE')) await imap.cmd(`UID MOVE ${set} ${quote(target)}`)
  else {
    await imap.cmd(`UID COPY ${set} ${quote(target)}`)
    await imap.cmd(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`)
    await imap.cmd(caps.includes('UIDPLUS') ? `UID EXPUNGE ${set}` : 'EXPUNGE')
  }
  return { folder: target }
}

/** « 1:3,7 » → [1, 2, 3, 7] (ensembles d'UID d'une réponse COPYUID). */
const uidSet = (s) => String(s).split(',').flatMap((p) => {
  const [a, b] = p.split(':').map(Number)
  return b >= a ? Array.from({ length: Math.min(b - a + 1, 1000) }, (_, i) => a + i) : [a]
}).filter((n) => n > 0)

/**
 * V0.38 : déplace des messages d'un dossier à un autre et dit où ils sont arrivés (UID dans le dossier cible).
 * Sans UIDPLUS, le serveur ne dit pas où ils arrivent : rien n'est déplacé (`moved: null`), pour ne pas perdre leur trace.
 */
export async function moveBetween(imap, { uids, validity, from = 'INBOX', target }) {
  const caps = (await imap.cmd('CAPABILITY')).join(' ').toUpperCase()
  if (!caps.includes('UIDPLUS')) return { moved: null, validity: 0 }
  const sel = (await imap.cmd(`SELECT ${mailbox(from)}`)).join('\n')
  if (validity && +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0) !== validity) return { moved: null, validity: 0 }
  const set = uids.join(',')
  imap.done = ''
  let lines
  if (caps.includes(' MOVE')) lines = await imap.cmd(`UID MOVE ${set} ${quote(target)}`)
  else {
    lines = await imap.cmd(`UID COPY ${set} ${quote(target)}`)
    lines = [...lines, imap.done]
    await imap.cmd(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`)
    await imap.cmd(`UID EXPUNGE ${set}`)
  }
  const moved = new Map()
  let dest = 0
  for (const l of [...lines, imap.done ?? '']) {
    const m = String(l).match(/\[COPYUID (\d+) ([\d:,]+) ([\d:,]+)\]/i)
    if (!m) continue
    dest = +m[1]
    const a = uidSet(m[2]), b = uidSet(m[3])
    a.forEach((u, i) => { if (b[i]) moved.set(u, b[i]) })
  }
  return { moved, validity: dest }
}

/** Texte → nom de dossier IMAP (UTF-7 modifié, RFC 3501) : « À lire » → « &AMA- lire ». */
export function encodeFolder(text) {
  return String(text).replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    let bytes = ''
    for (let i = 0; i < run.length; i++) { const c = run.charCodeAt(i); bytes += String.fromCharCode(c >> 8, c & 0xff) }
    return `&${btoa(bytes).replace(/=+$/, '').replace(/\//g, ',')}-`
  })
}

// ─── Lecture MIME ────────────────────────────────────────────────────────────

const decodeCharset = (bytes, cs) => {
  try { return new TextDecoder((cs || 'utf-8').toLowerCase().replace(/^(us-ascii|ascii)$/, 'utf-8')).decode(bytes) } catch { return new TextDecoder('utf-8').decode(bytes) }
}
const toBytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
const b64 = (s) => { try { return toBytes(atob(s.replace(/[^A-Za-z0-9+/=]/g, ''))) } catch { return new Uint8Array() } }
const qp = (s) => toBytes(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))))

/** « =?UTF-8?Q?Votre_colis?= » → « Votre colis ». */
export function decodeWords(s) {
  return String(s || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, k, t) =>
    decodeCharset(k.toLowerCase() === 'b' ? b64(t) : qp(t.replace(/_/g, ' ')), cs))
}

/**
 * V0.91 : objets d'e-mails lisibles. Deux pannes : l'UTF-8 lu octet par octet (« Ã© »), réparé exactement ; et l'accent
 * déjà perdu par l'expéditeur (« ï¿½ », « � »), deviné : « à » quand il est seul, sinon les cas français courants, sinon « é ».
 */
export function mendText(s) {
  let t = String(s ?? '')
  if (/[\x80-\xff]/.test(t) && !/[^\x00-\xff]/.test(t)) {
    try { t = new TextDecoder('utf-8', { fatal: true }).decode(toBytes(t)) } catch { /* déjà juste */ }
  }
  t = t.replace(/ï¿½/g, '\ufffd')
  if (!t.includes('\ufffd')) return t
  return t
    .replace(/(^|\s)\ufffd(?=\s|$)/g, (_, a) => `${a}${a ? 'à' : 'À'}`)
    .replace(/(^|[\s(«"])([ldj]|qu)\ufffd(?=[aeiouyh])/gi, '$1$2’')
    .replace(/(fran|gar|le|re|fa)\ufffd(?=ai|on|u|ade)/gi, '$1ç')
    .replace(/\ufffd(?=re(s|nt)?(?![\p{L}\ufffd]))/gu, 'è')
    .replace(/(tr|apr|succ|acc|proc|expr|d)\ufffds(?![\p{L}\ufffd])/giu, '$1ès')
    .replace(/(^|\s)\ufffd(?=tre|tes)/g, '$1ê')
    .replace(/\ufffd/g, 'é')
}

function splitHead(raw) {
  const i = raw.search(/\r?\n\r?\n/)
  const head = i < 0 ? raw : raw.slice(0, i)
  const body = i < 0 ? '' : raw.slice(i).replace(/^\r?\n\r?\n/, '')
  const headers = {}
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/)
    if (m) headers[m[1].toLowerCase()] = m[2]
  }
  return { headers, body }
}
const param = (v, name) => v?.match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i'))?.[1]

/** Texte d'une partie (et de ses sous-parties) : text/plain d'abord, sinon text/html débarrassé des balises. */
function partText(raw, depth = 0) {
  const { headers, body } = splitHead(raw)
  const type = (headers['content-type'] || 'text/plain').toLowerCase()
  if (type.startsWith('multipart/') && depth < 5) {
    const boundary = param(headers['content-type'], 'boundary')
    if (!boundary) return { plain: '', html: '' }
    const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith('--'))
    const out = { plain: '', html: '' }
    for (const p of parts) {
      const t = partText(p.replace(/^\r?\n/, ''), depth + 1)
      if (!out.plain && t.plain) out.plain = t.plain
      if (!out.html && t.html) out.html = t.html
    }
    return out
  }
  if (/attachment/i.test(headers['content-disposition'] || '')) return { plain: '', html: '' }
  const cte = (headers['content-transfer-encoding'] || '').toLowerCase()
  const bytes = cte === 'base64' ? b64(body) : cte === 'quoted-printable' ? qp(body) : toBytes(body)
  const text = decodeCharset(bytes, param(headers['content-type'], 'charset'))
  if (type.startsWith('text/html')) return { plain: '', html: text }
  if (type.startsWith('text/plain')) return { plain: text, html: '' }
  return { plain: '', html: '' }
}

/**
 * V0.31.1 : pièces jointes (billets, factures, confirmations). Chaque fichier nommé, ou marqué « attachment » ;
 * les petites images en ligne (logos, signatures) sont laissées de côté. `data` : le contenu encore encodé.
 */
function walkFiles(raw, out = [], depth = 0) {
  const { headers, body } = splitHead(raw)
  const type = (headers['content-type'] || 'text/plain').toLowerCase()
  if (type.startsWith('multipart/') && depth < 6) {
    const boundary = param(headers['content-type'], 'boundary')
    if (!boundary) return out
    for (const p of body.split(`--${boundary}`).slice(1).filter((x) => !x.startsWith('--'))) walkFiles(p.replace(/^\r?\n/, ''), out, depth + 1)
    return out
  }
  const disp = headers['content-disposition'] || ''
  const name = decodeWords(param(disp, 'filename') || param(headers['content-type'], 'name') || '').trim()
  const attached = /attachment/i.test(disp)
  if (!name && !attached) return out
  if (/^image\//.test(type) && !attached && body.length < 40_000) return out
  const cte = (headers['content-transfer-encoding'] || '').toLowerCase()
  const size = cte === 'base64' ? Math.floor(body.replace(/\s/g, '').length * 0.75) : body.length
  out.push({ name: name || 'piece-jointe', type: type.split(';')[0].trim() || 'application/octet-stream', size, cte, data: body })
  return out
}

/** Liste des pièces jointes : { index, name, type, size }. */
export function attachmentsOf(raw) {
  return walkFiles(raw).map((f, index) => ({ index, name: f.name, type: f.type, size: f.size }))
}

/** Le fichier n° `index`, décodé : { name, type, bytes }. */
export function attachmentData(raw, index) {
  const f = walkFiles(raw)[index]
  if (!f) return null
  const bytes = f.cte === 'base64' ? b64(f.data) : f.cte === 'quoted-printable' ? qp(f.data) : toBytes(f.data)
  return { name: f.name, type: f.type, bytes }
}

// V0.31.2 : les newsletters remplissent l'aperçu de caractères invisibles (&zwnj;, espaces de largeur nulle)
export const tidy = (t) => t.replace(/&(?:zwnj|zwj|shy|lrm|rlm);|[\u200b-\u200f\u00ad\u034f\u2060\ufeff]/g, '').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

/** Message brut → expéditeur, objet, date, texte lisible (sans citations ni signature longue). */
export function parseMail(raw, max = TEXT_MAX) {
  const { headers } = splitHead(raw)
  const t = partText(raw)
  // V0.39 : du markdown simple (titres, puces, liens courts), sans reste de CSS ni adresse interminable
  let text = cleanMailText(tidy(t.plain || htmlToMarkdown(t.html)))
  // Fil de réponses : on garde le nouveau message
  const cut = text.search(/\n(?:Le .{6,80} a écrit ?:|On .{6,80} wrote:|-----Original Message-----|De ?: .+\nEnvoyé ?:)/)
  if (cut > 200) text = text.slice(0, cut).trim()
  return {
    from: mendText(decodeWords(headers.from)).replace(/\s+/g, ' ').trim(),
    subject: mendText(decodeWords(headers.subject)).replace(/\s+/g, ' ').trim(),
    date: headers.date || '',
    list: Boolean(headers['list-unsubscribe'] || /bulk|list/i.test(headers.precedence || '')),
    // Lien web de préférence ; sinon l'adresse de désabonnement (Mail s'ouvre avec la demande prête)
    unsub: headers['list-unsubscribe']?.match(/<(https:[^>]+)>/)?.[1] ?? headers['list-unsubscribe']?.match(/<(mailto:[^>]+)>/i)?.[1] ?? '',
    // V0.32 : désabonnement en un geste (RFC 8058) : l'expéditeur accepte un simple POST, sans page à ouvrir
    oneClick: /one-click/i.test(headers['list-unsubscribe-post'] || ''),
    text: text.slice(0, max),
  }
}

/** V0.39 : la version d'origine (HTML nettoyé), pour la lire telle qu'envoyée. */
export const mailHtml = (raw) => safeHtml(partText(raw).html)

// ─── Tri local (0 €) ─────────────────────────────────────────────────────────

const ACTION = /\b(colis|commande|livr|retrait|point relais|relais|consigne|locker|exp[ée]di|billets?|e-?tickets?|r[ée]servation|booking|confirm|rendez-vous|rdv|convocation|facture|[ée]ch[ée]ance|pr[ée]l[èe]vement|paiement|rembours|r[ée]silia|vol\b|flight|train|embarquement|check-?in|h[ôo]tel|concert|spectacle|match|invitation|inscription|dossier|devis|contrat|rappel|urgent|avant le|date limite|à retirer|disponible)/i

/**
 * V0.29 : tri local en trois, avant toute IA.
 * - « jarvis » : à comprendre (colis, billets, rendez-vous, factures, messages de vraies personnes) ;
 * - « aside » : mis de côté sans IA (newsletters, notifications, pubs), visible dans le Courrier ;
 * - « drop » : ignoré (expéditeurs que tu as choisi d'ignorer).
 * Tes règles passent avant tout : un motif (expéditeur, domaine ou mot de l'objet) par ligne.
 */
/** Vocabulaire marketing : une promo qui parle de « rendez-vous » ou de « commande » reste une promo. */
const PROMO = /(-\s?\d{1,2}\s?%|\bsoldes?\b|\bpromo|\boffres?\b|derni[èe]re chance|black friday|cyber monday|code promo|r[ée]duction|\bnouveaut[ée]s?\b|collection|vente priv[ée]e|jusqu'?(à|a) -|exclusivit|ne manquez pas|d[ée]couvrez|newsletter|\bdeal|flash|gratuit|free trial|unlock|premium)/i
const isPromo = (m) => PROMO.test(`${m.subject} ${m.text.slice(0, 400)}`)

/**
 * V0.32 : le tri dit pourquoi (« Pourquoi ici ? » dans le message) : la règle ou l'indice qui a décidé.
 * Déterministe, sans IA ni coût.
 */
export function triage(m, rules = {}) {
  if (!m.text && !m.subject) return { kind: 'drop', why: 'Message vide' }
  const hay = `${m.from}\n${m.subject}`.toLowerCase()
  const hit = (list) => (Array.isArray(list) ? list : []).find((p) => { const t = String(p || '').trim().toLowerCase(); return t.length >= 2 && hay.includes(t) })
  const r = (kind, why) => ({ kind, why })
  let p
  if ((p = hit(rules.important))) return r('jarvis', `Ta règle « Toujours à traiter » : ${p}`)
  if ((p = hit(rules.ignore))) return r('drop', `Ta règle « Masquer » : ${p}`)
  if ((p = hit(rules.aside))) return r('aside', `Ta règle « Toujours à lire » : ${p}`)
  const action = ACTION.test(`${m.subject} ${m.text.slice(0, 1500)}`)
  const bulk = m.list || /newsletter|promo@|marketing@|news@|offres?@|deals?@|no-?reply|noreply|info@|hello@|bonjour@/i.test(m.from)
  // V0.31.2 : envoi de masse qui ressemble à une promo → à lire, même s'il dit « rendez-vous » ou « commande »
  if (bulk && isPromo(m) && !/\b(colis|facture|billet|r[ée]servation confirm|confirmation de (commande|r[ée]servation)|exp[ée]di|livr[ée]|[àa] retirer)\b/i.test(m.subject)) return r('aside', 'Envoi en masse au ton promotionnel')
  if (/newsletter|promo@|marketing@|news@|offres?@|deals?@/i.test(m.from) && !ACTION.test(m.subject)) return r('aside', 'Adresse d’envoi de newsletter ou de promo')
  if (m.list && !ACTION.test(m.subject)) return r('aside', 'Liste de diffusion (lien de désabonnement), rien d’actionnable dans l’objet')
  if (/no-?reply|do-?not-?reply|notifications?@|info@|bonjour@|hello@/i.test(m.from) && !action) return r('aside', 'Envoi automatique (no-reply, notifications) sans action détectée')
  const word = ACTION.exec(`${m.subject} ${m.text.slice(0, 1500)}`)?.[0]
  return r('jarvis', word ? `Mot d’action repéré : « ${word.toLowerCase()} »` : bulk ? 'Envoi automatique avec une action possible' : 'Écrit par une personne')
}

/** V0.75 : l'adresse d'un robot (billetterie, facturation, livraison), jamais celle d'une personne. */
const ROBOT = /^(?:[\w.+-]*[._+-])?(?:no-?_?reply|ne-?pas-?repondre|donot-?reply|do-?not-?reply|notifications?|notify|alertes?|alerts?|mailer|automatic|auto|commandes?|orders?|factures?|facturation|billing|invoices?|billets?|billetterie|tickets?|booking|bookings|reservations?|confirmations?|livraisons?|suivi|colis|tracking|shipping|shipment|expedition|delivery|recus?|receipts?)(?:[._+-][\w.+-]*)?$/i
const FREE_MAIL = /@(?:gmail|googlemail|laposte|icloud|me|mac|outlook|hotmail|live|yahoo|orange|wanadoo|free|sfr|proton|protonmail|gmx)\.[a-z.]+$/i
const SERVICE_SUBJECT = /\b(?:colis|livr|exp[ée]di|commande|order|facture|invoice|re[çc]u\b|receipt|billets?|e-?tickets?|tickets?|r[ée]servation|booking|confirmation|embarquement|boarding|check-?in|itin[ée]raire|retrait|retirer|[ée]ch[ée]ance|pr[ée]l[èe]vement|abonnement)/i
/** Santé, banque, impôts, assurance, démarches : jamais envoyés à l'IA sans que tu le demandes. */
const PRIVATE = /\b(?:banque|bancaire|bank|cr[ée]dit|virement|relev[ée]s? de compte|imp[ôo]ts?|fiscal|urssaf|caf\b|ameli|assurance|mutuelle|sant[ée]|m[ée]dica|m[ée]decin|docteur|doctolib|h[ôo]pital|clinique|laboratoire|analyses?|ordonnance|passeport|pr[ée]fecture|visa\b|consulat)|gouv\.fr/i

/**
 * V0.75 : analysé tout seul seulement s'il vient d'un service connu (billet, facture, livraison) : adresse de robot et objet
 * sans ambiguïté. Une personne, un doute, ou un sujet privé (santé, banque, impôts…) : c'est toi qui déclenches l'analyse.
 */
export function fromService(m) {
  const adr = (/<([^>]+)>/.exec(m.from)?.[1] ?? m.from).trim().toLowerCase()
  if (!adr.includes('@') || FREE_MAIL.test(adr) || !ROBOT.test(adr.split('@')[0])) return false
  return SERVICE_SUBJECT.test(m.subject) && !PRIVATE.test(`${m.from} ${m.subject}`)
}

export const classify = (m, rules = {}) => triage(m, rules).kind

/**
 * Famille d'un message pour le tableau de bord (V0.31) : « action » (colis, facture, rendez-vous…),
 * « personne » (quelqu'un t'écrit), « newsletter » (liste de diffusion, pub), « notification » (envoi automatique).
 */
export function categoryOf(m) {
  const bulk = m.list || /newsletter|promo@|marketing@|news@|offres?@|deals?@/i.test(m.from)
  if (bulk && isPromo(m)) return 'newsletter'
  if (ACTION.test(bulk ? m.subject : `${m.subject} ${m.text.slice(0, 1500)}`)) return 'action'
  if (m.list || /newsletter|promo@|marketing@|news@|offres?@|deals?@/i.test(m.from)) return 'newsletter'
  if (/no-?reply|do-?not-?reply|notifications?@|info@|bonjour@|hello@|alert|service@|support@/i.test(m.from)) return 'notification'
  return 'personne'
}

/** Pub ou newsletter sans rien d'actionnable : écartée sans IA. */
export function worthReading(m, rules) {
  return classify(m, rules) === 'jarvis'
}

/** Boîte connue d'après l'adresse : serveur IMAP et nom affiché. */
const HOSTS = [
  [/@(gmail|googlemail)\.com$/i, 'imap.gmail.com', 'Gmail'],
  [/@laposte\.net$/i, 'imap.laposte.net', 'La Poste'],
  [/@(icloud|me|mac)\.com$/i, 'imap.mail.me.com', 'iCloud'],
  [/@(outlook|hotmail|live)\.(com|fr)$/i, 'outlook.office365.com', 'Outlook'],
  [/@(yahoo)\.(com|fr)$/i, 'imap.mail.yahoo.com', 'Yahoo'],
  [/@orange\.fr$/i, 'imap.orange.fr', 'Orange'],
  [/@free\.fr$/i, 'imap.free.fr', 'Free'],
  [/@sfr\.fr$/i, 'imap.sfr.fr', 'SFR'],
]
export function hostFor(user) {
  const h = HOSTS.find(([re]) => re.test(String(user || '').trim()))
  return h ? { host: h[1], label: h[2] } : { host: '', label: domainLabel(user) }
}

/** « moi@union.edu » → « UNION » ; « moi@exemple.fr » → « Exemple ». */
export function domainLabel(user) {
  const d = String(user || '').split('@')[1]?.split('.')[0] ?? ''
  if (!d) return 'E-mail'
  return d.length <= 5 ? d.toUpperCase() : d[0].toUpperCase() + d.slice(1)
}

/** Le dépôt dans « to-cockpit », au format d'un partage. */
export function mailEntry(m, box) {
  const head = [`E-mail reçu${m.date ? ` le ${m.date}` : ''}${box ? ` (${box})` : ''}`, `De : ${m.from}`, `Objet : ${m.subject}`].join('\n')
  return `Jarvis ${MAIL_CONSIGNE}\n---\n${head}\n\n${m.text}`
}
