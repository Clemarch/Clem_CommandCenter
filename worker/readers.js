/**
 * Lecteurs par source (V0.76). Une page Google Maps, YouTube ou TikTok ne contient presque rien pour qui la lit comme un
 * site ordinaire : l'utile est dans son adresse, dans les données qu'elle embarque, ou dans l'aperçu public (oEmbed).
 * Chaque lecteur rend ce qu'il a vraiment lu, ou `{ error, source }` : l'app demande alors une capture d'écran.
 */
import { BROWSER_UA, decode, getBytes, getHtml, meta, PREVIEW_UA, safeUrl } from './page.js'

/** Un navigateur d'ordinateur : avec celui d'un iPhone, un lien court de Maps ouvre une page d'attente au lieu du lieu. */
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const MAX_IMAGE = 6 * 1024 * 1024
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const host = (u) => u.hostname.toLowerCase().replace(/^(?:www|m)\./, '')

/** Quelle source est-ce ? null : une page web ordinaire (ou Instagram, lu à part). */
export function sourceOf(u) {
  const h = host(u)
  if (h === 'maps.app.goo.gl' || (h === 'goo.gl' && /^\/maps/.test(u.pathname)) || /^maps\.google\.[a-z.]+$/.test(h) || (/^google\.[a-z.]+$/.test(h) && /^\/maps\b/.test(u.pathname))) return 'maps'
  if (h === 'maps.apple.com' || h === 'maps.apple') return 'maps'
  if (h === 'youtu.be' || /^(?:music\.)?youtube(?:-nocookie)?\.com$/.test(h)) return youtubeId(u) ? 'youtube' : null
  if (/(?:^|\.)tiktok\.com$/.test(h)) return 'tiktok'
  return null
}

export async function readSource(u, fetchImpl, tools = {}) {
  const s = sourceOf(u)
  return s === 'maps' ? readMaps(u, fetchImpl) : s === 'youtube' ? readYoutube(u, fetchImpl, tools) : s === 'tiktok' ? readTiktok(u, fetchImpl, tools) : null
}

/** Une image décrite par l'IA ; '' si elle ne se télécharge pas. */
async function seen(urls, fetchImpl, tools) {
  const list = urls.filter(Boolean)
  if (!list.length || !tools.describe) return ''
  const got = (await Promise.all(list.map((x) => getBytes(x, fetchImpl, MAX_IMAGE)))).filter(Boolean).map((im) => ({ buf: im.buf, type: im.type || 'image/jpeg' }))
  if (!got.length) return ''
  try { return String((got.length > 1 && tools.describeAll ? await tools.describeAll(got) : await tools.describe(got[0].buf, got[0].type)) || '').trim() } catch { return '' }
}

async function getJson(url, fetchImpl) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } })
    return r.ok ? await r.json() : null
  } catch { return null } finally { clearTimeout(timer) }
}

// ─── Google Maps et Plans ────────────────────────────────────────────────────

const clean = (s) => { let t = String(s ?? '').replace(/\+/g, ' '); try { t = decodeURIComponent(t) } catch { /* déjà en clair */ } return t.replace(/\s+/g, ' ').trim() }
const COORD = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/

/** Nom, adresse et position écrits dans l'adresse d'un lien Maps. null : elle ne désigne aucun lieu. */
export function parseMaps(raw) {
  let u
  try { u = new URL(raw) } catch { return null }
  const q = u.searchParams
  const out = { name: '', address: '', lat: undefined, lng: undefined }
  const at = (s) => { const m = String(s ?? '').match(COORD); if (m && Math.abs(Number(m[1])) <= 90 && Math.abs(Number(m[2])) <= 180) { out.lat = Number(m[1]); out.lng = Number(m[2]); return true } return false }
  if (host(u) === 'maps.apple.com') {
    out.name = clean(q.get('name') || q.get('q'))
    out.address = clean(q.get('address'))
    at(q.get('coordinate')) || at(q.get('ll')) || at(q.get('sll'))
    if (COORD.test(out.name)) out.name = ''
    return out.name || out.address || out.lat !== undefined ? out : null
  }
  const place = u.pathname.match(/\/maps\/(?:place|search)\/([^/@]+)/)?.[1]
  const said = clean(place) || (q.has('q') ? q.get('q') : q.get('query') || q.get('destination') || '').trim()
  // Le repère (« !3d…!4d… ») passe avant le centre de la carte (« @… »)
  const pin = raw.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)
  const view = u.pathname.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)
  if (said && !at(said)) {
    // « Lohi Keitto Iso Anna, 29/1 Esplanadi Alley, Vanha Rauma » : le nom, puis l'adresse
    const i = said.indexOf(',')
    out.name = (i > 0 ? said.slice(0, i) : said).trim()
    out.address = i > 0 ? said.slice(i + 1).trim() : ''
  }
  if (out.lat === undefined) { const m = pin ?? view; if (m) { out.lat = Number(m[1]); out.lng = Number(m[2]) } }
  return out.name || out.lat !== undefined ? out : null
}

/** Où mène un lien court : l'adresse finale, ou celle glissée dans une page d'attente (consentement, robot, ouverture de l'appli). */
function landing(finalUrl, html) {
  let url = finalUrl
  for (let i = 0; i < 3; i++) {
    let next = ''
    try { const q = new URL(url).searchParams; next = [q.get('continue'), q.get('link'), q.get('url')].find((x) => /^https:\/\/[^/]*\bgoogle\.[a-z.]+\/maps/i.test(x || '')) || '' } catch { break }
    if (!next) break
    url = next
  }
  if (parseMaps(url)) return url
  const inside = decode(String(html ?? '')).replace(/\\u003d/g, '=').replace(/\\u0026/g, '&').match(/https:\/\/(?:www\.)?google\.[a-z.]+\/maps\/(?:place|search)\/[^"'\\\s<>]+|https:\/\/maps\.google\.[a-z.]+\/[^"'\\\s<>]*[?&]q=[^"'\\\s<>]+/)
  return inside ? inside[0] : url
}

async function readMaps(u, fetchImpl) {
  const apple = host(u).startsWith('maps.apple')
  const site = apple ? 'Plans' : 'Google Maps'
  let url = u.href
  let p = parseMaps(url)
  let html = ''
  if (!p?.name) {
    const page = await getHtml(u.href, fetchImpl, DESKTOP_UA)
    html = page.html
    url = landing(page.finalUrl || u.href, html)
    p = parseMaps(url) ?? p
  }
  // « Iso Anna · 29/1 Esplanadi Alley » et « ★★★★☆ · Restaurant » : l'aperçu, quand Google le donne
  const card = html ? meta(html, 'og:title') : ''
  const kind = html ? meta(html, 'og:description') : ''
  const useful = card && !/^(?:google maps|plans|apple maps)$/i.test(card)
  const [name, ...rest] = useful ? card.split(' · ') : ['']
  const place = { name: p?.name || str(name), address: p?.address || rest.join(', '), lat: p?.lat, lng: p?.lng }
  if (!place.name && place.lat === undefined) return { error: `${site} n’a pas laissé lire ce lien`, source: 'maps', status: 422 }
  const text = [
    `Lieu : ${place.name || 'un point sur la carte, sans nom'}`,
    place.address ? `Adresse : ${place.address}` : '',
    place.lat !== undefined ? `Position : ${place.lat}, ${place.lng}` : '',
    /[★☆]|·/.test(kind) ? `Aperçu : ${kind}` : '',
  ].filter(Boolean).join('\n')
  return { url: url.length < 1500 ? url : u.href, kind: 'maps', title: place.name || 'Point sur la carte', site, text }
}

// ─── YouTube ─────────────────────────────────────────────────────────────────

export function youtubeId(u) {
  const id = host(u) === 'youtu.be' ? u.pathname.slice(1).split('/')[0] : u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?]+)/)?.[1]
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

/** Une chaîne JSON prise dans une page (« "shortDescription":"…" »). */
function jsonField(html, key) {
  const m = html.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
  if (!m) return ''
  try { return JSON.parse(`"${m[1]}"`).trim() } catch { return '' }
}
const minutes = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : s >= 60 ? `${Math.floor(s / 60)} min` : `${s} s`)

async function readYoutube(u, fetchImpl, tools) {
  const id = youtubeId(u)
  const url = `https://www.youtube.com/watch?v=${id}`
  const [card, page] = await Promise.all([
    getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, fetchImpl),
    getHtml(`${url}&hl=fr`, fetchImpl, DESKTOP_UA),
  ])
  const html = page.html || ''
  const og = html ? meta(html, 'og:title') : ''
  const title = str(card?.title) || (/^youtube$/i.test(og) ? '' : og)
  if (!title) return { error: 'YouTube n’a pas laissé lire cette vidéo', source: 'youtube', status: 422 }
  const author = str(card?.author_name) || (html ? jsonField(html, 'ownerChannelName') : '')
  const about = html ? jsonField(html, 'shortDescription') || meta(html, 'og:description') : ''
  const secs = Number(html.match(/"lengthSeconds"\s*:\s*"(\d+)"/)?.[1] ?? 0)
  const cover = about.length < 80 ? await seen([str(card?.thumbnail_url)], fetchImpl, tools) : ''
  const text = [
    author ? `Chaîne : ${author}` : '', secs ? `Durée : ${minutes(secs)}` : '',
    about ? `Description : ${about.slice(0, 6000)}` : '', cover ? `Ce que montre la miniature : ${cover}` : '',
    '(Ce qui est dit dans la vidéo n’a pas été écouté : seuls le titre, la description et la miniature sont lus.)',
  ].filter(Boolean).join('\n')
  return { url, kind: 'youtube', title: title.slice(0, 200), site: host(u).startsWith('music.') ? 'YouTube Music' : 'YouTube', ...(author ? { description: author } : {}), text, media: 'video' }
}

// ─── TikTok ──────────────────────────────────────────────────────────────────

/** Les données d'une vidéo ou d'un diaporama dans la page TikTok ; null si la page ne les donne pas. */
export function tiktokData(html) {
  const raw = String(html ?? '').match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  if (!raw) return null
  let it
  try { it = JSON.parse(raw)?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct } catch { return null }
  if (!it || typeof it !== 'object') return null
  return {
    caption: str(it.desc), user: str(it.author?.uniqueId), cover: str(it.video?.cover), duration: Number(it.video?.duration) || 0,
    song: it.music && !it.music.original ? [str(it.music.title), str(it.music.authorName)].filter(Boolean).join(' — ') : '',
    place: it.poi ? [str(it.poi.name), str(it.poi.address)].filter(Boolean).join(', ') : '',
    images: (it.imagePost?.images ?? []).map((x) => str(x?.imageURL?.urlList?.[0])).filter(Boolean).slice(0, 6),
  }
}

async function readTiktok(u, fetchImpl, tools) {
  const page = await getHtml(u.href, fetchImpl, DESKTOP_UA)
  const to = safeUrl(page.finalUrl || u.href) ?? u
  const m = to.pathname.match(/^\/@([\w.-]*)\/(video|photo)\/(\d+)/)
  if (!m) return { error: 'TikTok n’a pas laissé lire ce lien', source: 'tiktok', status: 422 }
  const url = `https://www.tiktok.com/@${m[1]}/${m[2]}/${m[3]}`
  const data = tiktokData(page.html)
  const card = data?.caption ? null : await getJson(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, fetchImpl)
  let caption = data?.caption || str(card?.title)
  if (!caption) { const alt = await getHtml(url, fetchImpl, PREVIEW_UA); caption = alt.html ? meta(alt.html, 'og:description') || meta(alt.html, 'description') : '' }
  const user = data?.user || str(card?.author_unique_id) || m[1]
  const shown = await seen(data?.images.length ? data.images : [data?.cover || str(card?.thumbnail_url)], fetchImpl, tools)
  if (!caption && !shown) return { error: 'TikTok n’a pas laissé lire cette vidéo', source: 'tiktok', status: 422 }
  const photos = m[2] === 'photo' || Boolean(data?.images.length)
  const text = [
    caption ? `Légende : ${caption}` : '', data?.place ? `Lieu indiqué : ${data.place}` : '', data?.duration ? `Durée : ${minutes(data.duration)}` : '',
    data?.song ? `Musique : ${data.song}` : '', shown ? `${photos ? 'Ce que montrent les images' : 'Ce que montre la couverture'} : ${shown}` : '',
    photos ? '' : '(Ce qui est dit dans la vidéo n’a pas été écouté : seules la légende et la couverture sont lues.)',
  ].filter(Boolean).join('\n')
  return { url, kind: 'tiktok', title: `${photos ? 'Diaporama' : 'Vidéo'} TikTok${user ? ` de @${user}` : ''}`, site: 'TikTok', ...(user ? { description: `@${user}` } : {}), text, media: photos ? 'post' : 'video' }
}
