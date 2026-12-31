/**
 * Sauvegarde automatique hors de l'iPhone (V0.31).
 *
 * Safari ne laisse pas une app web écrire seule dans iCloud Drive. Le Cockpit dépose donc chaque jour (chaque semaine
 * jusqu'à la V1.03) une copie compressée (gzip, sans les médias) de ses données dans la boîte aux lettres : si l'iPhone
 * est perdu ou Safari vidé, tout se restaure depuis Réglages, à la date choisie.
 *
 *   POST /backup          (clé principale) corps gzip, 1,9 Mo au plus → { at, size }
 *   GET  /backup          (clé principale) → [{ at, size, parts }] du plus récent au plus ancien, copies entières seulement
 *   GET  /backup/latest   (clé principale) → la plus récente (gzip), d'un seul tenant
 *
 * V1.04 : une copie plus lourde arrive et repart en morceaux, comme les photos. Le premier envoi rend sa date (`at`), que les
 * suivants rappellent ; elle n'apparaît dans la liste qu'entière.
 *   POST /backup/part?part=0&parts=3            corps gzip → { at }
 *   POST /backup/part?at=…&part=1&parts=3       → { at }, puis { at, size } au dernier
 *   GET  /backup/part?at=…&part=0               → un morceau ; en-tête X-Parts : nombre de morceaux
 *
 * V0.58 : photos, PDF et vocaux, un par un et une seule fois chacun, en morceaux (D1 : 2 Mo par ligne).
 *   POST /backup/media?id=…&part=0&parts=3   corps binaire → ok
 *   GET  /backup/media                       → [{ id, size }] (fichiers complets seulement)
 *   GET  /backup/media?id=…&part=0           → un morceau ; en-tête X-Parts : nombre de morceaux
 *   POST /backup/media/keep  { ids }         → ce qui n'est plus sur l'iPhone depuis 60 jours est retiré
 */

const MAX_BACKUP = 1_900_000 // D1 : 2 Mo par ligne au plus
const MAX_BACKUP_PARTS = 20
/** Place laissée aux médias : la base gratuite fait 500 Mo, e-mails et casiers compris. */
const MAX_MEDIA = 400_000_000
const MAX_PART = 1_900_000
const MAX_PARTS = 60
const MEDIA_KEEP_DAYS = 60

const ready = new WeakSet()
export async function ensureBackups(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS backups (at TEXT PRIMARY KEY, size INTEGER NOT NULL, data BLOB NOT NULL)').run()
  // Le premier morceau d'une copie entière est dans « backups », avec sa taille totale ; les suivants restent ici
  await db.prepare('CREATE TABLE IF NOT EXISTS backup_parts (at TEXT NOT NULL, part INTEGER NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (at, part))').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS media (id TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL, size INTEGER NOT NULL, seen TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, part))').run()
  ready.add(db)
}

const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b

/**
 * Les copies à garder : les deux dernières, une par jour pendant 7 jours, une par semaine pendant 4 semaines, une par mois
 * pendant 3 mois, puis une par trimestre, sans limite. Dans chaque période, la plus récente.
 */
export function copiesToKeep(ats, now = new Date()) {
  const recent = [...ats].sort().reverse()
  const keep = new Set(recent.slice(0, 2))
  const taken = new Set()
  for (const at of recent) {
    const d = new Date(at)
    const days = (now.getTime() - d.getTime()) / 864e5
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))).toISOString().slice(0, 10)
    const slots = [days < 7 && `jour ${at.slice(0, 10)}`, days < 28 && `semaine ${monday}`, days < 92 && `mois ${at.slice(0, 7)}`, `trimestre ${d.getUTCFullYear()}-${Math.floor(d.getUTCMonth() / 3)}`]
    for (const s of slots) if (s && !taken.has(s)) { taken.add(s); keep.add(at) }
  }
  return keep
}

/** Retire les copies de trop, et les morceaux d'un envoi abandonné depuis plus d'un jour. */
async function thinOut(db, now) {
  const { results = [] } = await db.prepare('SELECT at FROM backups').all()
  const keep = JSON.stringify([...copiesToKeep(results.map((r) => r.at), now)])
  await db.prepare('DELETE FROM backups WHERE at NOT IN (SELECT value FROM json_each(?))').bind(keep).run()
  await db.prepare('DELETE FROM backup_parts WHERE at NOT IN (SELECT at FROM backups) AND at < ?').bind(new Date(now.getTime() - 864e5).toISOString()).run()
}

/** Un morceau de copie. Le dernier arrivé la termine : elle entre alors dans la liste. */
async function handlePart(request, db, reply, json) {
  const q = new URL(request.url).searchParams
  const part = Number(q.get('part') ?? 0)
  const at = q.get('at')
  if (!Number.isInteger(part) || part < 0 || (at && !/^[\dTZ:.-]{20,30}$/.test(at))) return reply('Morceau mal désigné', 400)
  if (request.method === 'GET') {
    if (!at) return reply('Copie mal désignée', 400)
    const row = part
      ? await db.prepare('SELECT data FROM backup_parts WHERE at = ? AND part = ?').bind(at, part).first()
      : await db.prepare('SELECT data FROM backups WHERE at = ?').bind(at).first()
    if (!row) return reply('Introuvable', 404)
    const rest = await db.prepare('SELECT COUNT(*) AS n FROM backup_parts WHERE at = ?').bind(at).first()
    const res = reply(new Uint8Array(row.data), 200, 'application/octet-stream')
    res.headers.set('X-Parts', String(1 + (rest?.n ?? 0)))
    res.headers.set('Access-Control-Expose-Headers', 'X-Parts')
    return res
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  const parts = Number(q.get('parts') ?? 1)
  if (!Number.isInteger(parts) || parts < 1 || part >= parts || (part > 0 && !at)) return reply('Morceau mal numéroté', 400)
  if (parts > MAX_BACKUP_PARTS) return reply('Sauvegarde trop lourde : fais une sauvegarde manuelle dans Fichiers', 413)
  const buf = new Uint8Array(await request.arrayBuffer())
  if (part === 0 ? !isGzip(buf) : !buf.length) return reply('Sauvegarde attendue au format gzip', 400)
  if (buf.length > MAX_BACKUP) return reply('Morceau trop lourd (2 Mo au plus)', 413)
  const now = new Date()
  const id = at ?? now.toISOString()
  // Le dernier morceau renvoyé parce que la réponse s'est perdue : la copie est déjà entière
  const whole = await db.prepare('SELECT size FROM backups WHERE at = ?').bind(id).first()
  if (whole) return json({ at: id, size: whole.size })
  await db.prepare('INSERT OR REPLACE INTO backup_parts (at, part, size, data) VALUES (?, ?, ?, ?)').bind(id, part, buf.length, buf).run()
  const got = await db.prepare('SELECT COUNT(*) AS n, SUM(size) AS size FROM backup_parts WHERE at = ?').bind(id).first()
  if (got.n < parts) return json({ at: id })
  await db.prepare('INSERT OR REPLACE INTO backups (at, size, data) SELECT at, ?, data FROM backup_parts WHERE at = ? AND part = 0').bind(got.size, id).run()
  await db.prepare('DELETE FROM backup_parts WHERE at = ? AND part = 0').bind(id).run()
  await thinOut(db, now)
  return json({ at: id, size: got.size })
}

export async function handleBackup(request, env, path, reply) {
  const db = env.DB
  await ensureBackups(db)
  const json = (v, status = 200) => reply(JSON.stringify(v), status, 'application/json; charset=utf-8')
  if (path.startsWith('/backup/media')) return handleMedia(request, db, path, reply, json)
  if (path === '/backup/part') return handlePart(request, db, reply, json)
  if (path === '/backup' && request.method === 'POST') {
    const buf = new Uint8Array(await request.arrayBuffer())
    if (!isGzip(buf)) return reply('Sauvegarde attendue au format gzip', 400)
    if (buf.length > MAX_BACKUP) return reply('Sauvegarde trop lourde (2 Mo au plus) : fais une sauvegarde manuelle dans Fichiers', 413)
    const at = new Date().toISOString()
    await db.prepare('INSERT OR REPLACE INTO backups (at, size, data) VALUES (?, ?, ?)').bind(at, buf.length, buf).run()
    await thinOut(db, new Date(at))
    return json({ at, size: buf.length })
  }
  if (path === '/backup' && request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT at, size, 1 + (SELECT COUNT(*) FROM backup_parts p WHERE p.at = backups.at) AS parts FROM backups ORDER BY at DESC').all()
    return json(results.map((r) => ({ at: r.at, size: r.size, parts: r.parts })))
  }
  if (path === '/backup/latest' && request.method === 'GET') {
    const row = await db.prepare('SELECT at, data FROM backups ORDER BY at DESC LIMIT 1').first()
    if (!row) return reply('Aucune sauvegarde', 404)
    const { results = [] } = await db.prepare('SELECT data FROM backup_parts WHERE at = ? ORDER BY part').bind(row.at).all()
    // D1 rend un BLOB sous forme de tableau d'octets
    return reply(new Blob([row.data, ...results.map((r) => r.data)].map((d) => new Uint8Array(d))), 200, 'application/gzip')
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
  // Les copies des textes passent avant les photos : leur place est comptée d'abord
  const used = await db.prepare('SELECT COALESCE((SELECT SUM(size) FROM media WHERE NOT (id = ? AND part = ?)), 0) + COALESCE((SELECT SUM(size) FROM backups), 0) AS n').bind(id, part).first()
  if ((used?.n ?? 0) + buf.length > MAX_MEDIA) return reply('Plus de place pour les photos et PDF', 507)
  await db.prepare('INSERT OR REPLACE INTO media (id, part, parts, size, seen, data) VALUES (?, ?, ?, ?, ?, ?)').bind(id, part, parts, buf.length, now.toISOString(), buf).run()
  return json({ ok: true })
}
