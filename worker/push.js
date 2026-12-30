/**
 * Notifications iPhone (V0.23) : Web Push standard (RFC 8030, 8291, 8292), sans dépendance.
 * Le Cockpit (installé sur l'écran d'accueil) s'abonne, puis dépose à chaque synchro la liste des
 * notifications à venir (briefing 1 h avant un rendez-vous, digest du matin et du soir, chevauchements).
 * Un déclencheur planifié (cron, chaque minute depuis la V0.66) envoie celles qui sont dues.
 *
 *   GET  /push/key        clé publique VAPID (créée au premier appel, gardée dans D1)
 *   POST /push/subscribe  JSON { subscription, origin } : enregistre l'iPhone
 *   POST /push/schedule   JSON { items: [{ id, at, title, body, url? }] } : remplace ce qui n'est pas encore parti
 *   POST /push/test       envoie tout de suite « Notifications activées »
 *   GET  /push/bark       (V0.66) Bark est-il prêt, et chiffré ? V0.67 : prochaine relance, dernier envoi, dernier passage du cron
 *   POST /push/bark       { kind } : envoie un essai de ce genre ; { kind, later: true } : l'essai passe par la file, comme une vraie relance
 *
 * V0.66 : un élément avec `bark: <genre>` part par Bark (voir bark.js), ou par ici si Bark ne répond pas.
 */

import { BARK_KINDS, barkCipher, barkTarget, sendBark, volOf } from './bark.js'

const enc = new TextEncoder()

export function b64url(bytes) {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function unb64url(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let i = 0
  for (const p of parts) { out.set(p, i); i += p.length }
  return out
}
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

/**
 * Chiffre un message pour un abonnement (RFC 8291, aes128gcm, un seul enregistrement).
 * `fixed` (tests) : sel et paire éphémère imposés.
 */
export async function encryptPayload(sub, payload, fixed = {}) {
  const uaPublic = unb64url(sub.keys.p256dh)
  const authSecret = unb64url(sub.keys.auth)
  const as = fixed.keyPair ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256))
  const prkKey = await hmac(authSecret, ecdh)
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))
  const salt = fixed.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const prk = await hmac(salt, ikm)
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16)
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const plain = concat(typeof payload === 'string' ? enc.encode(payload) : payload, new Uint8Array([2]))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain))
  const rs = new Uint8Array([0, 0, 16, 0]) // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher)
}

/** Jeton VAPID (RFC 8292) : JWT ES256 signé avec la clé privée du Worker. */
export async function vapidAuth(endpoint, keys, sub) {
  const aud = new URL(endpoint).origin
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })))
  const priv = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, enc.encode(`${header}.${claims}`))
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`
}

const ready = new WeakSet()
export async function ensurePush(db) { await schema(db) }
async function schema(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS push_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, body TEXT NOT NULL, origin TEXT, at TEXT NOT NULL)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS push_queue (id TEXT PRIMARY KEY, due TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0)').run()
  ready.add(db)
}

/** Paire VAPID du Worker : créée une fois, gardée dans D1 (changer de clé obligerait à se réabonner). */
export async function vapidKeys(db) {
  await schema(db)
  const row = await db.prepare('SELECT value FROM push_kv WHERE key = ?').bind('vapid').first()
  if (row?.value) return JSON.parse(row.value)
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const keys = { publicKey: b64url(await crypto.subtle.exportKey('raw', kp.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', kp.privateKey) }
  await db.prepare('INSERT OR IGNORE INTO push_kv (key, value) VALUES (?, ?)').bind('vapid', JSON.stringify(keys)).run()
  const again = await db.prepare('SELECT value FROM push_kv WHERE key = ?').bind('vapid').first()
  return again?.value ? JSON.parse(again.value) : keys
}

/** Étiquette courte et unique d'une notification (32 caractères au plus) : coupée, deux rendez-vous du même calendrier avaient la même. */
export async function topicOf(tag) { return b64url(await crypto.subtle.digest('SHA-256', enc.encode(String(tag)))).slice(0, 32) }

/**
 * V0.66 : format déclaratif pour l'iPhone (iOS 18.4+). iOS affiche la notification lui-même, même si le code de l'app échoue.
 * Les champs d'origine restent à la racine pour les autres navigateurs (public/push-sw.js).
 */
export function payloadOf(sub, message, base) {
  if (!/^https:\/\/[^/]*\.push\.apple\.com\//.test(sub.endpoint) || !/^https:\/\//.test(base ?? '')) return message
  return { ...message, web_push: 8030, notification: { title: message.title || 'Cockpit', lang: 'fr', body: message.body ?? '', navigate: new URL(message.url || '', base).href, ...(message.tag ? { tag: message.tag } : {}) } }
}

/** Envoie une notification à un abonnement ; renvoie le statut HTTP du service de push (Apple, Google…). */
export async function sendPush(sub, message, keys, contact, fetchImpl = fetch) {
  const body = await encryptPayload(sub, JSON.stringify(payloadOf(sub, message, contact)))
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(sub.endpoint, keys, contact),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: '3600', Urgency: 'high', ...(message.tag ? { Topic: await topicOf(message.tag) } : {}),
    },
    body,
  })
  return res.status
}

const LAST = 'barkLast', CRON = 'cronAt', TRIAL = 'essai:'
const setKv = (db, key, value) => db.prepare('INSERT OR REPLACE INTO push_kv (key, value) VALUES (?, ?)').bind(key, value).run()

/** V0.67 : où en sont les relances, pour voir dans le Cockpit ce qui bloque. Aucun titre n'est renvoyé. */
async function barkState(env) {
  const now = new Date().toISOString()
  const wait = await env.DB.prepare(`SELECT COUNT(*) AS n, MIN(due) AS at FROM push_queue WHERE sent = 0 AND due > ? AND json_extract(body, '$.bark') IS NOT NULL`).bind(now).first()
  const { results = [] } = await env.DB.prepare('SELECT key, value FROM push_kv WHERE key IN (?, ?)').bind(LAST, CRON).all()
  const kv = Object.fromEntries(results.map((r) => [r.key, r.value]))
  return { ready: Boolean(barkTarget(env)), cipher: barkCipher(env), waiting: wait?.n ?? 0, next: wait?.at ?? null, last: kv[LAST] ? JSON.parse(kv[LAST]) : null, cronAt: kv[CRON] ?? null }
}

const json = (o, status = 200, cors = {}) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
const contactOf = (origin) => (/^https:\/\//.test(origin ?? '') ? origin : 'https://github.com/Clemarch/Clem_CommandCenter')

async function sendToAll(env, message, fetchImpl) {
  const keys = await vapidKeys(env.DB)
  const { results = [] } = await env.DB.prepare('SELECT endpoint, body, origin FROM push_subs').all()
  let ok = 0
  for (const r of results) {
    try {
      const status = await sendPush(JSON.parse(r.body), message, keys, contactOf(r.origin), fetchImpl)
      if (status === 404 || status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(r.endpoint).run()
      else if (status < 300) ok++
    } catch { /* un abonnement cassé ne bloque pas les autres */ }
  }
  return { ok, subs: results.length }
}

export async function handlePush(request, env, path, cors, fetchImpl = fetch) {
  await schema(env.DB)
  if (path === '/push/key') return json({ key: (await vapidKeys(env.DB)).publicKey }, 200, cors)
  if (path === '/push/bark' && request.method === 'GET') return json(await barkState(env), 200, cors)
  if (request.method !== 'POST') return json({ error: 'Méthode refusée' }, 405, cors)
  let input
  try { input = await request.json() } catch { input = {} }
  if (path === '/push/subscribe') {
    const s = input?.subscription
    if (!s?.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return json({ error: 'Abonnement invalide' }, 400, cors)
    if (input.remove) { await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(s.endpoint).run(); return json({ ok: true }, 200, cors) }
    await env.DB.prepare('INSERT OR REPLACE INTO push_subs (endpoint, body, origin, at) VALUES (?, ?, ?, ?)').bind(s.endpoint, JSON.stringify({ endpoint: s.endpoint, keys: s.keys }), String(input.origin ?? '').slice(0, 200), new Date().toISOString()).run()
    const { results = [] } = await env.DB.prepare('SELECT endpoint FROM push_subs ORDER BY at DESC').all()
    // Au plus 5 appareils : les plus anciens abonnements s'effacent
    for (const r of results.slice(5)) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(r.endpoint).run()
    return json({ ok: true }, 200, cors)
  }
  if (path === '/push/schedule') {
    const items = Array.isArray(input?.items) ? input.items.slice(0, 120) : null
    if (!items) return json({ error: 'items manquant' }, 400, cors)
    // Un essai en attente survit à une synchro. `keepBark` : l'appareil n'utilise pas Bark, il ne touche pas aux relances d'un autre.
    await env.DB.prepare(`DELETE FROM push_queue WHERE (sent = 0 AND id NOT LIKE '${TRIAL}%' AND id NOT LIKE 'work:%' AND id NOT LIKE 'mission:%'${input.keepBark ? " AND json_extract(body, '$.bark') IS NULL" : ''}) OR due < ?`).bind(new Date(Date.now() - 3 * 864e5).toISOString()).run()
    let n = 0
    for (const it of items) {
      const due = new Date(it?.at)
      if (!it?.id || !it?.title || Number.isNaN(due.getTime())) continue
      const msg = { title: String(it.title).slice(0, 120), body: String(it.body ?? '').slice(0, 600), url: String(it.url ?? '').slice(0, 300), tag: String(it.id).slice(0, 120), ...(BARK_KINDS[it.bark] ? { bark: it.bark, ...volOf(it.vol) } : {}) }
      // Une notification déjà partie ne repart pas (même id)
      await env.DB.prepare('INSERT OR IGNORE INTO push_queue (id, due, body, sent) VALUES (?, ?, ?, 0)').bind(String(it.id).slice(0, 120), due.toISOString(), JSON.stringify(msg)).run()
      n++
    }
    return json({ ok: true, scheduled: n, bark: Boolean(barkTarget(env)) }, 200, cors)
  }
  if (path === '/push/bark') {
    const kind = BARK_KINDS[input?.kind] ? input.kind : 'rappel'
    const title = `Essai : ${BARK_KINDS[kind].label.toLowerCase()}`
    if (input?.later) {
      if (!barkTarget(env)) return json({ ok: false }, 200, cors)
      const at = new Date(Date.now() + 60_000).toISOString()
      const msg = { title, body: 'Partie toute seule du serveur, comme une vraie relance.', tag: `${TRIAL}${at}`, bark: kind, ...volOf(input.vol) }
      await env.DB.prepare('INSERT OR IGNORE INTO push_queue (id, due, body, sent) VALUES (?, ?, ?, 0)').bind(msg.tag, at, JSON.stringify(msg)).run()
      return json({ ok: true, at }, 200, cors)
    }
    const ok = await sendBark(env, { title, body: 'Voilà à quoi ressemblera cette relance.', ...volOf(input?.vol) }, kind, fetchImpl)
    return json({ ok }, 200, cors)
  }
  if (path === '/push/test') {
    const r = await sendToAll(env, { title: 'Cockpit', body: 'Notifications activées : Jarvis te préviendra ici.', tag: 'test' }, fetchImpl)
    return json({ ok: r.ok > 0, ...r }, 200, cors)
  }
  return json({ error: 'Introuvable' }, 404, cors)
}

/** Cron : envoie ce qui est dû (et pas plus vieux de 2 h : une notification périmée ne sert à rien). */
export async function runDuePushes(env, now = new Date(), fetchImpl = fetch) {
  if (!env.DB) return { sent: 0 }
  await schema(env.DB)
  await setKv(env.DB, CRON, now.toISOString())
  const { results = [] } = await env.DB.prepare('SELECT id, body, due FROM push_queue WHERE sent = 0 AND due <= ? ORDER BY due LIMIT 20').bind(now.toISOString()).all()
  let sent = 0
  for (const r of results) {
    // Un passage par minute : deux passages qui se chevauchent n'envoient pas deux fois
    const took = await env.DB.prepare('UPDATE push_queue SET sent = 1 WHERE id = ? AND sent = 0').bind(r.id).run()
    if (!took?.meta?.changes) continue
    if (now.getTime() - new Date(r.due).getTime() > 2 * 3600_000) continue
    const msg = JSON.parse(r.body)
    // V0.36 : le résumé du matin dit aussi où en sont les e-mails (compté au moment d'envoyer)
    if (String(r.id).startsWith('digest:morning')) {
      const { mailDigest } = await import('./mailcenter.js')
      const line = await mailDigest(env.DB, now)
      if (line) msg.body = `${msg.body ? `${msg.body}\n` : ''}${line}`.slice(0, 700)
    }
    // V0.79 : ce que le serveur a trouvé depuis rejoint le résumé, au lieu d'un second message
    if (String(r.id).startsWith('digest:')) {
      const { joinDigest } = await import('./work.js')
      const more = await joinDigest(env.DB, String(r.id), now).catch(() => '')
      if (more) msg.body = `${more}${msg.body ? `\n${msg.body}` : ''}`.slice(0, 900)
    }
    const { bark, extra: _extra, log: _log, ...plain } = msg
    if (bark) {
      const ok = await sendBark(env, plain, bark, fetchImpl)
      await setKv(env.DB, LAST, JSON.stringify({ at: now.toISOString(), kind: bark, ok }))
      if (ok) { sent++; continue }
    }
    const res = await sendToAll(env, plain, fetchImpl)
    sent += res.ok
    // V0.67 : ni Bark ni le Cockpit n'ont pris la relance. Elle repart à la minute suivante, au lieu d'être perdue.
    if (bark && !res.ok) await env.DB.prepare('UPDATE push_queue SET sent = 0 WHERE id = ?').bind(r.id).run()
  }
  return { sent }
}
