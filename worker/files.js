/**
 * Fichiers liés (V0.31.2) : un billet ou une confirmation tirée d'un e-mail, ouvrable depuis l'événement
 * du Calendrier de l'iPhone. Le lien contient 24 caractères aléatoires (impossible à deviner), le fichier
 * est gardé 120 jours puis effacé ; il peut être retiré avant.
 *
 *   GET  /f/<id>            (public) le fichier, affiché par Safari
 *   POST /files/<id>/delete (clé principale) retire le lien
 */
import { newShareId } from './share.js'

export const FILE_MAX = 1_900_000 // D1 : 2 Mo par ligne au plus
const KEEP_DAYS = 120
const ID_RE = /^[A-Za-z0-9]{24}$/

const ready = new WeakSet()
async function ensureFiles(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, at TEXT NOT NULL)').run()
  ready.add(db)
}

/** Garde un fichier et renvoie son identifiant public (ou null s'il est trop lourd). */
export async function publishFile(db, { name, type, bytes }, now = new Date()) {
  if (!bytes?.length || bytes.length > FILE_MAX) return null
  await ensureFiles(db)
  await db.prepare('DELETE FROM files WHERE at < ?').bind(new Date(now.getTime() - KEEP_DAYS * 864e5).toISOString()).run()
  const id = newShareId()
  await db.prepare('INSERT INTO files (id, name, type, data, at) VALUES (?, ?, ?, ?, ?)').bind(id, String(name).slice(0, 120), String(type).slice(0, 80), bytes, now.toISOString()).run()
  return id
}

const SAFE_TYPES = /^(application\/pdf|image\/(png|jpe?g|gif|webp|heic)|text\/plain)$/i

export async function servePublicFile(env, id) {
  const missing = () => new Response('Ce lien n’existe pas ou a expiré.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  if (!ID_RE.test(id) || !env.DB) return missing()
  await ensureFiles(env.DB)
  const row = await env.DB.prepare('SELECT name, type, data FROM files WHERE id = ?').bind(id).first()
  if (!row) return missing()
  // Seuls des types inoffensifs s'affichent ; le reste se télécharge (jamais de HTML servi depuis ce domaine)
  const type = SAFE_TYPES.test(row.type) ? row.type : 'application/octet-stream'
  const disp = `${type === 'application/octet-stream' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(row.name)}`
  return new Response(new Uint8Array(row.data), { status: 200, headers: { 'Content-Type': type, 'Content-Disposition': disp, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox", 'Referrer-Policy': 'no-referrer' } })
}

export async function deleteFile(env, id) {
  if (!ID_RE.test(id)) return false
  await ensureFiles(env.DB)
  const r = await env.DB.prepare('DELETE FROM files WHERE id = ?').bind(id).run()
  return (r.meta?.changes ?? 0) > 0
}
