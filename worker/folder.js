/**
 * Le dossier « Cockpit » de l'app Fichiers (V0.74), tenu par le script Scriptable « Cockpit Sync ».
 *
 *   POST /folder                  (clé principale) { files: [{ id, path }] } : ce que le dossier doit contenir, dit par l'app
 *   GET  /folder                  (clé principale) → { files: [{ id, path, ready, from, size }] }
 *   GET  /folder/<id>?at=<n>      (clé principale) → la suite du fichier à partir de l'octet n, en hexadécimal
 *   POST /folder/in?id&name&size&part&parts  (clé principale) → un morceau (base64) d'un fichier déposé dans « À ranger »
 *
 * Les fichiers sont ceux de la copie automatique (backup.js, « media »), rien n'est gardé en double. SQLite les rend en
 * hexadécimal et l'iPhone les décode : le Worker gratuit n'a que 10 ms de calcul par demande.
 */
import { ensureBackups } from './backup.js'
import { keepPart } from './inbound.js'

const MAX_FILES = 1000
const SLICE = 600_000

async function ensureFolder(db) {
  await ensureBackups(db)
  await db.prepare('CREATE TABLE IF NOT EXISTS folder (k TEXT PRIMARY KEY, body TEXT NOT NULL, at TEXT NOT NULL)').run()
}

/** Un chemin sage : deux niveaux au plus, sans remonter ni cacher un fichier. */
const goodPath = (p) => typeof p === 'string' && p.length <= 200 && p.split('/').length <= 2 && p.split('/').every((x) => x.trim() && !x.startsWith('.')) && !/[\\:\u0000-\u001f]/.test(p)

export async function handleFolder(request, env, path, reply) {
  const db = env.DB
  const url = new URL(request.url)
  const json = (v) => reply(JSON.stringify(v), 200, 'application/json; charset=utf-8')
  if (path === '/folder/in') {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    const q = (k) => url.searchParams.get(k) ?? ''
    try { await keepPart(db, { id: q('id'), name: q('name'), size: Number(q('size')), part: Number(q('part')), parts: Number(q('parts')), data: await request.text() }) } catch (e) { return reply(e.message, 413) }
    return reply('ok')
  }
  await ensureFolder(db)
  if (path === '/folder' && request.method === 'POST') {
    const input = await request.json().catch(() => null)
    if (!Array.isArray(input?.files)) return reply('Liste attendue', 400)
    const files = input.files.filter((f) => typeof f?.id === 'string' && goodPath(f.path)).slice(0, MAX_FILES).map((f) => ({ id: f.id, path: f.path }))
    await db.prepare('INSERT OR REPLACE INTO folder (k, body, at) VALUES (?, ?, ?)').bind('list', JSON.stringify(files), new Date().toISOString()).run()
    return json({ files: files.length })
  }
  if (request.method !== 'GET') return reply('Méthode refusée', 405)
  if (path === '/folder') {
    const row = await db.prepare('SELECT body FROM folder WHERE k = ?').bind('list').first()
    const files = row ? JSON.parse(row.body) : []
    const { results = [] } = await db.prepare(`SELECT id, SUM(size) AS size, MAX(CASE WHEN part = 0 THEN hex(substr(data, 1, 4)) END) AS head FROM media WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) GROUP BY id HAVING COUNT(*) = MAX(parts)`).bind(row?.body ?? '[]').all()
    const media = new Map(results.map((r) => [r.id, r]))
    return json({ files: files.map((f) => {
      const m = media.get(f.id)
      // Chaque copie commence par sa fiche : 4 octets de longueur, puis la fiche (voir mediaBackup.ts)
      const from = m ? 4 + parseInt(m.head, 16) : 0
      return { ...f, ready: Boolean(m && from <= m.size), ...(m ? { from, size: m.size - from } : {}) }
    }) })
  }
  const id = path.match(/^\/folder\/([\w:.-]{1,80})$/)?.[1]
  const at = Number(url.searchParams.get('at') ?? NaN)
  if (!id || !Number.isInteger(at) || at < 0) return reply('Fichier mal désigné', 400)
  const { results: parts = [] } = await db.prepare('SELECT part, size FROM media WHERE id = ? ORDER BY part').bind(id).all()
  let start = 0
  for (const p of parts) {
    if (at < start + p.size) {
      const row = await db.prepare('SELECT hex(substr(data, ?, ?)) AS h FROM media WHERE id = ? AND part = ?').bind(at - start + 1, SLICE, id, p.part).first()
      return reply(row.h)
    }
    start += p.size
  }
  return reply('Introuvable', 404)
}
