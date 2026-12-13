/**
 * Sauvegarde automatique hors de l'iPhone (V0.31).
 *
 * Safari ne laisse pas une app web écrire seule dans iCloud Drive. Le Cockpit dépose donc chaque semaine
 * une copie compressée (gzip, sans les médias) de ses données dans la boîte aux lettres : si l'iPhone
 * est perdu ou Safari vidé, tout se restaure depuis Réglages. Les 4 dernières sont gardées.
 *
 *   POST /backup          (clé principale) corps gzip → { at, size }
 *   GET  /backup          (clé principale) → [{ at, size }] du plus récent au plus ancien
 *   GET  /backup/latest   (clé principale) → la plus récente (gzip)
 */

const MAX_BACKUP = 1_900_000 // D1 : 2 Mo par ligne au plus
const KEEP = 4

const ready = new WeakSet()
async function ensureBackups(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS backups (at TEXT PRIMARY KEY, size INTEGER NOT NULL, data BLOB NOT NULL)').run()
  ready.add(db)
}

const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b

export async function handleBackup(request, env, path, reply) {
  const db = env.DB
  await ensureBackups(db)
  const json = (v, status = 200) => reply(JSON.stringify(v), status, 'application/json; charset=utf-8')
  if (path === '/backup' && request.method === 'POST') {
    const buf = new Uint8Array(await request.arrayBuffer())
    if (!isGzip(buf)) return reply('Sauvegarde attendue au format gzip', 400)
    if (buf.length > MAX_BACKUP) return reply('Sauvegarde trop lourde (2 Mo au plus) : fais une sauvegarde manuelle dans Fichiers', 413)
    const at = new Date().toISOString()
    await db.prepare('INSERT OR REPLACE INTO backups (at, size, data) VALUES (?, ?, ?)').bind(at, buf.length, buf).run()
    await db.prepare('DELETE FROM backups WHERE at NOT IN (SELECT at FROM backups ORDER BY at DESC LIMIT ?)').bind(KEEP).run()
    return json({ at, size: buf.length })
  }
  if (path === '/backup' && request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT at, size FROM backups ORDER BY at DESC').all()
    return json(results.map((r) => ({ at: r.at, size: r.size })))
  }
  if (path === '/backup/latest' && request.method === 'GET') {
    const row = await db.prepare('SELECT data FROM backups ORDER BY at DESC LIMIT 1').first()
    if (!row) return reply('Aucune sauvegarde', 404)
    // D1 rend un BLOB sous forme de tableau d'octets
    return reply(new Uint8Array(row.data), 200, 'application/gzip')
  }
  return reply('Méthode refusée', 405)
}
