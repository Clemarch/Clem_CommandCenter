/**
 * Boîte aux lettres du Cockpit : un Worker Cloudflare (gratuit) + une base D1.
 *
 * Deux casiers :
 *   to-reminders  le Cockpit y dépose ce qui doit partir vers l'app Rappels
 *   to-cockpit    les Raccourcis y déposent captures, cochages et ajouts
 *
 * Chaque côté dépose, relève, puis acquitte ce qu'il a traité (rien ne se perd
 * si un Raccourci échoue en cours de route).
 *
 *   GET  /health                         sans clé : « ok cockpit-mailbox 2 · base OK · clé OK » (ou ce qui manque)
 *   POST /box/<casier>[?replace=1]       dépose le corps (texte). replace=1 vide d'abord le casier
 *   GET  /box/<casier>[?format=json]     relève : texte + dernière ligne « #cursor:<n> », ou JSON
 *   POST /box/<casier>/ack?upto=<n>      efface ce qui a été relevé (jusqu'à n inclus)
 *
 * Clé : en-tête « Authorization: Bearer <clé> » ou paramètre « ?key=<clé> ».
 * Réglages Cloudflare : variable secrète TOKEN, liaison D1 nommée DB.
 * Fichier autonome : on peut le coller tel quel dans l'éditeur du tableau de bord.
 */

const BOXES = new Set(['to-reminders', 'to-cockpit'])
const MAX_BODY = 64 * 1024
const MAX_PENDING = 500
const KEEP_DAYS = 30

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
}

const ready = new WeakSet()
async function ensureSchema(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, box TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL)').run()
  await db.prepare('CREATE INDEX IF NOT EXISTS entries_box ON entries (box, seq)').run()
  ready.add(db)
}

function reply(body, status = 200, type = 'text/plain; charset=utf-8') {
  return new Response(body, { status, headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store' } })
}

/** Comparaison à durée constante (évite de deviner la clé caractère par caractère). */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

function keyOf(request, url) {
  const h = request.headers.get('Authorization') || ''
  const m = h.match(/^Bearer\s+(.+)$/i)
  return m ? m[1].trim() : url.searchParams.get('key') || ''
}

export async function handle(request, env) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (url.pathname === '/health') {
    const base = env.DB ? 'base OK' : 'base D1 manquante (liaison DB)'
    const cle = env.TOKEN ? 'clé OK' : 'clé manquante (secret TOKEN)'
    return reply(`ok cockpit-mailbox 2 · ${base} · ${cle}`)
  }
  if (!env.TOKEN || !env.DB) return reply('Worker incomplet : ajoute la variable TOKEN et la liaison D1 « DB ».', 500)
  if (!sameSecret(keyOf(request, url), env.TOKEN)) return reply('Clé refusée', 401)

  const m = url.pathname.match(/^\/box\/([a-z-]+)(\/ack)?\/?$/)
  if (!m || !BOXES.has(m[1])) return reply('Introuvable', 404)
  const box = m[1]
  const db = env.DB
  await ensureSchema(db)

  if (m[2]) {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    const raw = url.searchParams.get('upto') ?? (await request.text())
    const upto = Number(String(raw).match(/\d+/)?.[0] ?? NaN)
    if (!Number.isFinite(upto)) return reply('upto manquant', 400)
    const r = await db.prepare('DELETE FROM entries WHERE box = ? AND seq <= ?').bind(box, upto).run()
    return reply(`ok ${r.meta?.changes ?? 0}`)
  }

  if (request.method === 'POST') {
    const body = (await request.text()).replace(/\r\n/g, '\n').trim()
    if (!body) return reply('Corps vide', 400)
    if (body.length > MAX_BODY) return reply('Trop long', 413)
    const cutoff = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString()
    await db.prepare('DELETE FROM entries WHERE at < ?').bind(cutoff).run()
    if (url.searchParams.get('replace') === '1') await db.prepare('DELETE FROM entries WHERE box = ?').bind(box).run()
    const count = await db.prepare('SELECT COUNT(*) AS n FROM entries WHERE box = ?').bind(box).first()
    if ((count?.n ?? 0) >= MAX_PENDING) return reply('Casier plein : relève-le d’abord', 429)
    const r = await db.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind(box, new Date().toISOString(), body).run()
    return reply(`ok ${r.meta?.last_row_id ?? ''}`.trim())
  }

  if (request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT seq, at, body FROM entries WHERE box = ? ORDER BY seq').bind(box).all()
    const cursor = results.length ? results[results.length - 1].seq : 0
    if (url.searchParams.get('format') === 'json') {
      return reply(JSON.stringify({ cursor, entries: results.map((e) => ({ seq: e.seq, at: e.at, text: e.body })) }), 200, 'application/json; charset=utf-8')
    }
    return reply([...results.map((e) => e.body), `#cursor:${cursor}`].join('\n'))
  }

  return reply('Méthode refusée', 405)
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env)
    } catch (e) {
      return reply(`Erreur : ${e && e.message ? e.message : e}`, 500)
    }
  },
}
