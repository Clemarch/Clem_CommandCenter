/**
 * Lecteur de liens (V0.25) : POST /read { url } → { url, kind, title, site, description, text }.
 *
 * Le Cockpit ne peut pas lire une page d'un autre site (le navigateur l'en empêche) : le Worker la lit pour lui,
 * en garde le texte utile (titre, description, données structurées d'un événement ou d'un lieu, texte principal)
 * et le renvoie. Instagram : la légende de la publication (page « embed » publique) et les balises de partage
 * (auteur, date, mentions j'aime). V0.26 : pour un Reel dont la vidéo est accessible, l'audio est transcrit
 * (Whisper, gratuit) ; pour une publication sans texte utile, l'image est décrite (Haiku, environ 0,2 centime).
 * Rien n'est gardé.
 */

import { BROWSER_UA, decode, getBytes, getHtml, htmlText, meta, PREVIEW_UA, safeUrl } from './page.js'
import { readSource } from './readers.js'
export { decode, htmlText, safeUrl }

const MAX_TEXT = 9000
/** Images lues au plus dans une publication à faire défiler (2 appels à Haiku). */
const MAX_SLIDES = 6

/** Données structurées utiles (événement, lieu, produit, recette…) en quelques lignes. */
function jsonLd(html) {
  const out = []
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data
    try { data = JSON.parse(m[1].trim()) } catch { continue }
    const items = (Array.isArray(data) ? data : data?.['@graph'] ?? [data]).slice(0, 6)
    for (const it of items) {
      if (!it || typeof it !== 'object') continue
      const type = [].concat(it['@type'] ?? []).join('/')
      if (!/Event|Place|LocalBusiness|Restaurant|Hotel|Lodging|Product|Offer|Recipe|TouristAttraction|Trip|Flight|Reservation/i.test(type)) continue
      const loc = it.location ?? it.address
      const addr = typeof loc === 'string' ? loc : [loc?.name, loc?.address?.streetAddress ?? loc?.streetAddress, loc?.address?.addressLocality ?? loc?.addressLocality, loc?.address?.addressCountry ?? loc?.addressCountry].filter((x) => typeof x === 'string').join(', ')
      const offer = [].concat(it.offers ?? [])[0]
      out.push([`${type} : ${it.name ?? ''}`, it.startDate ? `début ${it.startDate}` : '', it.endDate ? `fin ${it.endDate}` : '', addr ? `lieu ${addr}` : '', offer?.price ? `prix ${offer.price} ${offer.priceCurrency ?? ''}`.trim() : '', it.openingHours ? `horaires ${[].concat(it.openingHours).join(', ')}` : '', it.telephone ? `tél. ${it.telephone}` : ''].filter(Boolean).join(' · '))
    }
  }
  return out.join('\n')
}

/** Publication Instagram (p, reel, tv) : code de la publication, ou null. */
export function instagramCode(u) {
  if (!/(^|\.)instagram\.com$|(^|\.)instagr\.am$/i.test(u.hostname)) return null
  return u.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/)?.[1] ?? null
}

/** Légende d'une page « embed » d'Instagram. */
export function instagramCaption(html) {
  const user = decode(html.match(/class="[^"]*CaptionUsername[^"]*"[^>]*>([^<]+)</)?.[1] ?? html.match(/class="[^"]*UsernameText[^"]*"[^>]*>([^<]+)</)?.[1] ?? '').trim()
  const start = html.search(/class="[^"]*\bCaption\b[^"]*"/)
  if (start < 0) return { user, caption: '' }
  let part = html.slice(start, start + 20000)
  const end = part.search(/class="[^"]*CaptionComments|class="[^"]*SocialProof|class="[^"]*Footer/)
  if (end > 0) part = part.slice(0, end)
  part = part.replace(/^[^>]*>/, '').replace(/<a[^>]+CaptionUsername[^>]*>[\s\S]*?<\/a>/i, '')
  return { user, caption: htmlText(part).trim() }
}

/**
 * V0.47 : données de la publication glissées par Instagram dans sa page embed (« contextJSON ») : légende complète,
 * auteur, vidéo (quand la musique ne la bloque pas), durée, musique, texte alternatif, image de couverture.
 * null : pas de données (page changée, publication privée).
 */
export function instagramData(embedHtml) {
  const m = String(embedHtml ?? '').match(/"contextJSON"\s*:\s*"((?:[^"\\]|\\.)*)"/)
  if (!m) return null
  let d
  try { d = JSON.parse(JSON.parse(`"${m[1]}"`)) } catch { return null }
  const sm = d?.gql_data?.shortcode_media
  if (!sm || typeof sm !== 'object') return null
  const str = (v) => (typeof v === 'string' ? v.trim() : '')
  const music = sm.clips_music_attribution_info
  const song = music && !music.uses_original_audio ? [str(music.song_name), str(music.artist_name)].filter(Boolean).join(' — ') : ''
  return {
    user: str(sm.owner?.username),
    caption: str(sm.edge_media_to_caption?.edges?.[0]?.node?.text),
    isVideo: sm.is_video === true,
    reel: sm.product_type === 'clips',
    video: str(sm.video_url),
    blocked: d?.context?.copyright_blocked === true,
    duration: Number(sm.video_duration) || 0,
    song,
    alt: str(sm.accessibility_caption),
    image: str(sm.display_url) || str(sm.thumbnail_src),
    // V0.76 : toutes les images d'une publication à faire défiler (d'une vidéo : sa couverture)
    images: (sm.edge_sidecar_to_children?.edges ?? []).map((e) => slideOf(e?.node)).filter(Boolean).slice(0, MAX_SLIDES),
    slides: sm.edge_sidecar_to_children?.edges?.length ?? 0,
    location: str(sm.location?.name),
  }
}

/** Une image du défilé, assez grande pour se lire (vers 750 px de large), pas plus. */
function slideOf(node) {
  if (!node || typeof node !== 'object') return ''
  const sized = (Array.isArray(node.display_resources) ? node.display_resources : []).filter((r) => typeof r?.src === 'string' && r.config_width >= 700).sort((a, b) => a.config_width - b.config_width)[0]
  return sized?.src ?? (typeof node.display_url === 'string' ? node.display_url : '')
}

/** Une légende sans sa traîne de hashtags (gardés, mais 8 au plus). */
export function trimCaption(text) {
  const lines = String(text ?? '').split('\n')
  const tags = []
  while (lines.length && /^[\s.•·]*(?:#[\p{L}\p{N}_]+[\s.•·]*)+$/u.test(lines[lines.length - 1]) || (lines.length && !lines[lines.length - 1].trim())) {
    const l = lines.pop()
    tags.unshift(...(l.match(/#[\p{L}\p{N}_]+/gu) ?? []))
  }
  let body = lines.join('\n').trim()
  // Hashtags collés à la fin de la dernière phrase
  const tail = body.match(/(?:\s+#[\p{L}\p{N}_]+){4,}\s*$/u)
  if (tail) { tags.unshift(...(tail[0].match(/#[\p{L}\p{N}_]+/gu) ?? [])); body = body.slice(0, tail.index).trim() }
  return [body, tags.length ? tags.slice(0, 8).join(' ') : ''].filter(Boolean).join('\n')
}

/** Adresse de la vidéo d'un Reel dans la page embed ou les balises de partage. */
export function instagramVideo(embedHtml, pageHtml) {
  const data = instagramData(embedHtml)
  if (data?.video) return data.video
  // Le JSON de la page peut être échappé une fois (\"video_url\":\"…\") ou non
  const fromJson = embedHtml.match(/\\?"video_url\\?"\s*:\s*\\?"((?:[^"\\]|\\[^"])+)\\?"/)?.[1]
  if (fromJson) return decode(fromJson.replace(/\\+u0026/g, '&').replace(/\\+\//g, '/'))
  const tag = embedHtml.match(/<video[^>]+src="([^"]+)"/i)?.[1]
  if (tag) return decode(tag)
  return meta(pageHtml, 'og:video:secure_url') || meta(pageHtml, 'og:video') || ''
}

/** Image d'une publication (embed, sinon balises de partage). */
export function instagramImage(embedHtml, pageHtml) {
  const tag = embedHtml.match(/<img[^>]+EmbeddedMediaImage[^>]*>/i)?.[0]
  const src = tag?.match(/src="([^"]+)"/)?.[1]
  return src ? decode(src) : meta(pageHtml, 'og:image')
}

const MAX_VIDEO = 20 * 1024 * 1024
const MAX_IMAGE = 6 * 1024 * 1024

/**
 * Lit une page. `tools` (facultatif, fourni par le Worker) : transcribe(buf, type) → texte d'un audio ou d'une
 * vidéo ; describe(buf, type) → description d'une image. Sans eux, seule la page est lue.
 */
export async function readPage(raw, fetchImpl = fetch, tools = {}) {
  const u = safeUrl(raw)
  if (!u) return { error: 'Adresse refusée', status: 400 }
  const code = instagramCode(u)
  if (code) {
    const reel = /\/(?:reel|reels|tv)\//.test(u.pathname)
    // La page embed (légende) et les balises de partage (auteur, date, vidéo, image), en même temps
    const [embed, page] = await Promise.all([
      getHtml(`https://www.instagram.com/p/${code}/embed/captioned/`, fetchImpl, BROWSER_UA),
      getHtml(u.href, fetchImpl, PREVIEW_UA),
    ])
    const eh = embed.html || ''
    const ph = page.html || ''
    const data = eh ? instagramData(eh) : null
    const html = eh ? instagramCaption(eh) : { user: '', caption: '' }
    const user = data?.user || html.user
    // La légende complète du JSON (retours à la ligne gardés), sinon celle de la page
    const caption = trimCaption(data?.caption || html.caption)
    // V0.55 : « 12 likes, 0 comments - compte le 2 juin 2026 » n'apprend rien : retiré (la légende qui suit reste)
    const desc = (ph ? meta(ph, 'og:description') || meta(ph, 'description') : '').replace(/^[\d.,\s KMk]+(?:likes?|J’aime|J'aime|mentions? J’aime)[^-–]*[-–]\s*[\w.]+\s+(?:on|le)\s+[^:]{3,40}?(?::\s*|$)/i, '').replace(/^["“]|["”]\.?$/g, '').trim()
    // og:title recopie souvent toute la légende (« X on Instagram: "…" ») : un titre court à la place
    const ogTitle = ph ? meta(ph, 'og:title') : ''
    const title = / (?:on|sur) Instagram ?: /i.test(ogTitle) || ogTitle.length > 120 ? '' : ogTitle
    const isReel = reel || Boolean(data?.isVideo)
    const parts = []
    if (caption) parts.push(`Légende : ${caption}`)
    if (desc && (!caption || !desc.includes(caption.slice(0, 40)))) parts.push(caption ? `Aperçu : ${desc}` : desc)
    if (data?.location) parts.push(`Lieu indiqué : ${data.location}`)
    // Reel : l'audio (voix off, explications) est souvent l'essentiel
    const video = instagramVideo(eh, ph)
    let heard = ''
    if (video && tools.transcribe) {
      const v = await getBytes(video, fetchImpl, MAX_VIDEO)
      if (v) { try { heard = String((await tools.transcribe(v.buf, v.type || 'video/mp4')) || '').trim() } catch { heard = '' } }
      if (heard) parts.push(`Transcription de l'audio du Reel : ${heard}`)
    }
    // V0.47 : pourquoi il n'y a pas d'audio, pour que l'IA ne l'invente pas
    let audio = heard ? 'transcribed' : ''
    // (seulement si la publication a été lue : sinon le Worker la cherche sur le web)
    if (!heard && isReel && (parts.length || data)) {
      audio = data?.blocked || (!video && data?.song) ? 'blocked' : 'none'
      parts.push(audio === 'blocked'
        ? `(Audio du Reel non disponible : Instagram ne fournit pas la vidéo d'un Reel avec une musique${data?.song ? ` (« ${data.song} »)` : ''}. Seules la légende et l'image de couverture sont lues.)`
        : '(Audio du Reel non disponible : seules la légende et l\'image de couverture sont lues.)')
    }
    if (data?.alt && !/^(Photo|Image) (by|de|shared by)/i.test(data.alt)) parts.push(`Texte alternatif : ${data.alt}`)
    // V0.76 : publication à plusieurs images : l'essentiel est souvent écrit dessus (adresses, étapes, prix)
    let slides = 0
    if (data?.images.length > 1 && tools.describeAll) {
      const got = (await Promise.all(data.images.map((src) => getBytes(src, fetchImpl, MAX_IMAGE)))).filter(Boolean)
      if (got.length) { try { const d = String((await tools.describeAll(got.map((im) => ({ buf: im.buf, type: im.type || 'image/jpeg' })))) || '').trim(); if (d) { slides = got.length; parts.push(`Ce que montrent les images (${got.length}${data.slides > got.length ? ` lues sur ${data.slides}` : ''}) :\n${d}`) } } catch { /* sans les images */ } }
    }
    // L'image : peu de texte, ou un Reel non écouté (sa couverture porte souvent le titre, le lieu, le plat)
    const image = data?.image || instagramImage(eh, ph)
    if (image && !slides && tools.describe && (caption.length + heard.length < 120 || (isReel && !heard))) {
      const im = await getBytes(image, fetchImpl, MAX_IMAGE)
      if (im) { try { const d = String((await tools.describe(im.buf, im.type || 'image/jpeg')) || '').trim(); if (d) parts.push(`Ce que montre l'image : ${d}`) } catch { /* sans description */ } }
    }
    const text = parts.join('\n').slice(0, MAX_TEXT)
    if (!text && !title) return { error: 'Publication illisible (privée ou supprimée ?)', status: 422 }
    return {
      url: u.href, kind: 'instagram', title: title || (user ? `${isReel ? 'Reel' : 'Publication'} de @${user}` : isReel ? 'Reel Instagram' : 'Publication Instagram'), site: 'Instagram',
      ...(user ? { description: `@${user}` } : {}), text, media: isReel || video ? 'reel' : 'post', ...(heard ? { transcribed: true } : {}), ...(audio ? { audio } : {}),
    }
  }
  // V0.76 : Google Maps, Plans, YouTube, TikTok : un lecteur pour chacun
  const known = await readSource(u, fetchImpl, tools)
  if (known) return known.text ? { ...known, text: known.text.slice(0, MAX_TEXT) } : known
  const page = await getHtml(u.href, fetchImpl, BROWSER_UA)
  if (!page.html) return { error: page.status === 415 ? 'Ce lien n’est pas une page web' : `Page illisible (${page.status})`, status: 422 }
  const html = page.html
  const title = meta(html, 'og:title') || decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim()
  const description = meta(html, 'og:description') || meta(html, 'description')
  const site = meta(html, 'og:site_name')
  const main = html.match(/<(article|main)\b[\s\S]*?<\/\1>/i)?.[0] ?? html.match(/<body\b[\s\S]*<\/body>/i)?.[0] ?? html
  const ld = jsonLd(html)
  const text = [ld, htmlText(main)].filter(Boolean).join('\n').slice(0, MAX_TEXT)
  return { url: page.finalUrl ?? u.href, kind: 'web', title: title.slice(0, 200), ...(site ? { site } : {}), ...(description ? { description: description.slice(0, 600) } : {}), text }
}
