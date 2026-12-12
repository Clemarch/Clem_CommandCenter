/**
 * Listes partagées en lecture seule (V0.30).
 *
 * Le Cockpit dépose une photo de la liste (texte seulement : ni photos, ni documents, ni notes vocales).
 * Toute personne qui a le lien la voit dans une page simple, sans compte, sans clé, sans rien pouvoir changer.
 *
 *   POST /share              (clé principale) JSON { id?, title, updatedAt, items: [...] } → { id }
 *   POST /share/<id>/delete  (clé principale) retire le partage : le lien ne répond plus
 *   GET  /s/<id>             (public) la page de la liste
 */

const MAX_SHARE = 256 * 1024
const MAX_ITEMS = 500
const ID_RE = /^[A-Za-z0-9]{20,40}$/
const KINDS = { item: '•', link: '🔗', place: '📍', photo: '🖼️', note: '📝', idea: '💡', product: '🛍️', video: '🎬', book: '📚', event: '📅', recipe: '🍲', contact: '👤', document: '📄', voice: '🎙️' }

const ready = new WeakSet()
async function ensureShares(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, body TEXT NOT NULL, at TEXT NOT NULL)').run()
  ready.add(db)
}

export function newShareId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  // 62 n'est pas une puissance de 2 : on rejette les octets ≥ 248 pour garder un tirage uniforme
  let out = ''
  while (out.length < 24) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && out.length < 24) out += abc[b % 62]
  return out
}

const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const safeHref = (v) => {
  try { const u = new URL(String(v)); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '' } catch { return '' }
}

/** Ne garde que les champs attendus, bornés : rien d'autre n'est stocké ni affiché. */
export function cleanSnapshot(input) {
  if (!input || typeof input !== 'object') return null
  const title = str(input.title, 120)
  if (!title || !Array.isArray(input.items)) return null
  const items = input.items.slice(0, MAX_ITEMS).map((it) => {
    const info = it?.info && typeof it.info === 'object' ? Object.fromEntries(['where', 'address', 'hours', 'price', 'when', 'author'].map((k) => [k, str(it.info[k], 160)]).filter(([, v]) => v)) : {}
    return {
      text: str(it?.text, 300),
      kind: Object.hasOwn(KINDS, it?.kind) ? it.kind : 'item',
      done: it?.done === true,
      summary: str(it?.summary, 600),
      url: safeHref(it?.url),
      info,
    }
  }).filter((it) => it.text)
  return { title, updatedAt: str(input.updatedAt, 40) || new Date().toISOString(), items }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

export function renderShare(snap) {
  const when = (() => { try { return new Date(snap.updatedAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) } catch { return '' } })()
  const row = (it) => {
    const info = ['where', 'address', 'hours', 'price', 'when', 'author'].map((k) => it.info?.[k]).filter(Boolean).join(' · ')
    const maps = it.kind === 'place' ? `https://maps.apple.com/?q=${encodeURIComponent([it.text, it.info?.address || it.info?.where].filter(Boolean).join(', '))}` : ''
    const links = [
      it.url ? `<a href="${esc(it.url)}" rel="noopener noreferrer nofollow" target="_blank">${esc(new URL(it.url).hostname.replace(/^www\./, ''))}</a>` : '',
      maps ? `<a href="${esc(maps)}" rel="noopener noreferrer nofollow" target="_blank">Plans</a>` : '',
    ].filter(Boolean).join(' · ')
    return `<li class="${it.done ? 'done' : ''}"><span class="k" aria-hidden="true">${it.done ? '✓' : KINDS[it.kind] ?? '•'}</span><div><p class="t">${esc(it.text)}</p>${it.summary && !it.done ? `<p class="s">${esc(it.summary)}</p>` : ''}${info && !it.done ? `<p class="i">${esc(info)}</p>` : ''}${links ? `<p class="l">${links}</p>` : ''}</div></li>`
  }
  const open = snap.items.filter((i) => !i.done)
  const done = snap.items.filter((i) => i.done)
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(snap.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f2f2f7;--card:#fff;--ink:#1c1c1e;--ink2:#48484a;--ink3:#8e8e93;--line:#e5e5ea;--link:#0a63c9}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--ink:#f2f2f7;--ink2:#c7c7cc;--ink3:#8e8e93;--line:#2c2c2e;--link:#64a8ff}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:28px 16px 40px}h1{font-size:28px;margin:0 0 4px}.meta{color:var(--ink3);font-size:13px;margin:0 0 18px}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--ink3);margin:24px 4px 8px}
ul{list-style:none;margin:0;padding:0 14px;background:var(--card);border-radius:14px}li{display:flex;gap:10px;padding:12px 0;border-bottom:1px solid var(--line)}li:last-child{border:0}
.k{width:20px;flex:none;text-align:center}.t{margin:0;word-break:break-word}.s{margin:3px 0 0;color:var(--ink2);font-size:14px}.i{margin:3px 0 0;color:var(--ink3);font-size:13px}.l{margin:3px 0 0;font-size:13px}
a{color:var(--link);text-decoration:none}.done .t{color:var(--ink3);text-decoration:line-through}footer{color:var(--ink3);font-size:12px;text-align:center;margin-top:28px}
</style></head><body><main>
<h1>${esc(snap.title)}</h1><p class="meta">${open.length} élément${open.length > 1 ? 's' : ''}${when ? ` · mise à jour le ${esc(when)}` : ''} · lecture seule</p>
${open.length ? `<ul>${open.map(row).join('')}</ul>` : '<p class="meta">Liste vide.</p>'}
${done.length ? `<h2>Déjà fait (${done.length})</h2><ul>${done.slice(0, 100).map(row).join('')}</ul>` : ''}
<footer>Partagé depuis Cockpit</footer>
</main></body></html>`
}

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

/** Page publique : seul accès sans clé, en lecture seule. */
export async function servePublicShare(env, id) {
  const page = (body, status) => new Response(body, { status, headers: HTML_HEADERS })
  if (!ID_RE.test(id) || !env.DB) return page('<!doctype html><meta charset="utf-8"><title>Lien inconnu</title><p>Ce lien de partage n’existe pas ou n’est plus actif.</p>', 404)
  await ensureShares(env.DB)
  const row = await env.DB.prepare('SELECT body FROM shares WHERE id = ?').bind(id).first()
  if (!row) return page('<!doctype html><meta charset="utf-8"><title>Lien inconnu</title><p>Ce lien de partage n’existe pas ou n’est plus actif.</p>', 404)
  let snap
  try { snap = cleanSnapshot(JSON.parse(row.body)) } catch { snap = null }
  if (!snap) return page('<!doctype html><meta charset="utf-8"><p>Liste illisible.</p>', 500)
  return page(renderShare(snap), 200)
}

/** Création, mise à jour et retrait d'un partage (clé principale). */
export async function handleShare(request, env, path, reply) {
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  await ensureShares(env.DB)
  const del = path.match(/^\/share\/([A-Za-z0-9]+)\/delete$/)
  if (del) {
    const r = await env.DB.prepare('DELETE FROM shares WHERE id = ?').bind(del[1]).run()
    return reply(JSON.stringify({ ok: true, removed: r.meta?.changes ?? 0 }), 200, 'application/json; charset=utf-8')
  }
  if (path !== '/share') return reply('Introuvable', 404)
  const raw = await request.text()
  if (raw.length > MAX_SHARE) return reply('Liste trop longue pour un partage', 413)
  let input
  try { input = JSON.parse(raw) } catch { return reply('JSON invalide', 400) }
  const snap = cleanSnapshot(input)
  if (!snap) return reply('Liste invalide', 400)
  const id = typeof input.id === 'string' && ID_RE.test(input.id) ? input.id : newShareId()
  await env.DB.prepare('INSERT INTO shares (id, body, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body, at = excluded.at').bind(id, JSON.stringify(snap), new Date().toISOString()).run()
  return reply(JSON.stringify({ id, items: snap.items.length }), 200, 'application/json; charset=utf-8')
}
