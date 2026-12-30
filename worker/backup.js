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
 *
 * V0.58 : photos, PDF et vocaux, un par un et une seule fois chacun, en morceaux (D1 : 2 Mo par ligne).
 *   POST /backup/media?id=…&part=0&parts=3   corps binaire → ok
 *   GET  /backup/media                       → [{ id, size }] (fichiers complets seulement)
 *   GET  /backup/media?id=…&part=0           → un morceau ; en-tête X-Parts : nombre de morceaux
 *   POST /backup/media/keep  { ids }         → ce qui n'est plus sur l'iPhone depuis 60 jours est retiré
 */

const MAX_BACKUP = 1_900_000 // D1 : 2 Mo par ligne au plus
const KEEP = 4
/** Place laissée aux médias : la base gratuite fait 500 Mo, e-mails et casiers compris. */
const MAX_MEDIA = 400_000_000
const MAX_PART = 1_900_000
const MAX_PARTS = 60
const MEDIA_KEEP_DAYS = 60

const ready = new WeakSet()
export async function ensureBackups(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS backups (at TEXT PRIMARY KEY, size INTEGER NOT NULL, data BLOB NOT NULL)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS media (id TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL, size INTEGER NOT NULL, seen TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, part))').run()
  ready.add(db)
}

const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b

export async function handleBackup(request, env, path, reply) {
  const db = env.DB
  await ensureBackups(db)
  const json = (v, status = 200) => reply(JSON.stringify(v), status, 'application/json; charset=utf-8')
  if (path.startsWith('/backup/media')) return handleMedia(request, db, path, reply, json)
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

const COMPLETE = 'SELECT id, SUM(size) AS size FROM media GROUP BY id HAVING COUNT(*) = MAX(parts)'

async function handleMedia(request, db, path, reply, json) {
  const url = new URL(request.url)
  const now = new Date()
  if (path === '/backup/media/keep' && request.method === 'POST') {
    const input = await request.json().catch(() => null)
    const ids = Array.isArray(input?.ids) ? input.ids.filter((x) => typeof x === 'string') : []
    // Un iPhone vide (app réinstallée, pas encore restaurée) ne doit rien effacer ici
    if (!ids.length) return json({ removed: 0 })
    await db.prepare('UPDATE media SET seen = ? WHERE id IN (SELECT value FROM json_each(?))').bind(now.toISOString(), JSON.stringify(ids)).run()
    const r = await db.prepare('DELETE FROM media WHERE seen < ?').bind(new Date(now.getTime() - MEDIA_KEEP_DAYS * 864e5).toISOString()).run()
    return json({ removed: r.meta?.changes ?? 0 })
  }
  if (path !== '/backup/media') return reply('Introuvable', 404)
  const id = url.searchParams.get('id')
  const part = Number(url.searchParams.get('part') ?? 0)
  if (request.method === 'GET' && !id) return json(((await db.prepare(COMPLETE).all()).results ?? []).map((r) => ({ id: r.id, size: r.size })))
  if (!id || !/^[\w:.-]{1,80}$/.test(id) || !Number.isInteger(part) || part < 0) return reply('Fichier mal désigné', 400)
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT parts, data FROM media WHERE id = ? AND part = ?').bind(id, part).first()
    if (!row) return reply('Introuvable', 404)
    const res = reply(new Uint8Array(row.data), 200, 'application/octet-stream')
    res.headers.set('X-Parts', String(row.parts))
    res.headers.set('Access-Control-Expose-Headers', 'X-Parts')
    return res
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  const parts = Number(url.searchParams.get('parts') ?? 1)
  if (!Number.isInteger(parts) || parts < 1 || part >= parts) return reply('Morceau mal numéroté', 400)
  if (parts > MAX_PARTS) return reply('Fichier trop lourd pour la copie automatique', 413)
  const buf = new Uint8Array(await request.arrayBuffer())
  if (!buf.length) return reply('Morceau vide', 400)
  if (buf.length > MAX_PART) return reply('Morceau trop lourd (2 Mo au plus)', 413)
  const used = await db.prepare('SELECT SUM(size) AS n FROM media WHERE NOT (id = ? AND part = ?)').bind(id, part).first()
  if ((used?.n ?? 0) + buf.length > MAX_MEDIA) return reply('Plus de place pour les photos et PDF', 507)
  await db.prepare('INSERT OR REPLACE INTO media (id, part, parts, size, seen, data) VALUES (?, ?, ?, ?, ?, ?)').bind(id, part, parts, buf.length, now.toISOString(), buf).run()
  return json({ ok: true })
}
