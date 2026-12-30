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
 *   POST /mail/google/start      lien de connexion Google (compte avec portail d'entreprise, sans mot de passe)
 *   GET  /oauth/google/callback  (public) retour de Google : le compte est enregistré
 *   POST /mail/google/remove { user }
 *
 * Analyse IA : seulement les messages « pour Jarvis » (si l'analyse automatique est active) et ceux que tu
 * envoies toi-même. Supprimer = mettre dans la corbeille de la boîte : rien n'est effacé pour de bon.
 */
import { publishFile } from './files.js'
import { applyAction, attachmentData, attachmentsOf, categoryOf, tidy, domainLabel, encodeFolder, fetchFull, FULL_BYTES, fetchNew, fetchOlder, fromService, guessFolders, hostFor, listFolders, mailEntry, mailHtml, mendText, moveBetween, openImap, parseMail, triage } from './mail.js'
import { plainSnippet } from './mailtext.js'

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
  // V0.34 : les indésirables ont leur propre liste (ils ne sont pas « traités », ils sont rejetés)
  done: "state IN ('archived','trashed','moved')",
  spam: "state = 'spam'",
  // V0.33 : reportés (« revoir lundi ») : ils reviennent seuls à leur date
  later: "state = 'snoozed'",
  // V0.35 : en attente d'une réponse (« j'ai écrit, j'attends ») : revient seul si personne ne répond
  waiting: "state = 'waiting'",
  all: "state <> 'ignored'",
}
const ACTIONS = new Set(['trash', 'archive', 'move', 'seen', 'analyse', 'keep', 'restore', 'spam', 'toRead', 'toInbox', 'snooze', 'wait'])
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
  // V0.32 : pourquoi le tri l'a rangé là, et désabonnement en un geste possible
  // V0.38 : `place` = dossier où le Cockpit a rangé le message (« À lire »), avec son UID là-bas ; « - » : plus suivi
  for (const col of ['why TEXT', 'unsub1 INTEGER DEFAULT 0', 'until TEXT', 'place TEXT', 'place_uid INTEGER', 'place_validity INTEGER']) {
    try { await db.prepare(`ALTER TABLE mail_msgs ADD COLUMN ${col}`).run() } catch { /* déjà là */ }
  }
  // V0.43 : message entier gardé 14 jours après une lecture ou une analyse : le relire ne reconnecte pas la boîte
  await db.prepare('CREATE TABLE IF NOT EXISTS mail_raw (id TEXT PRIMARY KEY, at TEXT NOT NULL, raw TEXT NOT NULL)').run()
  ready.add(db)
}

const RAW_DAYS = 14
async function allKept(db, ids) {
  await ensure(db)
  for (const id of ids) if (!(await db.prepare('SELECT 1 AS k FROM mail_raw WHERE id = ?').bind(id).first())) return false
  return true
}
/** Messages entiers : d'abord ceux gardés, puis le reste sur la connexion ouverte (et on les garde). */
async function fullOf(db, imap, list, { validity, folder = 'INBOX', max }, now = new Date()) {
  await ensure(db)
  const out = new Map(), missing = []
  for (const x of list) {
    const row = x.id ? await db.prepare('SELECT raw FROM mail_raw WHERE id = ?').bind(x.id).first() : null
    if (row?.raw && (!max || row.raw.length < FULL_BYTES)) out.set(x.uid, row.raw)
    else missing.push(x)
  }
  if (!missing.length) return out
  if (!imap) throw new Error('Message à relire dans la boîte')
  const got = await fetchFull(imap, null, { uids: missing.map((x) => x.uid), validity, folder, ...(max ? { max } : {}) })
  for (const x of missing) {
    const raw = got.get(x.uid)
    if (!raw) continue
    out.set(x.uid, raw)
    if (x.id && raw.length <= FULL_BYTES) await db.prepare('INSERT OR REPLACE INTO mail_raw (id, at, raw) VALUES (?, ?, ?)').bind(x.id, now.toISOString(), raw).run()
  }
  return out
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
export async function googleAccess(env, refresh, fetchImpl) {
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
/** Empreinte d'un secret (jamais le secret lui-même) : savoir s'il a changé depuis un refus. */
async function fingerprint(secret) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(secret))))
  return [...h.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * V0.34.1 : disjoncteur. Après un refus d'identifiants, le Cockpit ne se reconnecte plus avec le même secret :
 * des essais répétés (relève toutes les 15 min, vérification chaque minute, depuis des adresses Cloudflare
 * différentes) font bloquer le compte par le fournisseur (La Poste), y compris sur l'iPhone.
 * Il repart seul quand le secret change, ou quand tu touches « Réessayer » (`force`). Une boîte en pause n'est jamais contactée.
 */
async function guard(env, acc, force, now) {
  if (!env.DB) return acc
  acc.fp = await fingerprint(acc.secret)
  let st = await mailState(env.DB, acc.key)
  // V0.43.1 : un refus noté par une version d'avant (« NO Invalid connexion refusée » classé en panne, sans empreinte)
  // compte comme un refus avec ce mot de passe : pas de nouvel essai seul avant 6 h après lui
  if (st.error && !st.authFp && diagnose(st.error) === 'auth') {
    const t = Date.parse(st.checkedAt ?? st.at ?? '') || now.getTime()
    st = { ...st, kind: 'auth', authFp: acc.fp, authFails: 1, retryAt: new Date(t + AUTH_RETRY[0]).toISOString() }
    await saveMailState(env.DB, acc.key, st)
  }
  if (st.paused) acc.blocked = `${acc.label} en pause dans le Cockpit : aucune connexion tant que tu ne la réactives pas`
  // V0.44.2 : « Réessayer » sur une boîte sensible refusée : une fois par heure au plus (chaque refus compte contre le compte)
  else if (force && SENSITIVE(acc) && st.kind === 'auth' && st.authFp === acc.fp && now.getTime() - (Date.parse(st.checkedAt ?? '') || 0) < FORCE_GAP) acc.blocked = `${acc.label} a refusé la connexion ${inWords(now.getTime() - Date.parse(st.checkedAt))} plus tôt : nouvel essai possible dans ${inWords(FORCE_GAP - (now.getTime() - Date.parse(st.checkedAt)))}`
  // V0.43 : un refus n'arrête plus tout pour de bon : un seul nouvel essai seul après 6 h, puis après 24 h
  // (un blocage temporaire La Poste se lève seul, mais chaque essai pendant le blocage le prolonge)
  else if (!force && st.kind === 'auth' && st.authFp === acc.fp && !(st.retryAt && now.getTime() >= Date.parse(st.retryAt))) acc.blocked = st.error || 'Identifiants refusés'
  return acc
}

export async function mailAccounts(env, fetchImpl = fetch, force = false, now = new Date()) {
  const out = await listAccounts(env, fetchImpl)
  for (const acc of out) await guard(env, acc, force, now)
  return out
}

async function listAccounts(env, fetchImpl) {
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
  if (acc.blocked) throw Object.assign(new Error(acc.blocked), { blocked: true })
  const auth = await acc.auth()
  const icloud = /mail\.me\.com$/.test(acc.host) && acc.user.includes('@') && !auth.token
  if (!icloud) return run(auth)
  try { return await run({ ...auth, user: acc.user.split('@')[0] }) } catch (e) {
    if (!/AUTH|LOGIN|NO /i.test(String(e?.message))) throw e
    return run(auth)
  }
}
const hide = (e, acc) => String(e && e.message ? e.message : e).replaceAll(acc.secret, '•••').slice(0, 200)

// ─── Connexions (V0.43) ─────────────────────────────────────────────────────
/*
 * Pourquoi La Poste bloque : elle surveille chaque connexion (nombre, fréquence, pays de l'adresse IP).
 * Le Cockpit se connectait jusqu'à 3 fois par relève, une fois par geste (lire, archiver…), toutes les
 * 10 minutes pour « vérifier » quand l'écran E-mails restait ouvert, depuis des centres Cloudflare
 * différents, et continuait après un refus mal reconnu. Désormais :
 *   - une seule connexion par relève, par geste groupé, et (dans la boîte aux lettres e-mails) réutilisée
 *     tant que tu enchaînes les gestes (90 s) ;
 *   - un plafond pour les boîtes sensibles : 4 connexions par 10 minutes, 30 par 24 h ;
 *   - un refus de connexion (identifiants ou blocage) est toujours reconnu : plus d'essai seul avant 6 h ;
 *   - une panne espace les essais (15 min, 30 min, 1 h… jusqu'à 3 h).
 */
const SENSITIVE = (acc) => /laposte\.net$/i.test(acc.host ?? '')
// V0.44.2 : plus serré pour La Poste (elle filtre désormais les adresses de centres de données, comme un VPN)
export const BUDGET = { short: 3, shortMs: 10 * 60_000, day: 16 }
const AUTH_RETRY = [6 * 3600_000, 24 * 3600_000]
/** V0.44.2 : La Poste refuse : plus aucun essai seul. Seuls un nouveau mot de passe ou « Réessayer » (1 fois par heure) relancent. */
const AUTH_RETRY_SENSITIVE = []
const FORCE_GAP = 60 * 60_000
const SERVICE_RETRY = (n, sensitive) => Math.min(15 * 60_000 * 2 ** Math.max(0, n - 1), (sensitive ? 6 : 3) * 3600_000)
const IDLE_MS = 90_000

/** Dans la boîte aux lettres e-mails (objet durable), une connexion ouverte sert aux gestes suivants. */
let keep = false
export function keepSessions(on) { keep = Boolean(on) }
const pools = new WeakMap()
const locks = new Map()

/** Une seule opération à la fois par boîte : deux gestes simultanés ne font jamais deux connexions. */
function lock(key, fn) {
  const next = (locks.get(key) ?? Promise.resolve()).then(fn)
  const tail = next.catch(() => {})
  locks.set(key, tail)
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key) })
  return next
}

const inWords = (ms) => (ms < 90 * 60_000 ? `${Math.max(1, Math.ceil(ms / 60_000))} min` : `${Math.round(ms / 3600_000)} h`)

/** Compte une connexion à une boîte sensible ; refuse au-delà du plafond (rien n'est tenté). */
async function spend(env, acc, now) {
  if (!SENSITIVE(acc) || !env.DB) return
  const k = `logins:${acc.key}`, t = now.getTime()
  const list = ((await mailState(env.DB, k)).list ?? []).filter((x) => t - x < 864e5 && x <= t)
  const short = list.filter((x) => t - x < BUDGET.shortMs)
  if (short.length >= BUDGET.short || list.length >= BUDGET.day) {
    const until = short.length >= BUDGET.short ? short[0] + BUDGET.shortMs : list[0] + 864e5
    throw Object.assign(new Error(`${acc.label} : ${short.length >= BUDGET.short ? `${short.length} connexions en 10 min` : `${list.length} connexions en 24 h`}, le Cockpit attend ${inWords(until - t)} pour ne pas faire bloquer le compte`), { budget: true, until: new Date(until).toISOString() })
  }
  await saveMailState(env.DB, k, { list: [...list, t] })
}

const dead = (e) => /connexion fermée|ne répond pas|BYE|closed|reset/i.test(String(e?.message ?? e))
function drop(pool, key) {
  const s = pool?.get(key)
  if (!s) return
  pool.delete(key)
  clearTimeout(s.timer)
  void s.imap.close().catch(() => {})
}
function park(pool, key, s) {
  s.used = Date.now()
  clearTimeout(s.timer)
  s.timer = setTimeout(() => drop(pool, key), IDLE_MS)
  s.timer?.unref?.()
  pool.set(key, s)
}

/**
 * Le seul chemin vers une boîte : verrou, disjoncteur, plafond, une connexion (réutilisée si possible),
 * et un refus de connexion toujours noté (le disjoncteur s'ouvre). `fresh` : vraie connexion (« Réessayer »).
 */
async function withImap(env, acc, connect, run, { now = new Date(), fresh = false } = {}) {
  if (acc.blocked) throw Object.assign(new Error(acc.blocked), { blocked: true })
  return lock(acc.key, async () => {
    let pool = null
    if (keep && !fresh) { pool = pools.get(connect); if (!pool) pools.set(connect, (pool = new Map())) }
    const s = pool?.get(acc.key)
    if (s && (s.fp !== acc.fp || Date.now() - s.used > IDLE_MS)) drop(pool, acc.key)
    else if (s) {
      clearTimeout(s.timer)
      try { const out = await run(s.imap); park(pool, acc.key, s); return out } catch (e) {
        drop(pool, acc.key)
        if (!dead(e)) throw e
        // La session a expiré côté serveur : une nouvelle connexion, une fois
      }
    }
    await spend(env, acc, now)
    let imap
    try { imap = await withLogin(acc, (auth) => openImap(opener(connect, acc)(), auth)) } catch (e) {
      if (e?.login && env.DB) {
        const kind = /UNAVAILABLE|SERVERBUG|try again|réessayez/i.test(String(e.message)) ? 'service' : 'auth'
        await saveMailState(env.DB, acc.key, health(await mailState(env.DB, acc.key), now, hide(e, acc), acc, kind))
      }
      throw e
    }
    if (!pool) { try { return await run(imap) } finally { await imap.close() } }
    const mine = { imap, fp: acc.fp }
    try { const out = await run(imap); park(pool, acc.key, mine); return out } catch (e) { await imap.close(); throw e }
  })
}
/** Une boîte en panne ou refusée attend son prochain essai, sauf si son secret a changé depuis le refus. */
const waits = (st, acc, now) => Boolean(st.retryAt && now.getTime() < Date.parse(st.retryAt) && !(st.kind === 'auth' && acc.fp && st.authFp !== acc.fp))
/** Une erreur déjà notée (refus de connexion) ou sans connexion tentée (pause, disjoncteur, plafond). */
const noted = (e) => Boolean(e?.login || e?.blocked || e?.budget)

// ─── État des boîtes (V0.31.1) ──────────────────────────────────────────────

/**
 * D'où vient une panne : « auth » = de ton côté (mot de passe changé, mot de passe d'app révoqué,
 * autorisation Google retirée) ; « service » = du fournisseur ou du réseau (rien à faire, ça repart seul) ;
 * « config » = un réglage manque.
 */
export function diagnose(message) {
  const m = String(message ?? '')
  if (/Serveur inconnu|IMAP_HOST/i.test(m)) return 'config'
  if (/connexion refusée|AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|Invalid credentials|Invalid login|bloqu|blocked|LOGIN failed|authentication failed|Web login required|Application-specific password|password|mot de passe|\bNO\b[^\n]*(LOGIN|AUTH)|Google refuse|invalid_grant|revoked|unauthorized_client|invalid_client/i.test(m)) return 'auth'
  return 'service'
}

/** Note le résultat d'une connexion : dernière réussite, dernier essai, début de la panne. */
function health(st, now, error, acc, kindOf) {
  const at = now.toISOString()
  if (!error) { const { error: _e, kind: _k, since: _s, authFp: _f, authFails: _a, fails: _n, retryAt: _r, ...rest } = st; return { ...rest, okAt: at, checkedAt: at } }
  // Connexion évitée (pause, disjoncteur) : rien n'a été tenté, l'état reste celui du dernier vrai essai
  if (acc?.blocked) return st
  const kind = kindOf ?? diagnose(error)
  const { retryAt: _r, ...rest } = st
  const base = { ...rest, checkedAt: at, error, kind, since: st.error ? (st.since ?? at) : at }
  // V0.43 : prochain essai automatique : 6 h puis 24 h après un refus, ensuite plus rien seul ; une panne : de 15 min à 3 h
  if (kind === 'auth') {
    const n = acc?.fp && st.authFp === acc.fp ? (st.authFails ?? 0) + 1 : 1
    const wait = (acc && SENSITIVE(acc) ? AUTH_RETRY_SENSITIVE : AUTH_RETRY)[n - 1]
    return { ...base, ...(acc?.fp ? { authFp: acc.fp } : {}), authFails: n, ...(wait ? { retryAt: new Date(now.getTime() + wait).toISOString() } : {}) }
  }
  const n = (st.kind === kind ? (st.fails ?? 0) : 0) + 1
  return { ...base, fails: n, retryAt: new Date(now.getTime() + SERVICE_RETRY(n, acc && SENSITIVE(acc))).toISOString() }
}

const PROBE_MS = 12_000
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new Error(`Pas de réponse du serveur en ${ms / 1000} s`)), ms))])

/** Vérifie chaque boîte maintenant (connexion + identifiants, rien n'est lu) et enregistre son état. */
/**
 * V0.35 : chaque connexion compte. Un fournisseur méfiant (La Poste) voit chaque connexion du Cockpit
 * venir d'une adresse Cloudflare différente : on en fait le moins possible.
 * Vérification : au plus une toutes les 10 minutes par boîte (sauf « Réessayer »).
 * Relève automatique : toutes les 15 min, une heure pour les boîtes sensibles.
 */
const PROBE_EVERY = 10 * 60_000
// V0.44.2 : La Poste relevée toutes les 2 h en automatique (moins de connexions depuis des adresses Cloudflare) ;
// le bouton Relever, lui, pas plus d'une fois par quart d'heure
const POLL_EVERY = (acc) => (SENSITIVE(acc) ? 120 : 15) * 60_000
const MANUAL_EVERY = 15 * 60_000

export async function probeMail(env, connectImpl, now = new Date(), fetchImpl = fetch, force = false) {
  const accounts = await mailAccounts(env, fetchImpl, force, now)
  const connect = await connector(connectImpl)
  await Promise.all(accounts.map(async (acc) => {
    const st = await mailState(env.DB, acc.key)
    const last = Math.max(Date.parse(st.checkedAt ?? '') || 0, Date.parse(st.at ?? '') || 0)
    if (!force && now.getTime() - last < PROBE_EVERY) return
    // V0.43 : une boîte sensible (La Poste) n'est jamais « vérifiée » en plus : son état est celui de la dernière relève.
    // Une boîte en panne attend son prochain essai.
    if (!force && (SENSITIVE(acc) || waits(st, acc, now))) return
    let error = ''
    if (!acc.host) error = `Serveur inconnu : ajoute le secret IMAP_HOST${acc.suffix}`
    else {
      try { await withTimeout(withImap(env, acc, connect, async () => {}, { now, fresh: true }), PROBE_MS) } catch (e) {
        if (noted(e)) return
        error = hide(e, acc)
      }
    }
    await saveMailState(env.DB, acc.key, health(await mailState(env.DB, acc.key), now, error, acc))
  }))
}

// ─── Relais depuis l'iPhone (V0.46.1) ──────────────────────────────────────────
/*
 * La Poste refuse les serveurs (Cloudflare) mais accepte l'iPhone. Une automatisation Raccourcis
 * (« Quand je reçois un e-mail » sur le compte La Poste) envoie chaque message ici : il est rangé comme
 * s'il avait été relevé (tri, À traiter / À lire, Jarvis), sans aucune connexion à La Poste.
 * Le tri (Archiver, Corbeille, Spam, Ranger) est grisé pour ces messages : il se fait dans Mail. Le Cockpit
 * sert à en tirer des tâches, notes et rendez-vous (Jarvis, Tâche…, À lire, Reporter).
 */
// Seul « lu » s'applique : le tri (Archiver, Corbeille, Spam, Ranger) se fait dans Mail pour cette boîte
const RELAY_STATE = { seen: null }
const RELAY_SORT = new Set(['trash', 'archive', 'move', 'spam'])
export const RELAY_NO_SORT = 'Boîte relayée par l’iPhone : range ce message dans Mail'
/**
 * V0.47.2 : Archiver, Corbeille et Spam sur une boîte qu'on ne contacte pas (relayée par l'iPhone, ou en pause) :
 * le geste agit dans le Cockpit (le message quitte les listes) au lieu d'échouer en silence. Spam l'apprend à Jarvis
 * (exemples du tri) ; pour ignorer tous ses e-mails, « Ménage rapide › Spam » ajoute la règle. Dans Mail, le message reste où il est.
 */
const LOCAL_SORT = { trash: 'trashed', archive: 'archived', spam: 'spam' }
/** Lien de désabonnement lu dans le texte (un e-mail relayé n'a pas d'en-têtes List-Unsubscribe). */
export function unsubInText(text) {
  const t = String(text ?? '')
  for (const m of t.matchAll(/https:\/\/[^\s<>"')\]]+/gi)) {
    const url = m[0].replace(/[.,;:!?]+$/, '')
    const before = t.slice(Math.max(0, (m.index ?? 0) - 80), m.index).toLowerCase()
    if (/unsub|optout|opt-out|d[eé]sabonn|desinscri|d[eé]sinscri|unsubscribe/i.test(url) || /d[ée]sabonn|d[ée]sinscri|unsubscribe|opt.?out|ne plus recevoir/.test(before)) return url
  }
  return ''
}
const relayAcc = (box) => ({ key: 'relay:laposte', label: box || 'La Poste', user: '', relay: true })
const hash31 = (t) => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 1) || 1 }
const headerSafe = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300)

export async function pushMail(env, input, now = new Date()) {
  const from = headerSafe(input?.from), subject = headerSafe(input?.subject)
  const body = String(input?.body ?? '').slice(0, 200_000)
  if (!from || (!subject && !body.trim())) throw new Error('Expéditeur et objet ou texte attendus')
  const t = Date.parse(String(input?.date ?? ''))
  const date = (Number.isFinite(t) ? new Date(t) : now).toUTCString()
  const acc = relayAcc(headerSafe(input?.box) || 'La Poste')
  // Raccourcis ne donne pas toujours la date de réception : sans elle, l'heure d'arrivée ici, et le doublon se
  // reconnaît à l'expéditeur, l'objet et le début du texte (un e-mail relayé deux fois n'est gardé qu'une fois)
  const uid = hash31(`${from}\n${subject}\n${Number.isFinite(t) ? date : ''}\n${body.slice(0, 500)}`)
  const id = `${acc.key}:0:${uid}`
  await ensure(env.DB)
  if (await env.DB.prepare('SELECT 1 AS k FROM mail_msgs WHERE id = ?').bind(id).first()) return { id, duplicate: true }
  const raw = [`From: ${from}`, `Subject: ${subject}`, `Date: ${date}`, ...(input?.to ? [`To: ${headerSafe(input.to)}`] : []), 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n')
  await env.DB.prepare('INSERT OR REPLACE INTO mail_raw (id, at, raw) VALUES (?, ?, ?)').bind(id, now.toISOString(), raw).run()
  const { kind, service } = await store(env.DB, acc, 0, { uid, raw, seen: false }, await mailState(env.DB, 'rules'), now)
  // V0.47.2 : « Désabonner » pour un e-mail relayé : le lien de désabonnement trouvé dans son texte
  const unsub = unsubInText(body)
  if (unsub) await env.DB.prepare("UPDATE mail_msgs SET unsub = ? WHERE id = ? AND (unsub IS NULL OR unsub = '')").bind(unsub, id).run()
  const prefs = await mailState(env.DB, 'prefs')
  if (service && prefs.auto !== false) await sendToJarvis(env, acc, null, [{ uid, validity: 0, id }], now)
  const st = await mailState(env.DB, acc.key)
  await saveMailState(env.DB, acc.key, { ...st, at: now.toISOString(), okAt: now.toISOString(), read: (st.read ?? 0) + 1 })
  return { id, kind }
}

// ─── Relève ──────────────────────────────────────────────────────────────────

function isoDate(d, fallback) {
  const t = Date.parse(d)
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback
}

/** Range un message relevé dans l'index (tri local, raison, désabonnement) ; renvoie sa classe. */
async function store(db, acc, validity, { uid, raw, seen }, rules, now) {
  const m = parseMail(raw)
  let { kind, why } = triage(m, rules)
  const state = kind === 'drop' ? 'ignored' : 'new'
  // V0.35 : l'expéditeur que tu attendais a répondu : l'attente se clôt, sa réponse passe À traiter
  const sender = senderKey(m.from)
  if (state === 'new') {
    const waited = await db.prepare("UPDATE mail_msgs SET state = 'archived', until = NULL, why = 'Réponse reçue', updated = ? WHERE sender = ? AND state = 'waiting'").bind(now.toISOString(), sender).run()
    if ((waited?.meta?.changes ?? waited?.changes ?? 0) > 0) { kind = 'jarvis'; why = 'Réponse à un e-mail que tu attendais' }
  }
  await db.prepare('INSERT OR IGNORE INTO mail_msgs (id, acc, box, uid, validity, at, from_, sender, subject, snippet, kind, cat, unsub, seen, state, updated, why, unsub1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(`${acc.key}:${validity}:${uid}`, acc.key, acc.label, uid, validity, isoDate(m.date, now.toISOString()), m.from, senderKey(m.from), m.subject, plainSnippet(m.text), kind, categoryOf(m), m.unsub || '', seen ? 1 : 0, state, now.toISOString(), why, m.oneClick && m.unsub ? 1 : 0).run()
  return { kind, service: kind === 'jarvis' && fromService(m) }
}

async function pollAccount(env, acc, rules, prefs, connect, now) {
  const st = await mailState(env.DB, acc.key)
  if (!acc.host) return { box: acc.label, read: 0, kept: 0, aside: 0, error: `Serveur inconnu : ajoute le secret IMAP_HOST${acc.suffix}` }
  try {
    // V0.43 : relève, analyse et rangement « À lire » sur une seule connexion (il en fallait jusqu'à trois)
    return await withImap(env, acc, connect, async (imap) => {
      const got = await fetchNew(imap, null, st.imap, now)
      let kept = 0, aside = 0
      const toAnalyse = []
      for (const { uid, raw, seen } of got.messages) {
        const { kind, service } = await store(env.DB, acc, got.state.validity, { uid, raw, seen }, rules, now)
        if (kind === 'jarvis') { kept++; if (service && prefs.auto !== false) toAnalyse.push(uid) }
        else if (kind === 'aside') aside++
      }
      // Les messages « pour Jarvis » partent entiers (le début lu à la relève peut n'être que du code HTML)
      if (toAnalyse.length) await sendToJarvis(env, acc, imap, toAnalyse.map((uid) => ({ uid, validity: got.state.validity, id: `${acc.key}:${got.state.validity}:${uid}` })), now)
      await saveMailState(env.DB, acc.key, health({ ...(await mailState(env.DB, acc.key)), imap: got.state, at: now.toISOString(), read: (st.read ?? 0) + got.messages.length, kept: (st.kept ?? 0) + kept, aside: (st.aside ?? 0) + aside }, now, '', acc))
      // V0.38 : ce que le Cockpit met de côté quitte aussi la Réception de la boîte (si tu as choisi un dossier « À lire »)
      const tidied = await tidyAside(env, acc, imap, now).catch(async (e) => { await saveMailState(env.DB, `folders:${acc.key}`, { ...(await folderMap(env.DB, acc.key)), asideError: hide(e, acc) }); return 0 })
      return { box: acc.label, read: got.messages.length, kept, aside, ...(tidied ? { tidied } : {}) }
    }, { now })
  } catch (e) {
    const error = hide(e, acc)
    if (!noted(e)) await saveMailState(env.DB, acc.key, health({ ...(await mailState(env.DB, acc.key)), at: now.toISOString() }, now, error, acc))
    return { box: acc.label, read: 0, kept: 0, aside: 0, error, ...(e?.until ? { until: e.until } : {}) }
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
/**
 * Dépose les messages entiers dans to-cockpit, au format d'un partage : Jarvis les comprend à l'ouverture.
 * V0.34 : `consigne` remplace « trie cet e-mail » (« crée une tâche : payer avant le 20 »).
 */
async function sendToJarvis(env, acc, imap, msgs, now, consigne = '') {
  const full = await fullOf(env.DB, imap, msgs.map((x) => ({ id: x.id, uid: x.uid })), { validity: msgs[0].validity, folder: msgs[0].from ?? 'INBOX' }, now)
  let n = 0
  for (const x of msgs) {
    const raw = full.get(x.uid)
    if (!raw) continue
    let entry = mailEntry(parseMail(raw), acc.label)
    const c = String(consigne).replace(/\s+/g, ' ').trim().slice(0, 300)
    if (c) entry = entry.replace(/^Jarvis [^\n]*/, `Jarvis ${c.replace(/\$/g, '')}`)
    await env.DB.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', now.toISOString(), withFiles(await withGuidance(env.DB, entry), raw, x.id)).run()
    await env.DB.prepare("UPDATE mail_msgs SET state = 'sent', updated = ? WHERE id = ?").bind(now.toISOString(), x.id).run()
    n++
  }
  return n
}

/** Relève chaque boîte : messages lus, gardés pour Jarvis, mis de côté, et l'erreur éventuelle. */
export async function pollMail(env, connectImpl, now = new Date(), fetchImpl = fetch, auto = false) {
  const accounts = await mailAccounts(env, fetchImpl, false, now)
  if (!accounts.length) return { configured: false }
  const rules = await mailState(env.DB, 'rules')
  const prefs = await mailState(env.DB, 'prefs')
  const connect = await connector(connectImpl)
  const boxes = []
  for (const acc of accounts) {
    // Relève automatique : une boîte sensible n'est relevée qu'une fois par heure (le bouton Relever, lui, relève tout)
    const st = auto ? await mailState(env.DB, acc.key) : null
    // V0.43 : une boîte en panne ou refusée attend son prochain essai (rien n'est tenté avant)
    const st2 = !auto && SENSITIVE(acc) ? await mailState(env.DB, acc.key) : null
    if (st2?.at && !st2.error && now.getTime() - Date.parse(st2.at) < MANUAL_EVERY) { boxes.push({ box: acc.label, read: 0, kept: 0, aside: 0 }); continue }
    if ((st && waits(st, acc, now)) || (st?.at && now.getTime() - Date.parse(st.at) < POLL_EVERY(acc) - 60_000)) { boxes.push({ box: acc.label, read: 0, kept: 0, aside: 0 }); continue }
    boxes.push(await pollAccount(env, acc, rules, prefs, connect, now))
  }
  // V0.32 : on oublie ce qui est traité depuis 90 jours ; un message encore à traiter reste, même ancien (lots plus anciens)
  await env.DB.prepare("DELETE FROM mail_msgs WHERE updated < ? AND state NOT IN ('new','sent','kept','snoozed','waiting')").bind(new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()).run()
  // V0.46.1 : un message relayé par l'iPhone n'existe qu'ici : gardé aussi longtemps que l'index (90 jours)
  await env.DB.prepare("DELETE FROM mail_raw WHERE at < ? AND id NOT LIKE 'relay:%'").bind(new Date(now.getTime() - RAW_DAYS * 864e5).toISOString()).run()
  await env.DB.prepare("DELETE FROM mail_raw WHERE at < ? AND id LIKE 'relay:%'").bind(new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()).run()
  const sum = (k) => boxes.reduce((n, b) => n + b[k], 0)
  const error = boxes.find((b) => b.error)?.error
  return { configured: true, read: sum('read'), kept: sum('kept'), aside: sum('aside'), ...(accounts.length > 1 ? { boxes } : {}), ...(error ? { error } : {}) }
}

// ─── V0.32 : lots plus anciens, désabonnement en un geste ───────────────────

/**
 * Tout est traité : on remonte le temps. Pour chaque boîte (ou celle filtrée), les 30 messages suivants
 * encore dans la boîte de réception, plus anciens que tout ce que le Cockpit connaît. Rangés par le tri
 * local (0 €), sans analyse IA automatique : tu décides, ou tu les envoies à Jarvis.
 */
export async function olderMail(env, accKey, connectImpl, now = new Date(), fetchImpl = fetch) {
  const accounts = (await mailAccounts(env, fetchImpl, false, now)).filter((a) => !accKey || a.key === accKey)
  if (!accounts.length) return { added: 0, more: false, boxes: [] }
  const rules = await mailState(env.DB, 'rules')
  const connect = await connector(connectImpl)
  const boxes = []
  for (const acc of accounts) {
    const st = await mailState(env.DB, acc.key)
    const validity = st.imap?.validity
    if (!acc.host || !validity || st.older?.done && st.older.validity === validity) { boxes.push({ box: acc.label, added: 0, more: false }); continue }
    try {
      let before = st.older?.validity === validity ? st.older.before : 0
      if (!before) before = (await env.DB.prepare('SELECT MIN(uid) AS u FROM mail_msgs WHERE acc = ? AND validity = ?').bind(acc.key, validity).first())?.u ?? ((st.imap.last ?? 0) + 1)
      const got = await withImap(env, acc, connect, (imap) => fetchOlder(imap, null, { validity, before }), { now })
      let added = 0
      for (const x of got.messages) { if ((await store(env.DB, acc, got.validity, x, rules, now)).kind !== 'drop') added++ }
      await saveMailState(env.DB, acc.key, { ...st, older: { validity, before: got.before, done: !got.more } })
      boxes.push({ box: acc.label, added, more: got.more })
    } catch (e) {
      boxes.push({ box: acc.label, added: 0, more: true, error: hide(e, acc) })
    }
  }
  return { added: boxes.reduce((n, b) => n + b.added, 0), more: boxes.some((b) => b.more), boxes }
}

/**
 * Désabonnement : déterministe, jamais l'IA. Si l'expéditeur l'accepte (en-tête List-Unsubscribe-Post,
 * RFC 8058), la boîte aux lettres envoie elle-même la demande : rien à ouvrir. Sinon, on renvoie sa page.
 */
export async function unsubscribe(env, id, fetchImpl = fetch) {
  const [r] = await rowsFor(env.DB, [id])
  if (!r?.unsub || !/^(https:\/\/|mailto:)/i.test(r.unsub)) throw new Error('Pas de lien de désabonnement dans ce message')
  if (!r.unsub1 || !/^https:/.test(r.unsub)) return { ok: false, oneClick: false, url: r.unsub }
  const res = await fetchImpl(r.unsub, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click', redirect: 'follow' })
  if (!res.ok) return { ok: false, oneClick: true, url: r.unsub, error: `L’expéditeur a répondu ${res.status}` }
  const g = await mailState(env.DB, 'unsubscribed')
  await saveMailState(env.DB, 'unsubscribed', { list: [...(g.list ?? []).filter((x) => x.sender !== r.sender), { sender: r.sender, at: new Date().toISOString() }].slice(-200) })
  return { ok: true, oneClick: true, sender: r.sender }
}

// ─── Actions ─────────────────────────────────────────────────────────────────

/** V0.38 : où se trouve le message dans la boîte : Réception, ou le dossier où le Cockpit l'a rangé. */
const where = (r) => (r.place && r.place !== '-' && r.place_uid ? { from: r.place, uid: r.place_uid, validity: r.place_validity } : { from: 'INBOX', uid: r.uid, validity: r.validity })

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
  const accounts = await mailAccounts(env, fetchImpl, false, now)
  const done = [], failed = [], local = []
  const byAcc = new Map()
  for (const r of rows) byAcc.set(r.acc, [...(byAcc.get(r.acc) ?? []), r])
  for (const [key, list] of byAcc) {
    const acc = accounts.find((a) => a.key === key)
    const mark = async (state) => {
      for (const r of list) await env.DB.prepare('UPDATE mail_msgs SET state = ?, updated = ? WHERE id = ?').bind(state, now.toISOString(), r.id).run()
      done.push(...list.map((r) => r.id))
    }
    if (action === 'keep') { await mark('kept'); continue }
    // V0.33 : reporter : le message sort des onglets et revient à sa date (le dossier porte la date)
    if (action === 'snooze' || action === 'wait') {
      const until = Date.parse(folder ?? '')
      if (!Number.isFinite(until) || until <= now.getTime()) { failed.push(...list.map((r) => ({ id: r.id, error: 'Date de retour invalide' }))); continue }
      for (const r of list) await env.DB.prepare('UPDATE mail_msgs SET state = ?, until = ?, updated = ? WHERE id = ?').bind(action === 'wait' ? 'waiting' : 'snoozed', new Date(until).toISOString(), now.toISOString(), r.id).run()
      done.push(...list.map((r) => r.id))
      continue
    }
    if (action === 'restore') { await mark('new'); continue }
    // V0.31.2 : reclasser apprend à Jarvis (exemples joints aux prochaines analyses)
    if (action === 'toRead' || action === 'toInbox') {
      for (const r of list) await env.DB.prepare("UPDATE mail_msgs SET kind = ?, state = 'new', updated = ? WHERE id = ?").bind(action === 'toRead' ? 'aside' : 'jarvis', now.toISOString(), r.id).run()
      await learn(env.DB, list, action)
      // V0.38 : « À traiter » ramène dans la Réception un message que le Cockpit avait rangé dans « À lire »
      const back = action === 'toInbox' && acc ? list.filter((r) => where(r).from !== 'INBOX') : []
      if (back.length) await withImap(env, acc, await connector(connectImpl), (imap) => bringBack(env, acc, back, imap), { now }).catch(() => 0)
      done.push(...list.map((r) => r.id))
      continue
    }
    // V0.46.1 : message relayé par l'iPhone (Mail iOS) : aucune boîte à contacter, l'action reste dans le Cockpit
    if (!acc && key.startsWith('relay:') && RELAY_STATE[action] !== undefined) {
      for (const r of list) {
        if (RELAY_STATE[action]) await env.DB.prepare('UPDATE mail_msgs SET state = ?, updated = ? WHERE id = ?').bind(RELAY_STATE[action], now.toISOString(), r.id).run()
        else await env.DB.prepare('UPDATE mail_msgs SET seen = 1, updated = ? WHERE id = ?').bind(now.toISOString(), r.id).run()
      }
      done.push(...list.map((r) => r.id))
      continue
    }
    // V0.47.2 : boîte relayée ou en pause : Archiver, Corbeille, Spam agissent dans le Cockpit
    if (LOCAL_SORT[action] && ((!acc && key.startsWith('relay:')) || (acc && (await mailState(env.DB, key)).paused))) {
      for (const r of list) await env.DB.prepare('UPDATE mail_msgs SET state = ?, updated = ? WHERE id = ?').bind(LOCAL_SORT[action], now.toISOString(), r.id).run()
      if (action === 'spam') await learn(env.DB, list, 'spam')
      done.push(...list.map((r) => r.id))
      local.push(...list.map((r) => r.id))
      continue
    }
    if (!acc && key.startsWith('relay:') && RELAY_SORT.has(action)) { failed.push(...list.map((r) => ({ id: r.id, error: RELAY_NO_SORT }))); continue }
    if (!acc && key.startsWith('relay:') && action === 'analyse') {
      const n = await sendToJarvis(env, relayAcc(list[0].box), null, list.map((r) => ({ uid: r.uid, validity: r.validity, id: r.id })), now, folder)
      if (n) done.push(...list.map((r) => r.id))
      continue
    }
    if (!acc) { failed.push(...list.map((r) => ({ id: r.id, error: 'Boîte retirée' }))); continue }
    // V0.43 : une seule connexion pour tout le lot de cette boîte ; aucune pour analyser un message déjà lu
    const needsImap = action !== 'analyse' || !(await allKept(env.DB, list.map((r) => r.id)))
    const work = async (imap) => {
      // Une même boîte peut avoir changé d'UIDVALIDITY entre deux relèves, et un message peut être rangé
      // dans « À lire » (V0.38) : on agit par lot homogène (même dossier, même UIDVALIDITY)
      const groups = new Map()
      for (const r of list) { const w = where(r), k = `${w.from}\n${w.validity}`; groups.set(k, [...(groups.get(k) ?? []), r]) }
      for (const part of groups.values()) {
        const { from, validity } = where(part[0])
        if (action === 'analyse') {
          const n = await sendToJarvis(env, acc, imap, part.map((r) => ({ uid: where(r).uid, validity, id: r.id, from })), now, folder)
          if (n) done.push(...part.map((r) => r.id))
          continue
        }
        const map = await folderMap(env.DB, acc.key)
        const r = await applyAction(imap, { uids: part.map((x) => where(x).uid), validity, action, folder, map, from })
        if (action === 'spam') await learn(env.DB, part, 'spam')
        const state = action === 'seen' ? null : action === 'trash' ? 'trashed' : action === 'archive' ? 'archived' : action === 'spam' ? 'spam' : 'moved'
        for (const x of part) {
          if (state) await env.DB.prepare('UPDATE mail_msgs SET state = ?, folder = ?, place = NULL, updated = ? WHERE id = ?').bind(state, r.folder, now.toISOString(), x.id).run()
          else await env.DB.prepare('UPDATE mail_msgs SET seen = 1, updated = ? WHERE id = ?').bind(now.toISOString(), x.id).run()
        }
        done.push(...part.map((x) => x.id))
      }
    }
    try {
      if (needsImap) await withImap(env, acc, await connector(connectImpl), work, { now })
      else await work(null)
    } catch (e) {
      failed.push(...list.filter((r) => !done.includes(r.id)).map((r) => ({ id: r.id, error: hide(e, acc) })))
    }
  }
  return { done, failed, ...(local.length ? { local } : {}) }
}

// ─── Dossiers de la boîte (V0.37.1) ──────────────────────────────────────────
// Chaque boîte nomme ses dossiers à sa façon : tu choisis une fois où vont Spam, Corbeille et Archiver.

// V0.38 : « aside » = dossier « À lire » (facultatif) : ce que le Cockpit met de côté quitte la Réception
const FOLDER_KINDS = ['junk', 'trash', 'archive', 'aside']
export const ASIDE_FOLDER = 'À lire'
const TIDY_MAX = 100

/**
 * V0.38 : range dans le dossier « À lire » de la boîte ce que le Cockpit a mis de côté (onglet À lire,
 * expéditeurs ignorés), encore dans la Réception. Une connexion au plus, seulement s'il y a quelque chose à ranger.
 * Chaque message garde son adresse dans le dossier (UID), pour Archiver, Corbeille ou le relire ensuite.
 */
export async function tidyAside(env, acc, imap, now = new Date()) {
  const map = await folderMap(env.DB, acc.key)
  const validity = (await mailState(env.DB, acc.key)).imap?.validity
  if (!map?.aside || !validity) return 0
  const { results = [] } = await env.DB.prepare("SELECT id, uid FROM mail_msgs WHERE acc = ? AND validity = ? AND place IS NULL AND ((state = 'new' AND kind = 'aside') OR state = 'ignored') ORDER BY uid DESC LIMIT ?").bind(acc.key, validity, TIDY_MAX).all()
  if (!results.length) return 0
  const r = await moveBetween(imap, { uids: results.map((x) => x.uid), validity, target: map.aside })
  // Sans suivi possible (pas d'UIDPLUS), rien n'a bougé : on ne réessaie pas à chaque relève
  if (!r.moved) await saveMailState(env.DB, `folders:${acc.key}`, { ...map, aside: '', asideError: 'Ta boîte ne permet pas au Cockpit de ranger « À lire » : le tri reste dans le Cockpit' })
  for (const x of results) {
    const u = r.moved?.get(x.uid)
    if (r.moved) await env.DB.prepare('UPDATE mail_msgs SET place = ?, place_uid = ?, place_validity = ? WHERE id = ?').bind(u ? map.aside : '-', u ?? null, u ? r.validity : null, x.id).run()
  }
  return r.moved?.size ?? 0
}

/** V0.38 : remet dans la Réception des messages rangés dans « À lire » (reclassés « À traiter »). */
async function bringBack(env, acc, rows, imap) {
  const { from, validity } = where(rows[0])
  const part = rows.filter((x) => where(x).from === from && where(x).validity === validity)
  const r = await moveBetween(imap, { uids: part.map((x) => where(x).uid), validity, from, target: 'INBOX' })
  for (const x of part) {
    const u = r.moved?.get(where(x).uid)
    if (u) await env.DB.prepare('UPDATE mail_msgs SET uid = ?, validity = ?, place = NULL, place_uid = NULL, place_validity = NULL WHERE id = ?').bind(u, r.validity, x.id).run()
  }
  return r.moved?.size ?? 0
}
export async function folderMap(db, key) {
  const m = await mailState(db, `folders:${key}`)
  return m.at ? m : null
}

/** Les dossiers de la boîte (une connexion), la correspondance enregistrée et celle proposée. */
export async function boxFolders(env, key, connectImpl, fetchImpl = fetch) {
  const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === key)
  if (!acc) throw new Error('Boîte inconnue')
  const folders = await withImap(env, acc, await connector(connectImpl), (imap) => listFolders(imap))
  return { acc: key, box: acc.label, folders: folders.map((f) => ({ name: f.name, label: f.label, ...(f.use ? { use: f.use } : {}) })), map: await folderMap(env.DB, key), guess: guessFolders(folders) }
}

export async function saveFolderMap(db, key, map, now = new Date()) {
  const clean = Object.fromEntries(FOLDER_KINDS.map((k) => [k, String(map?.[k] ?? '').slice(0, 200)]))
  if (clean.aside && /^inbox$/i.test(clean.aside)) clean.aside = ''
  await saveMailState(db, `folders:${key}`, { ...clean, at: now.toISOString() })
  return clean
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

const ROW = (r) => ({ id: r.id, acc: r.acc, box: r.box, at: r.at, from: mendText(r.from_), sender: r.sender, subject: mendText(r.subject), snippet: plainSnippet(tidy(r.snippet || '')), kind: r.kind, cat: r.cat, unsub: r.unsub || undefined, seen: Boolean(r.seen), state: r.state, folder: r.folder || undefined, until: r.until || undefined, why: r.why || undefined, oneClick: Boolean(r.unsub1) || undefined })

export async function listMail(db, { view = 'todo', acc = '', sender = '', limit = 200 } = {}, now = new Date()) {
  await ensure(db)
  // Les messages reportés dont la date est passée reviennent là où ils étaient
  await db.prepare("UPDATE mail_msgs SET state = 'new', until = NULL WHERE state = 'snoozed' AND until <= ?").bind(now.toISOString()).run()
  // V0.35 : pas de réponse à la date prévue : le message revient à traiter, avec l'idée de relancer
  await db.prepare("UPDATE mail_msgs SET state = 'new', kind = 'jarvis', until = NULL, why = 'Pas de réponse depuis ton envoi : relance, ou archive' WHERE state = 'waiting' AND until <= ?").bind(now.toISOString()).run()
  const where = VIEWS[view] ?? VIEWS.todo
  const accSql = acc ? ' AND acc = ?' : ''
  // V0.34 : tous les messages d'un expéditeur (fiche expéditeur), quelle que soit la vue
  const { results = [] } = sender
    ? await db.prepare(`SELECT * FROM mail_msgs WHERE sender = ? AND state <> 'ignored' ORDER BY at DESC LIMIT ?`).bind(String(sender).toLowerCase(), Math.min(Number(limit) || 30, 100)).all()
    : await db.prepare(`SELECT * FROM mail_msgs WHERE ${where}${accSql} ORDER BY at DESC LIMIT ?`).bind(...(acc ? [acc] : []), Math.min(Number(limit) || 200, 500)).all()
  const counts = {}
  // V0.32 : compteurs et ménage de la boîte filtrée
  const bind = acc ? [acc] : []
  for (const [k, w] of Object.entries(VIEWS)) counts[k] = (await db.prepare(`SELECT COUNT(*) AS n FROM mail_msgs WHERE ${w}${accSql}`).bind(...bind).first())?.n ?? 0
  const { results: perBox = [] } = await db.prepare(`SELECT acc, COUNT(*) AS n FROM mail_msgs WHERE state IN ('new','sent','kept') GROUP BY acc`).all()
  // Les gros expéditeurs encore dans la boîte : de quoi faire le ménage en un geste
  const { results: senders = [] } = await db.prepare(`SELECT sender, MAX(from_) AS name, COUNT(*) AS n, MAX(unsub) AS unsub, MAX(CASE WHEN unsub <> '' THEN id END) AS id, MAX(unsub1) AS one FROM mail_msgs WHERE state = 'new' AND kind = 'aside'${accSql} GROUP BY sender HAVING n >= 2 ORDER BY n DESC LIMIT 12`).bind(...bind).all()
  // La semaine se compte depuis `now` (comme les reports), pas depuis l'horloge : même résultat en test et en vrai
  const week = new Date(now.getTime() - 7 * 864e5).toISOString()
  const stats = (await db.prepare("SELECT COUNT(*) AS received, SUM(kind = 'jarvis') AS important, SUM(state = 'sent') AS analysed, SUM(state = 'trashed') AS trashed, SUM(state = 'archived') AS archived FROM mail_msgs WHERE at >= ? AND state <> 'ignored'").bind(week).first()) ?? {}
  return { messages: results.map(ROW), counts, senders: senders.map((s) => ({ sender: s.sender, name: s.name, n: s.n, unsub: s.unsub || undefined, id: s.id || undefined, oneClick: Boolean(s.one) || undefined })), open: Object.fromEntries(perBox.map((b) => [b.acc, b.n])), week: { received: stats.received ?? 0, important: stats.important ?? 0, analysed: stats.analysed ?? 0, trashed: stats.trashed ?? 0, archived: stats.archived ?? 0 } }
}

/**
 * V0.36 : la ligne « e-mails » du résumé du matin : à traiter, relances dues (attente échue), et le plus pressant.
 * Rien si la boîte est vide ou pas réglée. Lit seulement la base : aucune connexion aux boîtes.
 */
export async function mailDigest(db, now = new Date()) {
  const c = await mailDigestCounts(db, now)
  if (!c || (!c.todo && !c.relaunch)) return ''
  const top = c.top[0]
  const parts = [c.todo ? `${c.todo} à traiter` : '', c.relaunch ? `${c.relaunch} relance${c.relaunch > 1 ? 's' : ''} à faire` : ''].filter(Boolean)
  return `✉️ ${parts.join(' · ')}${top ? ` (dernier : ${top.f ? `${top.f}, ` : ''}« ${top.s.slice(0, 60)} »)` : ''}`
}

/** V0.37 : les chiffres des e-mails (à traiter, relances dues, en attente) et les 3 derniers à traiter, pour le résumé et le widget. */
export async function mailDigestCounts(db, now = new Date()) {
  try {
    await ensure(db)
    const t = now.toISOString()
    const todo = (await db.prepare(`SELECT COUNT(*) AS n FROM mail_msgs WHERE ${VIEWS.todo}`).first())?.n ?? 0
    const relaunch = (await db.prepare("SELECT COUNT(*) AS n FROM mail_msgs WHERE state = 'waiting' AND until <= ?").bind(t).first())?.n ?? 0
    const waiting = (await db.prepare(`SELECT COUNT(*) AS n FROM mail_msgs WHERE ${VIEWS.waiting}`).first())?.n ?? 0
    const { results = [] } = await db.prepare(`SELECT from_, subject, at FROM mail_msgs WHERE ${VIEWS.todo} ORDER BY at DESC LIMIT 3`).all()
    const top = results.map((r) => ({ f: mendText(r.from_).replace(/\s*<[^>]*>\s*/, '').replace(/"/g, '').trim().slice(0, 40), s: mendText(r.subject).slice(0, 120), at: r.at }))
    return { todo, relaunch, waiting, top }
  } catch { return null }
}

const READ_MAX = 20_000
/**
 * V0.43.1 : `soft` = lecture d'avance (pour lire hors ligne) : jamais de connexion à une boîte sensible
 * pour ça, seulement ce qui est déjà gardé. Ouvrir le message toi-même, lui, se connecte si besoin.
 */
async function readOne(env, id, connectImpl, fetchImpl, soft = false) {
  const [r] = await rowsFor(env.DB, [id])
  if (!r) throw new Error('Message inconnu')
  if (r.acc.startsWith('relay:')) {
    const kept = await env.DB.prepare('SELECT raw FROM mail_raw WHERE id = ?').bind(r.id).first()
    if (!kept?.raw) throw new Error('Message relayé introuvable')
    const m = parseMail(kept.raw, READ_MAX)
    return { ...ROW(r), text: m.text, attachments: [] }
  }
  const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === r.acc)
  if (!acc) throw new Error('Boîte retirée')
  const connect = await connector(connectImpl)
  const w = where(r)
  // V0.43 : un message déjà lu (ou analysé) se relit sans se reconnecter
  const kept = await allKept(env.DB, [r.id])
  if (soft && !kept && SENSITIVE(acc)) throw Object.assign(new Error('Pas lu d’avance : boîte ménagée'), { soft: true })
  const full = kept
    ? await fullOf(env.DB, null, [{ id: r.id, uid: w.uid }], { validity: w.validity, folder: w.from })
    : await withImap(env, acc, connect, (imap) => fullOf(env.DB, imap, [{ id: r.id, uid: w.uid }], { validity: w.validity, folder: w.from }))
  const raw = full.get(w.uid)
  if (!raw) throw new Error('Message introuvable : déplacé ou supprimé depuis')
  // V0.39 : texte entier mis en forme (jusqu'à 20 000 signes) et version d'origine à la demande
  const m = parseMail(raw, READ_MAX)
  return { ...ROW(r), text: m.text, html: mailHtml(raw) || undefined, attachments: attachmentsOf(raw) }
}

const ATTACH_MAX = 6 * 1024 * 1024
/** V0.31.1 : une pièce jointe, lue à la demande (jusqu'à 6 Mo), pour la ranger dans un projet du Cockpit. */
async function readAttachment(env, id, index, connectImpl, fetchImpl, origin = '', publish = false) {
  const [r] = await rowsFor(env.DB, [id])
  if (!r) throw new Error('Message inconnu')
  const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === r.acc)
  if (!acc) throw new Error('Boîte retirée')
  const connect = await connector(connectImpl)
  const w = where(r)
  const kept = await env.DB.prepare('SELECT raw FROM mail_raw WHERE id = ?').bind(r.id).first().catch(() => null)
  const full = kept?.raw && kept.raw.length < FULL_BYTES
    ? new Map([[w.uid, kept.raw]])
    : await withImap(env, acc, connect, (imap) => fetchFull(imap, null, { uids: [w.uid], validity: w.validity, folder: w.from, max: Math.ceil(ATTACH_MAX * 1.4) }))
  const raw = full.get(w.uid)
  if (!raw) throw new Error('Message introuvable : déplacé ou supprimé depuis')
  const f = attachmentData(raw, index)
  if (!f || !f.bytes.length) throw new Error('Pièce jointe introuvable (trop lourde ?)')
  let bin = ''
  for (let i = 0; i < f.bytes.length; i += 0x8000) bin += String.fromCharCode(...f.bytes.subarray(i, i + 0x8000))
  // V0.71 : `files`, la liste complète : l'analyse ne lit que le début d'un gros message et peut manquer les suivantes
  // V0.31.2 : lien privé pour l'ouvrir depuis l'événement du Calendrier (billet de bus, de train…)
  const fid = publish ? await publishFile(env.DB, f) : null
  return { name: f.name, type: f.type, size: f.bytes.length, data: btoa(bin), files: attachmentsOf(raw), ...(fid ? { url: `${origin}/f/${fid}` } : {}) }
}

// ─── Connexion Google (comptes avec portail d'entreprise) ──────────────────────

const STATE_TTL = 15 * 60 * 1000
function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function googleStart(env, origin, hint, driveOnly = false) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error('Ajoute d’abord les secrets GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET (guide e-mails)')
  const state = randomState()
  const pending = (await mailState(env.DB, 'oauthState')).pending ?? {}
  const now = Date.now()
  for (const [k, t] of Object.entries(pending)) if (now - t > STATE_TTL) delete pending[k]
  pending[state] = now
  const drive = Object.fromEntries(Object.entries((await mailState(env.DB, 'oauthState')).drive ?? {}).filter(([k]) => k in pending))
  if (driveOnly) drive[state] = 1
  await saveMailState(env.DB, 'oauthState', { pending, drive })
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/oauth/google/callback`,
    response_type: 'code',
    // V0.37 : connexion « Drive seul » pour le widget Claude : « drive.file » ne voit que les fichiers créés par le Cockpit
    scope: driveOnly ? 'https://www.googleapis.com/auth/drive.file openid email' : 'https://mail.google.com/ openid email',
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
  if (url.searchParams.get('error')) return page('Connexion annulée', `Google a répondu « ${esc(url.searchParams.get('error'))} ». Si ton organisation bloque les applications extérieures, garde le transfert vers La Poste (guide e-mails).`, 400)
  const st = await mailState(env.DB, 'oauthState')
  const at = st.pending?.[state]
  if (!state || !at || Date.now() - at > STATE_TTL) return page('Lien expiré', 'Relance la connexion depuis le Cockpit (Réglages › Jarvis › E-mails).', 400)
  delete st.pending[state]
  const driveOnly = Boolean(st.drive?.[state])
  if (st.drive) delete st.drive[state]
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
  if (driveOnly) {
    // Compte Drive du widget Claude : gardé à part, jamais relevé comme boîte e-mail
    await saveMailState(env.DB, 'drive', { user, refresh: data.refresh_token, at: new Date().toISOString() })
    return page('Google Drive connecté ✓', `Le Cockpit écrira « Cockpit widget.json » dans le Drive de ${esc(user)} (et rien d’autre : il ne voit que ce fichier). Utilise ce même compte dans le connecteur Google Drive de Claude. Tu peux fermer cette page.`)
  }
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
      const input = await body()
      await probeMail(env, connectImpl, new Date(), fetchImpl, input?.force === true)
    }
    const accounts = await mailAccounts(env, fetchImpl)
    const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
    const d = await mailState(env.DB, 'drive')
    const drive = d.user ? { user: d.user, ...(d.wrote ? { wrote: d.wrote } : {}), ...(d.error ? { error: d.error } : {}) } : null
    if (!accounts.length) return json(reply, { configured: false, google, drive })
    const boxes = []
    let read = 0, kept = 0, aside = 0, at = ''
    for (const acc of accounts) {
      const st = await mailState(env.DB, acc.key)
      read += st.read ?? 0; kept += st.kept ?? 0; aside += st.aside ?? 0
      if ((st.at ?? '') > at) at = st.at
      const error = acc.host ? st.error : 'Serveur inconnu : ajoute le secret IMAP_HOST' + acc.suffix
      const state = st.paused ? 'paused' : error ? (acc.host ? (st.kind ?? diagnose(error)) : 'config') : st.okAt || st.at ? 'ok' : 'unknown'
      // V0.34.1 : en pause, ou identifiants refusés et plus aucun essai (disjoncteur)
      // V0.38 : une boîte réglée avant « À lire » repropose l'écran une fois, pour ce nouveau choix
      const fm = await folderMap(env.DB, acc.key)
      const mapped = Boolean(fm && typeof fm.aside === 'string')
      boxes.push({ key: acc.key, box: acc.label, user: acc.user, mapped, ...(acc.google ? { google: true } : {}), ...(st.paused ? { paused: true } : acc.blocked ? { held: true } : {}), at: st.at, read: st.read ?? 0, kept: st.kept ?? 0, aside: st.aside ?? 0, state, ...(st.okAt ? { okAt: st.okAt } : {}), ...(st.checkedAt ? { checkedAt: st.checkedAt } : {}), ...(error ? { error, since: st.since ?? st.checkedAt } : {}), ...(error && st.retryAt ? { retryAt: st.retryAt } : {}) })
    }
    const error = boxes.find((x) => x.error)?.error
    const prefs = await mailState(env.DB, 'prefs')
    return json(reply, { configured: true, google, drive, auto: prefs.auto !== false, at, read, kept, aside, boxes, ...(error ? { error } : {}) })
  }
  // V0.34.1 : mettre une boîte en pause (plus aucune connexion) ou la réactiver
  if (path === '/mail/pause') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    const key = String(input?.acc ?? '')
    if (!(await listAccounts(env, fetchImpl)).some((a) => a.key === key)) return reply('Boîte inconnue', 400)
    const st = await mailState(env.DB, key)
    const { paused: _p, ...rest } = st
    await saveMailState(env.DB, key, input?.paused ? { ...rest, paused: true } : rest)
    return json(reply, { acc: key, paused: Boolean(input?.paused) })
  }
  if (path === '/mail/push') {
    if (!post) return reply('Méthode refusée', 405)
    try { return json(reply, await pushMail(env, await body())) } catch (e) { return reply(String(e?.message ?? e), 400) }
  }
  if (path === '/mail/check') {
    if (!post) return reply('Méthode refusée', 405)
    return json(reply, await pollMail(env, connectImpl, new Date(), fetchImpl))
  }
  if (path === '/mail/list') return json(reply, await listMail(env.DB, { view: url.searchParams.get('view') ?? 'todo', acc: url.searchParams.get('acc') ?? '', sender: url.searchParams.get('sender') ?? '', limit: url.searchParams.get('limit') ?? 200 }))
  if (path === '/mail/read') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    try { return json(reply, await readOne(env, String(input?.id ?? ''), connectImpl, fetchImpl, input?.soft === true)) } catch (e) { return e?.soft ? json(reply, { skipped: true }, 409) : reply(String(e?.message ?? e), 422) }
  }
  if (path === '/mail/older') {
    if (request.method !== 'POST') return reply('POST attendu', 405)
    const b = await request.json().catch(() => ({}))
    return json(reply, await olderMail(env, typeof b.acc === 'string' ? b.acc : '', connectImpl, new Date(), fetchImpl))
  }
  if (path === '/mail/unsubscribe') {
    if (request.method !== 'POST') return reply('POST attendu', 405)
    const b = await request.json().catch(() => ({}))
    try { return json(reply, await unsubscribe(env, String(b.id ?? ''), fetchImpl)) } catch (e) { return json(reply, { error: e instanceof Error ? e.message : 'Désabonnement impossible' }, 400) }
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
    if (input.action === 'snooze' && !input.until) return reply('Date de retour manquante', 400)
    return json(reply, await actOn(env, input.ids, input.action, input.action === 'snooze' ? input.until : input.folder, connectImpl, fetchImpl))
  }
  if (path === '/mail/sender') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    const sender = String(input?.sender ?? '').trim().toLowerCase()
    if (sender.length < 3 || !['trash', 'archive', 'seen', 'keep', 'spam'].includes(input?.action)) return reply('Demande invalide', 400)
    await ensure(env.DB)
    const { results = [] } = await env.DB.prepare("SELECT id FROM mail_msgs WHERE sender = ? AND state IN ('new','sent','kept','snoozed','waiting')").bind(sender).all()
    const r = await actOn(env, results.map((x) => x.id), input.action, undefined, connectImpl, fetchImpl)
    if (['aside', 'ignore', 'important'].includes(input?.rule)) await addRule(env.DB, input.rule, sender)
    return json(reply, { ...r, rule: input?.rule ?? null })
  }
  // GET : la liste pour « Ranger dans… » ; le POST (écran « Dossiers de la boîte ») est plus bas
  if (path === '/mail/folders' && !post) {
    const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === url.searchParams.get('acc'))
    if (!acc) return reply('Boîte inconnue', 404)
    const connect = await connector(connectImpl)
    try {
      const folders = await withImap(env, acc, connect, (imap) => listFolders(imap))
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
    try { return json(reply, { url: await googleStart(env, url.origin, input?.hint, input?.drive === true) }) } catch (e) { return reply(String(e?.message ?? e), 422) }
  }
  if (path === '/mail/folders') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    try { return json(reply, await boxFolders(env, String(input?.acc ?? ''), connectImpl, fetchImpl)) } catch (e) { return reply(String(e?.message ?? e).slice(0, 200), 502) }
  }
  if (path === '/mail/folders/save') {
    if (!post) return reply('Méthode refusée', 405)
    const input = await body()
    const key = String(input?.acc ?? '')
    const acc = (await mailAccounts(env, fetchImpl)).find((a) => a.key === key)
    if (!acc) return reply('Boîte inconnue', 404)
    // V0.38 : « À lire » : dossier choisi, ou créé ici ; puis ce qui est déjà mis de côté y part tout de suite
    const want = { ...(input?.map ?? {}) }
    const connect = await connector(connectImpl)
    if (input?.createAside === true) {
      want.aside = encodeFolder(ASIDE_FOLDER)
      try {
        await withImap(env, acc, connect, async (imap) => {
          try { await imap.cmd(`CREATE "${want.aside}"`) } catch (e) { if (!/exist/i.test(String(e?.message))) throw e }
        })
      } catch (e) { return reply(`Dossier « ${ASIDE_FOLDER} » impossible à créer : ${hide(e, acc)}. Crée-le dans ta boîte, puis choisis-le ici.`.slice(0, 300), 422) }
    }
    const map = await saveFolderMap(env.DB, key, want)
    let tidied = 0, tidyError = ''
    if (map.aside) { try { tidied = await withImap(env, acc, connect, (imap) => tidyAside(env, acc, imap)) } catch (e) { tidyError = hide(e, acc) } }
    return json(reply, { acc: key, map, tidied, ...(tidyError ? { tidyError } : {}) })
  }
  if (path === '/mail/drive/remove') {
    if (!post) return reply('Méthode refusée', 405)
    await saveMailState(env.DB, 'drive', {})
    return json(reply, { ok: true })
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
