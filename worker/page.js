/** Ce que tous les lecteurs partagent (V0.76) : adresses permises, téléchargement borné, texte d'une page. */
const MAX_HTML = 1_500_000
const TIMEOUT = 10_000
export const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
export const PREVIEW_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', ocirc: 'ô', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', ndash: '–', mdash: '—', euro: '€' }
export function decode(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return ENT[e.toLowerCase()] ?? m
  })
}

/** Refuse ce qui n'est pas une page publique (adresses locales, IP privées, autres protocoles). */
export function safeUrl(raw) {
  let u
  try { u = new URL(String(raw ?? '').trim()) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password) return null
  const h = u.hostname.toLowerCase()
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return null
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number)
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) return null
  }
  if (h.startsWith('[') || h.includes(':')) return null
  return u
}

export function meta(html, key) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i')
  const tag = html.match(re)?.[0]
  if (!tag) return ''
  return decode(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? '').trim()
}

/** Texte lisible d'un morceau de HTML : sans scripts ni menus, un paragraphe par ligne. */
export function htmlText(html) {
  return decode(String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote|dd|dt)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t ]+/g, ' ')
    .split('\n').map((l) => l.trim()).filter((l) => l.length > 1)
    .filter((l, i, a) => a.indexOf(l) === i)
    .join('\n')
}

/** Une page, avec son adresse finale (gardée même si la page est refusée : un lien court y dit où il mène). */
export async function getHtml(url, fetchImpl, ua) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT)
  try {
    const r = await fetchImpl(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': ua, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.7' } })
    if (!r.ok) return { status: r.status, html: '', finalUrl: r.url || url }
    const type = r.headers.get('content-type') ?? ''
    if (type && !/html|xml|text\/plain/i.test(type)) return { status: 415, html: '' }
    const html = (await r.text()).slice(0, MAX_HTML)
    return { status: 200, html, finalUrl: r.url || url }
  } catch {
    return { status: 504, html: '' }
  } finally { clearTimeout(timer) }
}

export async function getBytes(url, fetchImpl, max) {
  const u = safeUrl(url)
  if (!u) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15_000)
  try {
    const r = await fetchImpl(u.href, { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA } })
    if (!r.ok) return null
    const len = Number(r.headers.get('content-length') || 0)
    if (len && len > max) return null
    const buf = await r.arrayBuffer()
    return buf.byteLength && buf.byteLength <= max ? { buf, type: (r.headers.get('content-type') || '').split(';')[0] } : null
  } catch {
    return null
  } finally { clearTimeout(timer) }
}
