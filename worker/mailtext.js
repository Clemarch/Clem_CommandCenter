/**
 * V0.39 : un e-mail lisible dans le Cockpit.
 * - `htmlToMarkdown` : le HTML devient du markdown simple (titres, puces, gras, liens [libellé](adresse)),
 *   que l'app affiche comme une note : paragraphes, listes, liens courts.
 * - `unwrapUrl` : les liens « protégés » (urldefense, Safe Links, redirections Google) retrouvent leur vraie adresse.
 * - `cleanMailText` : les restes de CSS, de balises et les adresses interminables disparaissent du texte.
 * - `plainSnippet` : l'aperçu d'une ligne de la liste, sans lien ni marque.
 */

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', euro: '€', zwnj: '', zwj: '', shy: '', lrm: '', rlm: '', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', ndash: '–', mdash: '—', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', ocirc: 'ô', icirc: 'î', ucirc: 'û', ugrave: 'ù', iuml: 'ï', euml: 'ë', Eacute: 'É', Agrave: 'À', thinsp: ' ', ensp: ' ', emsp: ' ' }
export const decodeEntities = (s) => s.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e] ?? ENT[e.toLowerCase()] ?? m
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
})

/** Adresse réelle derrière une redirection de sécurité ou de suivi connue. */
export function unwrapUrl(url) {
  let u = url.trim()
  for (let i = 0; i < 3; i++) {
    const prev = u
    // Proofpoint v2 : u=https-3A__exemple.com_chemin&d=…
    const pp2 = u.match(/urldefense(?:\.proofpoint)?\.com\/v2\/url\?u=([^&]+)/i)
    if (pp2) u = pp2[1].replace(/-([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/_/g, '/')
    // Proofpoint v3 : /v3/__https://exemple.com/chemin__;!!…
    const pp3 = u.match(/urldefense\.com\/v3\/__(.+?)__;/i)
    if (pp3) u = pp3[1]
    // Microsoft Safe Links, Google, Facebook… : ?url= / ?q= / ?u=
    const q = u.match(/^https?:\/\/(?:[\w-]+\.)*(?:safelinks\.protection\.outlook\.com|google\.[a-z.]+\/url|l\.facebook\.com\/l\.php|l\.instagram\.com)[^?]*\?(?:.*&)?(?:url|q|u)=([^&]+)/i)
    if (q) { try { u = decodeURIComponent(q[1]) } catch { u = q[1] } }
    if (u === prev) break
  }
  return u
}

/** Nom court d'un lien : le domaine sans « www. », ou le libellé s'il dit quelque chose. */
export function linkLabel(label, url) {
  const t = (label || '').replace(/\s+/g, ' ').trim()
  const host = (url.match(/^[a-z]+:\/\/([^/?#:]+)/i)?.[1] ?? url.replace(/^mailto:/i, '')).replace(/^www\./i, '')
  if (!t || /^(https?:|www\.)/i.test(t) || t.length > 90 || t === url) return host || 'lien'
  return t
}

const CSS_PROP = String.raw`(?:mso-[\w-]+|-webkit-[\w-]+|-ms-[\w-]+|color|font(?:-[\w-]+)?|margin(?:-\w+)?|padding(?:-\w+)?|(?:max-|min-)?(?:width|height)|display|border(?:-[\w-]+)?|background(?:-[\w-]+)?|text-[\w-]+|line-height|vertical-align|table-layout|outline|letter-spacing|word-break|overflow|position|float|opacity)`
const CSS_LINE = new RegExp(String.raw`^\s*(?:@(?:media|font-face|import|charset|keyframes|supports)\b.*|(?:[.#][\w-]+|body|html|table|td|th|tr|img|a|p|div|span|ul|li|h\d)[\s,>:.#\w-]*\{.*|(?:${CSS_PROP}\s*:[^;{}]*;?\s*)+\}?|\}+|\{|<!--|-->)\s*$`, 'i')

/** HTML d'un e-mail → markdown simple. */
export function htmlToMarkdown(h) {
  const md = h
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|title|xml|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<img\b[^>]*>/gi, (tag) => { const alt = tag.match(/\balt="([^"]{2,60})"/i)?.[1]; return alt && !/logo|pixel|spacer|^\s*$/i.test(alt) ? ` ${alt} ` : ' ' })
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      const url = unwrapUrl(decodeEntities(href))
      const text = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim()
      if (!/^(https?|mailto):/i.test(url)) return ` ${text} `
      return `[${linkLabel(text, url)}](${url.replace(/[()\s]/g, encodeURIComponent)})`
    })
    .replace(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi, (_, t) => { const s = t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); return s ? `\n\n## ${s}\n\n` : '\n' })
    .replace(/<(b|strong)\b[^>]*>([^<]{2,120})<\/\1>/gi, (_, _t, s) => { const v = s.replace(/\s+/g, ' ').trim(); return v && !/[*]/.test(v) ? `**${v}**` : s })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|ul|ol|table|blockquote|h\d|section|article|header|footer|center)>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(md)
}

/** Texte d'un e-mail (déjà sans HTML, ou texte brut) → markdown propre et court à lire. */
export function cleanMailText(t) {
  const lines = t
    .replace(/\r/g, '')
    // Balises restées dans un texte brut, entités
    .replace(/<\/?(?:p|div|span|br|td|tr|table|font|b|i|u|strong|em|a|img|center)\b[^>]*>/gi, ' ')
    .split('\n')
  const out = []
  for (const raw of lines) {
    let l = decodeEntities(raw).replace(/[ \t ]+/g, ' ').trim()
    if (CSS_LINE.test(l)) continue
    // Ancien format « libellé (adresse) » et adresses nues : liens courts
    l = l.replace(/([^\s([\]][^()[\]]{0,80}?) \((https?:\/\/[^\s)]+)\)/g, (_, label, url) => { const u = unwrapUrl(url); return `[${linkLabel(label, u)}](${u})` })
    l = l.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url) => { const u = unwrapUrl(url); return `[${linkLabel('', u)}](${u})` })
    l = l.replace(/(^|[\s:])((?:https?:\/\/|www\.)[^\s<>"')\]]+)/g, (_, pre, url) => { const u = unwrapUrl(url.startsWith('www.') ? `https://${url}` : url).replace(/[.,;:!?]+$/, ''); return `${pre}[${linkLabel('', u)}](${u})` })
    // Rangées de séparateurs, bandeaux « ‌ ‌ ‌ »
    if (/^[\s|•·_=*~-]{0,200}$/.test(l) && l.length > 0 && !/^-{3}$/.test(l)) l = ''
    out.push(l)
  }
  return out.join('\n')
    .replace(/(\[[^\]]+\]\([^)]+\))(?:\s*\1)+/g, '$1')
    .replace(/\*\*\s*\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Aperçu d'une ligne : sans liens, sans marques, sans CSS. */
export function plainSnippet(t, max = 300) {
  return cleanMailText(t)
    .replace(/\[([^\]]*)\]\((?:https?|mailto):[^)]*\)/g, (_, label) => (/\./.test(label) && !/\s/.test(label) ? '' : label))
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,3}\s+|^[-•]\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** V0.39 : la version d'origine, pour la lire telle qu'envoyée (affichée sans script, images bloquées par défaut). */
export function safeHtml(h, max = 250_000) {
  if (!h) return ''
  const body = h
    .replace(/<(script|iframe|object|embed|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|form|base|meta|link)\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"')
    .replace(/href\s*=\s*(["'])([^"']+)\1/gi, (_, q, u) => `href=${q}${unwrapUrl(decodeEntities(u)).replace(/"/g, '%22')}${q}`)
  return body.length > max ? body.slice(0, max) : body
}
