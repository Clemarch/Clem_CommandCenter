/**
 * Le sens d'un texte en vecteur (V0.72), pour chercher dans les documents : modèle bge-m3 de Cloudflare Workers AI,
 * multilingue, dans le quota gratuit (10 000 neurones par jour, environ 9 millions de jetons). Au-delà, l'appel est
 * refusé, jamais facturé sur l'offre gratuite. Rien n'est gardé ici : ni le texte, ni le vecteur, renvoyé à l'iPhone.
 */
export const EMBED_MODEL = '@cf/baai/bge-m3'
const MAX_TEXTS = 8
const MAX_CHARS = 2000

/** Un nombre sur un octet : dix fois moins lourd, même classement. */
export function pack(v) {
  let max = 0
  for (const x of v) max = Math.max(max, Math.abs(x))
  let s = ''
  for (const x of v) s += String.fromCharCode(Math.round((x / (max || 1)) * 127) & 255)
  return btoa(s)
}

export async function handleEmbed(request, env, reply) {
  if (!env.AI) return reply('Recherche par le sens indisponible', 503)
  let input
  try { input = await request.json() } catch { return reply('JSON invalide', 400) }
  const texts = Array.isArray(input?.texts) ? input.texts.map((t) => String(t ?? '').slice(0, MAX_CHARS)) : []
  if (!texts.length || texts.length > MAX_TEXTS || texts.some((t) => !t.trim())) return reply('Textes invalides', 400)
  try {
    const { data } = await env.AI.run(EMBED_MODEL, { text: texts, truncate_inputs: true })
    if (!Array.isArray(data) || data.length !== texts.length) return reply('Réponse illisible', 502)
    return reply(JSON.stringify({ vecs: data.map(pack) }), 200, 'application/json; charset=utf-8')
  } catch (e) {
    return /neurons|allocation|limit/i.test(String(e?.message)) ? reply('Quota du jour atteint', 429) : reply('Recherche par le sens indisponible', 502)
  }
}
