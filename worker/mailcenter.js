/**
 * Centre e-mails (V0.31) : la boîte aux lettres relève tes boîtes, garde un index de chaque message
 * (expéditeur, objet, extrait, famille) et agit dedans à ta demande.
 *
 *   POST /mail/probe             (V0.31.1) vérifie chaque boîte maintenant (connexion seule) puis renvoie l'état
 *   GET  /mail/status            boîtes configurées, dernière relève, erreur éventuelle
 *   POST /mail/check             relève maintenant
 *   GET  /mail/list?view=…       messages indexés (todo, important, aside, done, all) + compteurs + gros expéditeurs
 *   POST /mail/read   { id }     le message complet (lu sur le serveur, rien n'est marqué lu)
 *   POST /mail/attachment { id, index }   (V0.31.1) une pièce jointe décodée (base64), jusqu'à 6 Mo
 *   GET  /mail/suggest           (V0.31.2) règles suggérées d'après tes gestes
 *   GET|POST /mail/guide         (V0.31.2) tes consignes pour l'IA + tes dernières corrections
 *   POST /mail/act    { ids, action, folder? }   trash | archive | move | seen | analyse | keep | restore
 *   POST /mail/sender { sender, action, rule? }   la même action sur tous les messages d'un expéditeur (+ règle)
 *   GET  /mail/folders?acc=…     dossiers de la boîte (pour « Ranger dans… »)
 *   GET|POST /mail/rules         règles de tri ; GET|POST /mail/prefs { auto }
 *   POST /mail/google/start      lien de connexion Google (compte d'école ou d'entreprise, sans mot de passe)
 *   GET  /oauth/google/callback  (public) retour de Google : le compte est enregistré
 *   POST /mail/google/remove { user }
 *
 * Analyse IA : seulement les messages « pour Jarvis » (si l'analyse automatique est active) et ceux que tu
 * envoies toi-même. Supprimer = mettre dans la corbeille de la boîte : rien n'est effacé pour de bon.
 */
import { publishFile } from './files.js'
import { applyAction, attachmentData, attachmentsOf, categoryOf, classify, tidy, domainLabel, fetchFull, fetchNew, hostFor, listFolders, mailEntry, openImap, parseMail } from './mail.js'

const KEEP_DAYS = 90
// V0.31.2 : la méthode du Cockpit (GTD + Inbox Zero + courrier gris) :
//   À traiter (sas)   : messages qui peuvent demander quelque chose, pas encore décidés
//   À faire           : messages projetés (tâche, événement…) ou que tu gardes pour agir, jusqu'à l'archive
//   À lire            : newsletters, promos, notifications : rien à faire, lus quand tu veux
//   Archivés          : traités, rangés, supprimés ou signalés
const VIEWS = {
  todo: "state = 'new' AND kind = 'jarvis'",
  important: "state IN ('sent','kept')",
  aside: "state = 'new' AND kind = 'aside'",
  done: "state IN ('archived','trashed','moved','spam')",
  all: "state <> 'ignored'",
}
const ACTIONS = new Set(['trash', 'archive', 'move', 'seen', 'analyse', 'keep', 'restore', 'spam', 'toRead', 'toInbox'])
const json = (reply, v, status = 200) => reply(JSON.stringify(v), status, 'application/json; charset=utf-8')

// ─── État ────────────────────────────────────────────────────────────────────

const ready = new WeakSet()
async function ensure(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS mail_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run()
  // Le casier où partent les e-mails pour Jarvis (même table que la boîte aux lettres)
  await db.prepare('CREATE TABLE IF NOT EXISTS entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, box TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL)').run()
  await db.prepare("CREATE TABLE IF NOT EXISTS mail_msgs (id TEXT PRIMARY KEY, acc TEXT NOT NULL, box TEXT, uid INTEGER NOT NULL, validity INTEGER NOT NULL, at TEXT, from_ TEXT, sender TEXT, subject TEXT, snippet TEXT, kind TEXT, cat TEXT, unsub TEXT, seen INTEGER DEFAULT 0, state TEXT NOT NULL DEFAULT 'new', folder TEXT, updated TEXT)").run()
  await db.prepare('CREATE INDEX IF NOT EXISTS mail_msgs_state ON mail_msgs (state, at)').run()
  ready.add(db)
}

export async function mailState(db, k = 'imap') {
  await ensure(db)
  const row = await db.prepare('SELECT v FROM mail_state WHERE k = ?').bind(k).first()
  try { return row ? JSON.parse(row.v) : {} } catch { return {} }
}
export async function saveMailState(db, k, st) {
  await ensure(db)
  await db.prepare('INSERT INTO mail_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(st)).run()
}

/** « Léa <lea@ex.fr> » → « lea@ex.fr » ; envoi automatique (no-reply, news…) → son domaine. */
export function senderKey(from) {
  const addr = (String(from).match(/<([^>]+)>/)?.[1] ?? String(from)).trim().toLowerCase()
  const [local, domain] = addr.split('@')
  if (!domain) return addr
  return /^(no-?reply|noreply|do-?not-?reply|notifications?|news(letter)?|info|hello|bonjour|marketing|promo|offres?)/.test(local) ? domain.replace(/^(mail|e|email|news|info)\./, '') : addr
}

// ─── Comptes ─────────────────────────────────────────────────────────────────

const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'

/** Jeton d'accès Google à partir du jeton de renouvellement (valable une heure, jamais stocké). */
async function googleAccess(env, refresh, fetchImpl) {
  const res = await fetchImpl(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: refresh, grant_type: 'refresh_token' }),
  })
  const data = await res.json().catch(() => ({}))
  // 5xx : Google en panne (pas ta faute) ; 4xx (invalid_grant…) : autorisation retirée ou expirée, à refaire
  if (res.status >= 500) throw new Error(`Google injoignable (erreur ${res.status}) : nouvel essai automatique`)
  if (!res.ok || !data.access_token) throw new Error(`Google refuse la connexion (${data.error || res.status}) : reconnecte le compte dans E-mails › ⚙︎`)
  return data.access_token
}

/**
 * Les boîtes : IMAP_USER/IMAP_PASS puis _2, _3, _4 (mot de passe), et les comptes Google connectés
 * depuis le Cockpit (V0.31, gardés dans la base).
 */
export async function mailAccounts(env, fetchImpl = fetch) {
  const out = []
  for (const suffix of ['', '_2', '_3', '_4']) {
    const user = env[`IMAP_USER${suffix}`], pass = env[`IMAP_PASS${suffix}`]
    if (!user || !pass) continue
    const known = hostFor(user)
    out.push({ suffix, key: `imap${suffix}`, user, secret: pass, host: env[`IMAP_HOST${suffix}`] || known.host, port: Number(env[`IMAP_PORT${suffix}`]) || 993, label: known.label, auth: async () => ({ user, pass }) })
  }
  if (env.DB) {
    const g = await mailState(env.DB, 'google')
    for (const a of g.accounts ?? []) {
      out.push({ suffix: '', key: `g:${a.user}`, user: a.user, secret: a.refresh, host: 'imap.gmail.com', port: 993, label: hostFor(a.user).host ? 'Gmail' : domainLabel(a.user), google: true, auth: async () => ({ user: a.user, token: await googleAccess(env, a.refresh, fetchImpl) }) })
    }
  }
  return out
}

const connector = async (connectImpl) => connectImpl ?? (await import('cloudflare:sockets')).connect
const opener = (connect, acc) => () => connect({ hostname: acc.host, port: acc.port }, { secureTransport: 'on', allowHalfOpen: false })

/** iCloud accepte le nom court ou l'adresse complète selon les comptes : on essaie les deux. */
async function withLogin(acc, run) {
  const auth = await acc.auth()
  const icloud = /mail\.me\.com$/.test(acc.host) && acc.user.includes('@') && !auth.token
  if (!icloud) return run(auth)
  try { return await run({ ...auth, user: acc.user.split('@')[0] }) } catch (e) {
    if (!/AUTH|LOGIN|NO /i.test(String(e?.message))) throw e
    return run(auth)
  }
}
const hide = (e, acc) => String(e && e.message ? e.message : e).replaceAll(acc.secret, '•••').slice(0, 200)

// ─── État des boîtes (V0.31.1) ──────────────────────────────────────────────

/**
 * D'où vient une panne : « auth » = de ton côté (mot de passe changé, mot de passe d'app révoqué,
 * autorisation Google retirée) ; « service » = du fournisseur ou du réseau (rien à faire, ça repart seul) ;
 * « config » = un réglage manque.
 */
export function diagnose(message) {
  const m = String(message ?? '')
  if (/Serveur inconnu|IMAP_HOST/i.test(m)) return 'config'
  if (/AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|Invalid credentials|LOGIN failed|authentication failed|Web login required|Application-specific password|password|mot de passe|\bNO\b[^\n]*(LOGIN|AUTH)|Google refuse|invalid_grant|revoked|unauthorized_client|invalid_client/i.test(m)) return 'auth'
  return 'service'
}

/** Note le résultat d'une connexion : dernière réussite, dernier essai, début de la panne. */
function health(st, now, error) {
  const at = now.toISOString()
  if (!error) { const { error: _e, kind: _k, since: _s, ...rest } = st; return { ...rest, okAt: at, checkedAt: at } }
  return { ...st, checkedAt: at, error, kind: diagnose(error), since: st.error ? (st.since ?? at) : at }
}

const PROBE_MS = 12_000
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new Error(`Pas de réponse du serveur en ${ms / 1000} s`)), ms))])

/** Vérifie chaque boîte maintenant (connexion + identifiants, rien n'est lu) et enregistre son état. */
export async function probeMail(env, connectImpl, now = new Date(), fetchImpl = fetch) {
  const accounts = await mailAccounts(env, fetchImpl)
  const connect = await connector(connectImpl)
  await Promise.all(accounts.map(async (acc) => {
    const st = await mailState(env.DB, acc.key)
    let error = ''
    if (!acc.host) error = `Serveur inconnu : ajoute le secret IMAP_HOST${acc.suffix}`
    else {
      try { await withTimeout(withLogin(acc, async (auth) => { const imap = await openImap(opener(connect, acc)(), auth); await imap.close() }), PROBE_MS) } catch (e) { error = hide(e, acc) }
    }
    await saveMailState(env.DB, acc.key, health(st, now, error))
  }))
}

// ─── Relève ──────────────────────────────────────────────────────────────────

function isoDate(d, fallback) {
  const t = Date.parse(d)
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback
}

async function pollAccount(env, acc, rules, prefs, connect, now, fetchImpl) {
  const st = await mailState(env.DB, acc.key)
  if (!acc.host) return { box: acc.label, read: 0, kept: 0, aside: 0, error: `Serveur inconnu : ajoute le secret IMAP_HOST${acc.suffix}` }
  const open = opener(connect, acc)
  try {
    const got = await withLogin(acc, (auth) => fetchNew(open(), auth, st.imap, now))
    let kept = 0, aside = 0
    const toAnalyse = []
    for (const { uid, raw, seen } of got.messages) {
      const m = parseMail(raw)
      const kind = classify(m, rules)
      const id = `${acc.key}:${got.state.validity}:${uid}`
      const state = kind === 'drop' ? 'ignored' : 'new'
      await env.DB.prepare('INSERT OR IGNORE INTO mail_msgs (id, acc, box, uid, validity, at, from_, sender, subject, snippet, kind, cat, unsub, seen, state, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, acc.key, acc.label, uid, got.state.validity, isoDate(m.date, now.toISOString()), m.from, senderKey(m.from), m.subject, m.text.replace(/\s+/g, ' ').slice(0, 300), kind, categoryOf(m), m.unsub || '', seen ? 1 : 0, state, now.toISOString()).run()
      if (kind === 'jarvis') { kept++; if (prefs.auto !== false) toAnalyse.push(uid) }
      else if (kind === 'aside') aside++
    }
    // Les messages « pour Jarvis » partent entiers (le début lu à la relève peut n'être que du code HTML)
    if (toAnalyse.length) await sendToJarvis(env, acc, open, toAnalyse.map((uid) => ({ uid, validity: got.state.validity, id: `${acc.key}:${got.state.validity}:${uid}` })), now)
    await saveMailState(env.DB, acc.key, health({ ...st, imap: got.state, at: now.toISOString(), read: (st.read ?? 0) + got.messages.length, kept: (st.kept ?? 0) + kept, aside: (st.aside ?? 0) + aside }, now, ''))
    return { box: acc.label, read: got.messages.length, kept, aside }
  } catch (e) {
    const error = hide(e, acc)
    await saveMailState(env.DB, acc.key, health({ ...st, at: now.toISOString() }, now, error))
    return { box: acc.label, read: 0, kept: 0, aside: 0, error }
  }
}

/**
 * V0.31.2 : ce que tu as appris à Jarvis sur tes e-mails (consignes écrites dans ⚙︎ et dernières corrections)
 * part avec chaque message analysé : quelques lignes, pour un tri qui te ressemble sans rien coûter de plus.
 */
async function withGuidance(db, entry) {
  const g = await mailState(db, 'guide')
  const lessons = (g.lessons ?? []).slice(-12)
  const lines = [
    ...(g.text?.trim() ? [`Mes consignes pour mes e-mails : ${g.text.trim().slice(0, 600)}`] : []),
    ...(lessons.length ? ['Mes corrections récentes (fais pareil pour les messages semblables) :', ...lessons.map((l) => `- ${l.from} « ${l.subject} » → ${LESSON_LABEL[l.verdict] ?? l.verdict}`)] : []),
  ]
  return lines.length ? `${entry}\n\n${lines.join('\n')}` : entry
}

const LESSON_LABEL = { toRead: 'à lire, rien à faire (newsletter, promo)', toInbox: 'important, à traiter', spam: 'indésirable', nothing: 'rien à faire' }

/** V0.31.1 : Jarvis sait quelles pièces jointes accompagnent le message (à ranger depuis E-mails). */
function withFiles(entry, raw, id) {
  const files = attachmentsOf(raw)
  if (!files.length) return entry
  // Dernière ligne lue par le Cockpit (pas par l'IA) : il joint lui-même les fichiers à l'événement ou à la tâche créés
  const ref = `[cockpit-mail ${id} ${files.map((f) => `${f.index}:${encodeURIComponent(f.type)}:${encodeURIComponent(f.name)}`).join(' ')}]`
  return `${entry}\n\nPièces jointes : ${files.map((f) => f.name).join(', ')} (le Cockpit les joint à l'événement ou à la tâche que tu crées)\n${ref}`
}

/** Dépose les messages entiers dans to-cockpit, au format d'un partage : Jarvis les comprend à l'ouverture. */
async function sendToJarvis(env, acc, open, msgs, now) {
  const full = await withLogin(acc, (auth) => fetchFull(open(), auth, { uids: msgs.map((x) => x.uid), validity: msgs[0].validity }))
  let n = 0
  for (const x of msgs) {
    const raw = full.get(x.uid)
    if (!raw) continue
    await env.DB.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', now.toISOString(), withFiles(await withGuidance(env.DB, mailEntry(parseMail(raw), acc.label)), raw, x.id)).run()
    await env.DB.prepare("UPDATE mail_msgs SET state = 'sent', updated = ? WHERE id = ?").bind(now.toISOString(), x.id).run()
    n++
  }
  return n
}

/** Relève chaque boîte : messages lus, gardés pour Jarvis, mis de côté, et l'erreur éventuelle. */
export async function pollMail(env, connectImpl, now = new Date(), fetchImpl = fetch) {
  const accounts = await mailAccounts(env, fetchImpl)
  if (!accounts.length) return { configured: false }
  const rules = await mailState(env.DB, 'rules')
  const prefs = await mailState(env.DB, 'prefs')
  const connect = await connector(connectImpl)
  const boxes = []
  for (const acc of accounts) boxes.push(await pollAccount(env, acc, rules, prefs, connect, now, fetchImpl))
  await env.DB.prepare('DELETE FROM mail_msgs WHERE at < ?').bind(new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()).run()
  const sum = (k) => boxes.reduce((n, b) => n + b[k], 0)
  const error = boxes.find((b) => b.error)?.error
  return { configured: true, read: sum('read'), kept: sum('kept'), aside: sum('aside'), ...(accounts.length > 1 ? { boxes } : {}), ...(error ? { error } : {}) }
}

// ─── Actions ─────────────────────────────────────────────────────────────────

const rowsFor = async (db, ids) => {
  const clean = ids.filter((x) => typeof x === 'string').slice(0, 200)
  if (!clean.length) return []
  const { results = [] } = await db.prepare(`SELECT * FROM mail_msgs WHERE id IN (${clean.map(() => '?').join(',')})`).bind(...clean).all()
  return results
}

/** Applique une action à des messages de l'index, boîte par boîte, une connexion chacune. */
export async function actOn(env, ids, action, folder, connectImpl, fetchImpl = fetch, now = new Date()) {
  if (!ACTIONS.has(action)) throw new Error('Action inconnue')
  const rows = await rowsFor(env.DB, ids)
  const accounts = await mailAccounts(env, fetchImpl)
  const done = [], failed = []
  const byAcc = new Map()
  for (const r of rows) byAcc.set(r.acc, [...(byAcc.get(r.acc) ?? []), r])
  for (const [key, list] of byAcc) {
    const acc = accounts.find((a) => a.key === key)
    const mark = async (state) => {
      for (const r of list) await env.DB.prepare('UPDATE mail_msgs SET state = ?, updated = ? WHERE id = ?').bind(state, now.toISOString(), r.id).run()
      done.push(...list.map((r) => r.id))
    }
    if (action === 'keep') { await mark('kept'); continue }
    if (action === 'restore') { await mark('new'); continue }
    // V0.31.2 : reclasser apprend à Jarvis (exemples joints aux prochaines analyses)
    if (action === 'toRead' || action === 'toInbox') {
      for (const r of list) await env.DB.prepare("UPDATE mail_msgs SET kind = ?, state = 'new', updated = ? WHERE id = ?").bind(action === 'toRead' ? 'aside' : 'jarvis', now.toISOString(), r.id).run()
      await learn(env.DB, list, action)
      done.push(...list.map((r) => r.id))
      continue
    }
    if (!acc) { failed.push(...list.map((r) => ({ id: r.id, error: 'Boîte retirée' }))); continue }
    const open = opener(await connector(connectImpl), acc)
    try {
      // Une même boîte peut avoir changé d'UIDVALIDITY entre deux relèves : on agit par lot homogène
      const byValidity = new Map()
      for (const r of list) byValidity.set(r.validity, [...(byValidity.get(r.validity) ?? []), r])
      for (const [validity, part] of byValidity) {
        if (action === 'analyse') {
          const n = await sendToJarvis(env, acc, open, part.map((r) => ({ uid: r.uid, validity, id: r.id })), now)
          if (n) done.push(...part.map((r) => r.id))
          continue
        }
        const r = await withLogin(acc, async (auth) => {
          const imap = await openImap(open(), auth)
          try { return await applyAction(imap, { uids: part.map((x) => x.uid), validity, action, folder }) } finally { await imap.close() }
        })
        if (action === 'spam') await learn(env.DB, part, 'spam')
        const state = action === 'seen' ? null : action === 'trash' ? 'trashed' : action === 'archive' ? 'archived' : action === 'spam' ? 'spam' : 'moved'
        for (const x of part) {
          if (state) await env.DB.prepare('UPDATE mail_msgs SET state = ?, folder = ?, updated = ? WHERE id = ?').bind(state, r.folder, now.toISOString(), x.id).run()
          else await env.DB.prepare('UPDATE mail_msgs SET seen = 1, updated = ? WHERE id = ?').bind(now.toISOString(), x.id).run()
        }
        done.push(...part.map((x) => x.id))
      }
    } catch (e) {
      failed.push(...list.filter((r) => !done.includes(r.id)).map((r) => ({ id: r.id, error: hide(e, acc) })))
    }
  }
  return { done, failed }
}

/** Garde les 30 dernières corrections (expéditeur, objet, verdict) : elles guident l'IA et suggèrent des règles. */
async function learn(db, rows, verdict) {
  const g = await mailState(db, 'guide')
  const lessons = [...(g.lessons ?? []), ...rows.map((r) => ({ from: String(r.from_ || r.sender).slice(0, 80), sender: r.sender, subject: String(r.subject || '').slice(0, 90), verdict }))].slice(-30)
  await saveMailState(db, 'guide', { ...g, lessons })
}

/**
 * V0.31.2 : règles suggérées d'après tes gestes (jamais appliquées sans toi) :
 * un expéditeur que tu as 2 fois reclassé, archivé, mis à la corbeille ou signalé sans rien en faire.
 */
export async function suggestRules(db) {
  await ensure(db)
  const rules = await mailState(db, 'rules')
  const known = new Set([...(rules.important ?? []), ...(rules.aside ?? []), ...(rules.ignore ?? [])].map((x) => String(x).toLowerCase()))
  const g = await mailState(db, 'guide')
  const votes = new Map()
  const vote = (sender, kind, name) => {
    if (!sender || known.has(sender)) return
    const v = votes.get(sender) ?? { sender, name, important: 0, aside: 0, ignore: 0 }
    v[kind]++; votes.set(sender, v)
  }
  for (const l of g.lessons ?? []) vote(l.sender, l.verdict === 'toInbox' ? 'important' : l.verdict === 'spam' ? 'ignore' : 'aside', l.from)
  const { results = [] } = await db.prepare("SELECT sender, MAX(from_) AS name, SUM(state IN ('trashed','archived') AND kind = 'aside') AS cleaned, SUM(state = 'sent') AS analysed FROM mail_msgs GROUP BY sender").all()
  for (const r of results) {
    for (let i = 0; i < (r.cleaned ?? 0); i++) vote(r.sender, 'aside', r.name)
    for (let i = 0; i < (r.analysed ?? 0); i++) vote(r.sender, 'important', r.name)
  }
  const out = []
  for (const v of votes.values()) {
    const kind = ['ignore', 'important', 'aside'].find((k) => v[k] >= 2)
    if (kind) out.push({ sender: v.sender, name: v.name, kind, n: v[kind] })
  }
  return out.sort((a, b) => b.n - a.n).slice(0, 8)
}

// ─── Lecture ─────────────────────────────────────────────────────────────────

const ROW = (r) => ({ id: r.id, acc: r.acc, box: r.box, at: r.at, from: r.from_, sender: r.sender, subject: r.subject, snippet: tidy(r.snippet || '').replace(/\s+/g, ' '), kind: r.kind, cat: r.cat, unsub: r.unsub || undefined, seen: Boolean(r.seen), state: r.state, folder: r.folder || undefined })

export async function listMail(db, { view = 'todo', acc = '', limit = 200 } = {}) {
  await ensure(db)
  const where = VIEWS[view] ?? VIEWS.todo
  const accSql = acc ? ' AND acc = ?' : ''
  const { results = [] } = await db.prepare(`SELECT * FROM mail_msgs WHERE ${where}${accSql} ORDER BY at DESC LIMIT ?`).bind(...(acc ? [acc] : []), Math.min(Number(limit) || 200, 500)).all()
  const counts = {}
  for (const [k, w] of Object.entries(VIEWS)) counts[k] = (await db.prepare(`SELECT COUNT(*) AS n FROM mail_msgs WHERE ${w}`).first())?.n ?? 0
  // Les gros expéditeurs encore dans la boîte : de quoi faire le ménage en un geste
  const { results: senders = [] } = await db.prepare("SELECT sender, MAX(from_) AS name, COUNT(*) AS n, MAX(unsub) AS unsub FROM mail_msgs WHERE state = 'new' AND kind = 'aside' GROUP BY sender HAVING n >= 2 ORDER BY n DESC LIMIT 12").all()
  const week = new Date(Date.now() - 7 * 864e5).toISOString()
  const stats = (await db.prepare("SELECT COUNT(*) AS received, SUM(kind = 'jarvis') AS important, SUM(state = 'sent') AS analysed, SUM(state = 'trashed') AS trashed, SUM(state = 'archived') AS archived FROM mail_msgs WHERE at >= ? AND state <> 'ignored'").bind(week).first()) ?? {}
  return { messages: results.map(ROW), counts, senders: senders.map((s) => ({ sender: s.sender, name: s.name, n: s.n, unsub: s.unsub || undefined })), week: { received: stats.received ?? 0, important: stats.important ?? 0, analysed: stats.analysed ?? 0, trashed: stats.trashed ?? 0, archived: stats.archived ?? 0 } }
}

async function readOne(env, id, connectImpl, fetchImpl) {
  const [r] = await rowsFor(env.DB, [id])
  if (!r) throw new Error('Message inconnu')
  const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === r.acc)
  if (!acc) throw new Error('Boîte retirée')
  const connect = await connector(connectImpl)
  const full = await withLogin(acc, (auth) => fetchFull(opener(connect, acc)(), auth, { uids: [r.uid], validity: r.validity }))
  const raw = full.get(r.uid)
  if (!raw) throw new Error('Message introuvable : déplacé ou supprimé depuis')
  const m = parseMail(raw)
  return { ...ROW(r), text: m.text, attachments: attachmentsOf(raw) }
}

const ATTACH_MAX = 6 * 1024 * 1024
/** V0.31.1 : une pièce jointe, lue à la demande (jusqu'à 6 Mo), pour la ranger dans un projet du Cockpit. */
async function readAttachment(env, id, index, connectImpl, fetchImpl, origin = '', publish = false) {
  const [r] = await rowsFor(env.DB, [id])
  if (!r) throw new Error('Message inconnu')
  const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === r.acc)
  if (!acc) throw new Error('Boîte retirée')
  const connect = await connector(connectImpl)
  const full = await withLogin(acc, (auth) => fetchFull(opener(connect, acc)(), auth, { uids: [r.uid], validity: r.validity, max: Math.ceil(ATTACH_MAX * 1.4) }))
  const raw = full.get(r.uid)
  if (!raw) throw new Error('Message introuvable : déplacé ou supprimé depuis')
  const f = attachmentData(raw, index)
  if (!f || !f.bytes.length) throw new Error('Pièce jointe introuvable (trop lourde ?)')
  let bin = ''
  for (let i = 0; i < f.bytes.length; i += 0x8000) bin += String.fromCharCode(...f.bytes.subarray(i, i + 0x8000))
  // V0.31.2 : lien privé pour l'ouvrir depuis l'événement du Calendrier (billet de bus, de train…)
  const fid = publish ? await publishFile(env.DB, f) : null
  return { name: f.name, type: f.type, size: f.bytes.length, data: btoa(bin), ...(fid ? { url: `${origin}/f/${fid}` } : {}) }
}

// ─── Connexion Google (comptes d'école ou d'entreprise) ──────────────────────

const STATE_TTL = 15 * 60 * 1000
function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function googleStart(env, origin, hint) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error('Ajoute d’abord les secrets GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET (guide e-mails)')
  const state = randomState()
  const pending = (await mailState(env.DB, 'oauthState')).pending ?? {}
  const now = Date.now()
  for (const [k, t] of Object.entries(pending)) if (now - t > STATE_TTL) delete pending[k]
  pending[state] = now
  await saveMailState(env.DB, 'oauthState', { pending })
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/oauth/google/callback`,
    response_type: 'code',
    scope: 'https://mail.google.com/ openid email',
    access_type: 'offline',
    prompt: 'consent',
    state,
    ...(hint ? { login_hint: String(hint).slice(0, 120) } : {}),
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`
}

const page = (title, text, status = 200) => new Response(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>body{font:17px/1.45 -apple-system,system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#1c1c1e}@media (prefers-color-scheme:dark){body{background:#000;color:#f2f2f7}}h1{font-size:24px}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer' } })
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** Retour de Google : vérifie l'état, échange le code, enregistre le compte (jeton de renouvellement). */
export async function googleCallback(env, url, fetchImpl = fetch) {
  const state = url.searchParams.get('state') || ''
  const code = url.searchParams.get('code') || ''
  if (url.searchParams.get('error')) return page('Connexion annulée', `Google a répondu « ${esc(url.searchParams.get('error'))} ». Si ton école bloque les applications extérieures, garde le transfert vers La Poste (guide e-mails).`, 400)
  const st = await mailState(env.DB, 'oauthState')
  const at = st.pending?.[state]
  if (!state || !at || Date.now() - at > STATE_TTL) return page('Lien expiré', 'Relance la connexion depuis le Cockpit (Réglages › Jarvis › E-mails).', 400)
  delete st.pending[state]
  await saveMailState(env.DB, 'oauthState', st)
  const res = await fetchImpl(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, code, redirect_uri: `${url.origin}/oauth/google/callback`, grant_type: 'authorization_code' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.refresh_token) return page('Connexion refusée', `Google n'a pas donné d'accès durable (${esc(data.error || res.status)}). Vérifie que l'application est « En production » dans Google Cloud, puis recommence.`, 400)
  let user = ''
  try { user = JSON.parse(atob(String(data.id_token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email } catch { /* rien */ }
  if (!user) return page('Connexion incomplète', 'Google n’a pas indiqué l’adresse du compte. Recommence en autorisant l’accès à ton adresse e-mail.', 400)
  const g = await mailState(env.DB, 'google')
  const accounts = (g.accounts ?? []).filter((a) => a.user !== user)
  accounts.push({ user, refresh: data.refresh_token, at: new Date().toISOString() })
  await saveMailState(env.DB, 'google', { accounts })
  return page('Boîte connectée ✓', `${esc(user)} est relevée par le Cockpit à partir de maintenant (toutes les 15 minutes). Tu peux fermer cette page et revenir au Cockpit.`)
}

// ─── Routes ──────────────────────────────────────────────────────────────────

export async function handleMail(request, env, path, url, reply, fetchImpl = fetch, connectImpl) {
  const body = async () => { try { return await request.json() } catch { return null } }
  const post = request.method === 'POST'
  if (path === '/mail/status' || path === '/mail/probe') {
    if (path === '/mail/probe') {
      if (!post) return reply('Méthode refusée', 405)
      await probeMail(env, connectImpl, new Date(), fetchImpl)
    }
    const accounts = await mailAccounts(env, fetchImpl)
    const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
    if (!accounts.length) return json(reply, { configured: false, google })
    const boxes = []
    let read = 0, kept = 0, aside = 0, at = ''
    for (const acc of accounts) {
      const st = await mailState(env.DB, acc.key)
      read += st.read ?? 0; kept += st.kept ?? 0; aside += st.aside ?? 0
      if ((st.at ?? '') > at) at = st.at
      const error = acc.host ? st.error : 'Serveur inconnu : ajoute le secret IMAP_HOST' + acc.suffix
      const state = error ? (acc.host ? (st.kind ?? diagnose(error)) : 'config') : st.okAt || st.at ? 'ok' : 'unknown'
      boxes.push({ key: acc.key, box: acc.label, user: acc.user, ...(acc.google ? { google: true } : {}), at: st.at, read: st.read ?? 0, kept: st.kept ?? 0, aside: st.aside ?? 0, state, ...(st.okAt ? { okAt: st.okAt } : {}), ...(st.checkedAt ? { checkedAt: st.checkedAt } : {}), ...(error ? { error, since: st.since ?? st.checkedAt } : {}) })
    }
    const error = boxes.find((x) => x.error)?.error
    const prefs = await mailState(env.DB, 'prefs')
    return json(reply, { configured: true, google, auto: prefs.auto !== false, at, read, kept, aside, boxes, ...(error ? { error } : {}) })
  }
  if (path === '/mail/check') {
    if (!post) return reply('Méthode refusée', 405)
    return json(reply, await pollMail(env, connectImpl, new Date(), fetchImpl))
  }
  if (path === '/mail/list') return json(reply, await listMail(env.DB, { view: url.searchParams.get('view') ?? 'todo', acc: url.searchParams.get('acc') ?? '', limit: url.searchParams.get('limit') ?? 200 }))
  if (path === '/mail/read') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    try { return json(reply, await readOne(env, String(input?.id ?? ''), connectImpl, fetchImpl)) } catch (e) { return reply(String(e?.message ?? e), 422) }
  }
  if (path === '/mail/suggest') return json(reply, { suggestions: await suggestRules(env.DB) })
  if (path === '/mail/guide') {
    const g = await mailState(env.DB, 'guide')
    if (post) {
      const input = await body()
      const text = String(input?.text ?? '').slice(0, 1200)
      await saveMailState(env.DB, 'guide', { ...g, text, ...(input?.forget ? { lessons: [] } : {}) })
      return json(reply, { text, lessons: input?.forget ? [] : (g.lessons ?? []) })
    }
    return json(reply, { text: g.text ?? '', lessons: g.lessons ?? [] })
  }
  if (path === '/mail/attachment') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    try { return json(reply, await readAttachment(env, String(input?.id ?? ''), Number(input?.index ?? 0), connectImpl, fetchImpl, url.origin, input?.publish === true)) } catch (e) { return reply(String(e?.message ?? e), 422) }
  }
  if (path === '/mail/act') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    if (!Array.isArray(input?.ids) || !ACTIONS.has(input?.action)) return reply('Demande invalide', 400)
    if (input.action === 'move' && !input.folder) return reply('Dossier manquant', 400)
    return json(reply, await actOn(env, input.ids, input.action, input.folder, connectImpl, fetchImpl))
  }
  if (path === '/mail/sender') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    const sender = String(input?.sender ?? '').trim().toLowerCase()
    if (sender.length < 3 || !['trash', 'archive', 'seen', 'keep'].includes(input?.action)) return reply('Demande invalide', 400)
    await ensure(env.DB)
    const { results = [] } = await env.DB.prepare("SELECT id FROM mail_msgs WHERE sender = ? AND state IN ('new','sent')").bind(sender).all()
    const r = await actOn(env, results.map((x) => x.id), input.action, undefined, connectImpl, fetchImpl)
    if (['aside', 'ignore', 'important'].includes(input?.rule)) await addRule(env.DB, input.rule, sender)
    return json(reply, { ...r, rule: input?.rule ?? null })
  }
  if (path === '/mail/folders') {
    const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === url.searchParams.get('acc'))
    if (!acc) return reply('Boîte inconnue', 404)
    const connect = await connector(connectImpl)
    try {
      const folders = await withLogin(acc, async (auth) => {
        const imap = await openImap(opener(connect, acc)(), auth)
        try { return await listFolders(imap) } finally { await imap.close() }
      })
      return json(reply, { folders: folders.filter((f) => !/^inbox$/i.test(f.name) && !['trash', 'junk', 'sent', 'drafts', 'all'].includes(f.use)) })
    } catch (e) { return reply(hide(e, acc), 422) }
  }
  if (path === '/mail/rules') {
    if (post) {
      const input = await body()
      if (!input) return reply('JSON invalide', 400)
      const clean = (l) => (Array.isArray(l) ? l : []).map((x) => String(x || '').trim().slice(0, 120)).filter((x) => x.length >= 2).slice(0, 200)
      const rules = { important: clean(input.important), aside: clean(input.aside), ignore: clean(input.ignore) }
      await saveMailState(env.DB, 'rules', rules)
      return json(reply, rules)
    }
    const r = await mailState(env.DB, 'rules')
    return json(reply, { important: r.important ?? [], aside: r.aside ?? [], ignore: r.ignore ?? [] })
  }
  if (path === '/mail/prefs') {
    if (post) {
      const input = await body()
      const prefs = { auto: input?.auto !== false }
      await saveMailState(env.DB, 'prefs', prefs)
      return json(reply, prefs)
    }
    const p = await mailState(env.DB, 'prefs')
    return json(reply, { auto: p.auto !== false })
  }
  if (path === '/mail/google/start') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    try { return json(reply, { url: await googleStart(env, url.origin, input?.hint) }) } catch (e) { return reply(String(e?.message ?? e), 422) }
  }
  if (path === '/mail/google/remove') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    const g = await mailState(env.DB, 'google')
    await saveMailState(env.DB, 'google', { accounts: (g.accounts ?? []).filter((a) => a.user !== input?.user) })
    return json(reply, { ok: true })
  }
  return reply('Introuvable', 404)
}

/** Ajoute un motif à une règle (et le retire des deux autres). */
export async function addRule(db, kind, pattern) {
  const r = await mailState(db, 'rules')
  const p = String(pattern).trim()
  const next = { important: (r.important ?? []).filter((x) => x !== p), aside: (r.aside ?? []).filter((x) => x !== p), ignore: (r.ignore ?? []).filter((x) => x !== p) }
  next[kind] = [...next[kind], p]
  await saveMailState(db, 'rules', next)
  return next
}
