/**
 * E-mails → Cockpit (V0.27) : la boîte aux lettres relève ta messagerie en IMAP toutes les 15 minutes.
 *
 * - Identifiants : secrets Cloudflare IMAP_USER et IMAP_PASS (mot de passe d'application), puis
 *   IMAP_USER_2 / IMAP_PASS_2, IMAP_USER_3 / IMAP_PASS_3 (V0.29) pour d'autres boîtes. Le serveur est
 *   trouvé d'après l'adresse (Gmail, La Poste, iCloud…) ; IMAP_HOST(_2…) et IMAP_PORT(_2…) facultatifs. Rien n'est envoyé ailleurs, rien n'est marqué comme lu (BODY.PEEK).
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
      const lit = r.match(/\{(\d+)\}\r\n/)
      if (!lit) continue
      // Le littéral fait exactement N octets : on s'arrête là (pas la parenthèse de fin de réponse)
      const at = lit.index + lit[0].length
      messages.push({ uid, raw: r.slice(at, at + Number(lit[1])) })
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

/**
 * V0.29 : tri local en trois, avant toute IA.
 * - « jarvis » : à comprendre (colis, billets, rendez-vous, factures, messages de vraies personnes) ;
 * - « aside » : mis de côté sans IA (newsletters, notifications, pubs), visible dans le Courrier ;
 * - « drop » : ignoré (expéditeurs que tu as choisi d'ignorer).
 * Tes règles passent avant tout : un motif (expéditeur, domaine ou mot de l'objet) par ligne.
 */
export function classify(m, rules = {}) {
  if (!m.text && !m.subject) return 'drop'
  const hay = `${m.from}\n${m.subject}`.toLowerCase()
  const hit = (list) => (Array.isArray(list) ? list : []).some((p) => { const t = String(p || '').trim().toLowerCase(); return t.length >= 2 && hay.includes(t) })
  if (hit(rules.important)) return 'jarvis'
  if (hit(rules.ignore)) return 'drop'
  if (hit(rules.aside)) return 'aside'
  const action = ACTION.test(`${m.subject} ${m.text.slice(0, 1500)}`)
  if (/newsletter|promo@|marketing@|news@|offres?@|deals?@/i.test(m.from) && !ACTION.test(m.subject)) return 'aside'
  if (m.list && !action) return 'aside'
  if (/no-?reply|do-?not-?reply|notifications?@|info@|bonjour@|hello@/i.test(m.from) && !action) return 'aside'
  return 'jarvis'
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
  return h ? { host: h[1], label: h[2] } : { host: '', label: String(user || '').split('@')[1] || 'E-mail' }
}

/** Un message mis de côté : seulement l'en-tête et un extrait, pour le Courrier (aucune IA). */
export const ASIDE_HEADER = 'COCKPIT-MAIL/1'
export function asideEntry(m, box, id) {
  return `${ASIDE_HEADER}\n${JSON.stringify({ id, box, from: m.from, subject: m.subject, date: m.date, snippet: m.text.replace(/\s+/g, ' ').slice(0, 400) })}`
}

/** Le dépôt dans « to-cockpit », au format d'un partage. */
export function mailEntry(m, box) {
  const head = [`E-mail reçu${m.date ? ` le ${m.date}` : ''}${box ? ` (${box})` : ''}`, `De : ${m.from}`, `Objet : ${m.subject}`].join('\n')
  return `Jarvis ${MAIL_CONSIGNE}\n---\n${head}\n\n${m.text}`
}
