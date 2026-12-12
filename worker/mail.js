/**
 * E-mails → Cockpit (V0.27) : la boîte aux lettres relève ta messagerie en IMAP toutes les 15 minutes.
 *
 * - Identifiants : secrets Cloudflare IMAP_HOST, IMAP_USER, IMAP_PASS (mot de passe d'application),
 *   IMAP_PORT facultatif (993, TLS). Rien n'est envoyé ailleurs, rien n'est marqué comme lu (BODY.PEEK).
 * - Seuls les nouveaux messages (UID au-delà du dernier relevé) sont lus, 10 au plus par passage, 200 ko
 *   au plus chacun. Premier passage : les 2 derniers jours seulement.
 * - Tri local, 0 € : pubs et newsletters sans rien d'actionnable sont écartées avant toute IA.
 * - Chaque message gardé part dans le casier « to-cockpit » au format d'un partage
 *   (« Jarvis <consigne> --- <contenu> ») : le Cockpit le comprend comme les autres partages
 *   (situation, tâches calées sur l'agenda, événements, alertes, Inbox en cas de doute).
 */

const MAX_PER_RUN = 10
const MAX_BYTES = 200 * 1024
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
      if (r.startsWith(`${tag} `)) {
        if (!/^\S+ OK/i.test(r)) throw new Error(`IMAP : ${r.slice(tag.length + 1, 120).replace(/LOGIN.*/i, 'connexion refusée')}`)
        return untagged
      }
      untagged.push(r)
    }
  }
  async close() {
    try { await this.cmd('LOGOUT') } catch { /* déjà fermée */ }
    try { this.socket.close() } catch { /* rien */ }
  }
}

const quote = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`
const imapDate = (d) => `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`

/**
 * Relève les nouveaux messages. `state` : { validity, last } (dernier UID lu).
 * Renvoie les messages bruts et le nouvel état.
 */
export async function fetchNew(socket, { user, pass }, state = {}, now = new Date()) {
  const imap = new Imap(socket)
  try {
    await imap.greet()
    await imap.cmd(`LOGIN ${quote(user)} ${quote(pass)}`)
    const sel = (await imap.cmd('EXAMINE INBOX')).join('\n')
    const validity = +(sel.match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0)
    const fresh = !state.last || state.validity !== validity
    const search = (await imap.cmd(fresh ? `UID SEARCH SINCE ${imapDate(new Date(now.getTime() - 2 * 864e5))}` : `UID SEARCH UID ${state.last + 1}:*`)).join(' ')
    const uids = (search.match(/^\* SEARCH ?(.*)$/im)?.[1] ?? '').split(/\s+/).map(Number).filter((u) => u > (fresh ? 0 : state.last)).sort((a, b) => a - b)
    const take = uids.slice(-MAX_PER_RUN)
    const messages = []
    for (const uid of take) {
      const r = (await imap.cmd(`UID FETCH ${uid} (BODY.PEEK[]<0.${MAX_BYTES}>)`)).join('\r\n')
      const i = r.indexOf('}\r\n')
      if (i < 0) continue
      messages.push({ uid, raw: r.slice(i + 3) })
    }
    const last = uids.length ? Math.max(uids[uids.length - 1], state.last ?? 0) : (fresh ? 0 : state.last)
    return { messages, state: { validity, last } }
  } finally {
    await imap.close()
  }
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

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', euro: '€' }
function htmlToText(h) {
  return h.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => `${t} (${href.slice(0, 120)})`)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m))
}

const tidy = (t) => t.replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

/** Message brut → expéditeur, objet, date, texte lisible (sans citations ni signature longue). */
export function parseMail(raw) {
  const { headers } = splitHead(raw)
  const t = partText(raw)
  let text = tidy(t.plain || htmlToText(t.html))
  // Fil de réponses : on garde le nouveau message
  const cut = text.search(/\n(?:Le .{6,80} a écrit ?:|On .{6,80} wrote:|-----Original Message-----|De ?: .+\nEnvoyé ?:)/)
  if (cut > 200) text = text.slice(0, cut).trim()
  return {
    from: decodeWords(headers.from).replace(/\s+/g, ' ').trim(),
    subject: decodeWords(headers.subject).replace(/\s+/g, ' ').trim(),
    date: headers.date || '',
    list: Boolean(headers['list-unsubscribe'] || /bulk|list/i.test(headers.precedence || '')),
    text: text.slice(0, TEXT_MAX),
  }
}

// ─── Tri local (0 €) ─────────────────────────────────────────────────────────

const ACTION = /\b(colis|commande|livr|retrait|point relais|relais|consigne|locker|exp[ée]di|billets?|e-?tickets?|r[ée]servation|booking|confirm|rendez-vous|rdv|convocation|facture|[ée]ch[ée]ance|pr[ée]l[èe]vement|paiement|rembours|r[ée]silia|vol\b|flight|train|embarquement|check-?in|h[ôo]tel|concert|spectacle|match|invitation|inscription|dossier|devis|contrat|rappel|urgent|avant le|date limite|à retirer|disponible)/i

/** Pub ou newsletter sans rien d'actionnable : écartée sans IA. */
export function worthReading(m) {
  if (!m.text && !m.subject) return false
  if (/no-?reply.*(newsletter|news|promo|marketing)|newsletter|promo@|marketing@/i.test(m.from) && !ACTION.test(m.subject)) return false
  if (m.list && !ACTION.test(`${m.subject} ${m.text.slice(0, 1500)}`)) return false
  return true
}

/** Le dépôt dans « to-cockpit », au format d'un partage. */
export function mailEntry(m) {
  const head = [`E-mail reçu${m.date ? ` le ${m.date}` : ''}`, `De : ${m.from}`, `Objet : ${m.subject}`].join('\n')
  return `Jarvis ${MAIL_CONSIGNE}\n---\n${head}\n\n${m.text}`
}
