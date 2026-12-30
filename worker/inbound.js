/**
 * Fichiers reçus (V0.71) : ce que la feuille de partage envoie (PDF, Word, tableur, billet Wallet, image de billet…)
 * attend ici, entier, que l'iPhone le range dans Documents. Avant, seul le texte partait et le fichier était perdu.
 *
 *   GET  /inbound              (clé principale) → [{ id, name, type, size, parts, at, kind, consigne, text }]
 *   GET  /inbound/<id>/<n>     (clé principale) → le morceau n (base64)
 *   POST /inbound/<id>/ack     (clé principale) → rangé sur l'iPhone : effacé d'ici
 *
 * Le dépôt passe par /capture (clé des raccourcis acceptée). Rien n'est lu par l'IA ici, et ce qui n'a pas été relevé
 * est effacé au bout de 30 jours.
 */
import { newShareId } from './share.js'

export const INBOUND_MAX = 30 * 1024 * 1024
// D1 : 2 Mo par ligne au plus. En base64 : un BLOB partirait nombre par nombre, trop lent pour le Worker gratuit
const PART = 1_350_000
const PENDING_MAX = 150_000_000
const KEEP_DAYS = 30
const TEXT_MAX = 900_000

const ready = new WeakSet()
async function ensureInbound(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS inbound (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, parts INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, consigne TEXT NOT NULL, text TEXT NOT NULL)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS inbound_parts (id TEXT NOT NULL, part INTEGER NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, part))').run()
  ready.add(db)
}

function base64(buf) {
  const bytes = new Uint8Array(buf)
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64()
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * Garde un fichier reçu. `kind` : « doc » (à ranger) ou « image » (déjà lue : un document seulement si c'est un billet,
 * une réservation, une facture…). Lève une erreur lisible s'il ne tient pas : l'expéditeur doit le savoir.
 */
export async function keepInbound(db, { name, type, buf, kind = 'doc', consigne = '', text = '' }, now = new Date()) {
  const label = String(name || 'document').slice(0, 160)
  if (buf.byteLength > INBOUND_MAX) throw new Error(`« ${label} » est trop lourd (30 Mo au plus)`)
  await ensureInbound(db)
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()
  await db.prepare('DELETE FROM inbound_parts WHERE at < ?').bind(cutoff).run()
  await db.prepare('DELETE FROM inbound WHERE at < ?').bind(cutoff).run()
  const waiting = await db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM inbound').first()
  if ((waiting?.n ?? 0) + buf.byteLength > PENDING_MAX) throw new Error('Trop de fichiers en attente : ouvre le Cockpit pour les ranger')
  const id = newShareId()
  const parts = Math.max(1, Math.ceil(buf.byteLength / PART))
  for (let i = 0; i < parts; i++) await db.prepare('INSERT INTO inbound_parts (id, part, at, data) VALUES (?, ?, ?, ?)').bind(id, i, now.toISOString(), base64(buf.slice(i * PART, (i + 1) * PART))).run()
  // La fiche en dernier : un envoi coupé n'annonce jamais un fichier incomplet
  await db.prepare('INSERT INTO inbound (id, name, type, size, parts, at, kind, consigne, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, label, String(type || '').slice(0, 100), buf.byteLength, parts, now.toISOString(), kind, String(consigne).slice(0, 2000), String(text).slice(0, TEXT_MAX)).run()
  return id
}

/** V0.79 : une image reçue, prête à montrer à l'IA. null : absente, trop lourde ou d'un format qu'elle ne lit pas. */
export async function inboundImage(db, id) {
  await ensureInbound(db)
  const r = await db.prepare('SELECT type, size, parts FROM inbound WHERE id = ?').bind(id).first()
  if (!r || r.parts !== 1 || r.size > 1_800_000 || !/^image\/(?:jpeg|png|webp|gif)$/.test(r.type)) return null
  const p = await db.prepare('SELECT data FROM inbound_parts WHERE id = ? AND part = 0').bind(id).first()
  return p ? { type: r.type, data: p.data } : null
}

/**
 * V0.74 : un fichier déposé dans « À ranger », envoyé morceau par morceau, déjà en base64 : il est gardé tel quel, sans
 * rien décoder. Annoncé à l'app quand tous ses morceaux sont là. Rejouer un envoi coupé ne fait pas de double.
 */
export async function keepPart(db, { id, name, size, part, parts, data }, now = new Date()) {
  const label = String(name || 'document').slice(0, 160)
  if (!/^[A-Za-z0-9]{24}$/.test(id) || !Number.isInteger(part) || !Number.isInteger(parts) || part < 0 || part >= parts || parts > 100 || !(size > 0)) throw new Error('Morceau mal désigné')
  if (size > INBOUND_MAX) throw new Error(`« ${label} » est trop lourd (30 Mo au plus)`)
  if (!data || data.length > 1_900_000) throw new Error('Morceau trop lourd')
  await ensureInbound(db)
  // Les morceaux d'un envoi jamais fini s'en vont avec le reste, au bout de 30 jours
  if (part === 0) await db.prepare('DELETE FROM inbound_parts WHERE at < ?').bind(new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()).run()
  const waiting = await db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM inbound').first()
  if ((waiting?.n ?? 0) + size > PENDING_MAX) throw new Error('Trop de fichiers en attente : ouvre le Cockpit pour les ranger')
  await db.prepare('INSERT OR REPLACE INTO inbound_parts (id, part, at, data) VALUES (?, ?, ?, ?)').bind(id, part, now.toISOString(), data).run()
  const got = await db.prepare('SELECT COUNT(*) AS n FROM inbound_parts WHERE id = ?').bind(id).first()
  if (got.n === parts) await db.prepare('INSERT OR REPLACE INTO inbound (id, name, type, size, parts, at, kind, consigne, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, label, '', size, parts, now.toISOString(), 'doc', '', '').run()
}

export async function handleInbound(request, env, path, reply) {
  const db = env.DB
  await ensureInbound(db)
  const json = (v) => reply(JSON.stringify(v), 200, 'application/json; charset=utf-8')
  if (path === '/inbound' && request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT id, name, type, size, parts, at, kind, consigne, text FROM inbound ORDER BY at LIMIT 40').all()
    return json(results)
  }
  const m = path.match(/^\/inbound\/([A-Za-z0-9]{24})\/(ack|\d{1,3})$/)
  if (!m) return reply('Introuvable', 404)
  if (m[2] === 'ack') {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    await db.prepare('DELETE FROM inbound WHERE id = ?').bind(m[1]).run()
    await db.prepare('DELETE FROM inbound_parts WHERE id = ?').bind(m[1]).run()
    return reply('ok')
  }
  if (request.method !== 'GET') return reply('Méthode refusée', 405)
  const row = await db.prepare('SELECT data FROM inbound_parts WHERE id = ? AND part = ?').bind(m[1], Number(m[2])).first()
  return row ? reply(row.data) : reply('Introuvable', 404)
}
