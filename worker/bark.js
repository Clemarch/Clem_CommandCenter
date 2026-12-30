/**
 * Relances par Bark (V0.66). Une app web ne peut pas envoyer de notification urgente sur iPhone ; l'app gratuite Bark, si.
 * Le Worker lui confie les relances des tâches et des fils : icône, son et insistance suivent le genre de relance.
 *
 * Secrets Cloudflare :
 *   BARK_KEY     la clé (ou l'adresse complète) affichée par l'app Bark
 *   BARK_SECRET  32 caractères, les mêmes que dans Bark › chiffrement (AES256, GCM, noPadding).
 *                Sans lui, aucun titre ne part : la notification reste neutre (« Tâche urgente »).
 */
const ICONS = 'https://clemarch.github.io/Clem_CommandCenter/notif/'
const SERVER = 'https://api.day.app'

/**
 * Genre de relance → insistance. `critical` sonne même en silencieux, `timeSensitive` traverse les modes Concentration.
 * V0.67 : aucune relance en dessous de `timeSensitive`, sinon un mode Concentration la cache et elle semble perdue.
 * V0.83 : sons doux et volume bas pour ce qui sonne en silencieux, sans boucle de 30 s : l'ancien son réveillait le voisinage.
 */
export const BARK_KINDS = {
  critique: { label: 'Tâche critique', group: 'Critique', level: 'critical', volume: '2', sound: 'healthnotification' },
  alarme: { label: 'Alarme', group: 'Alarmes', level: 'critical', volume: '2', sound: 'chime' },
  urgente: { label: 'Tâche urgente', group: 'Urgent', level: 'timeSensitive', sound: 'bell' },
  importante: { label: 'Tâche importante', group: 'Important', level: 'timeSensitive', sound: 'glass' },
  attente: { label: 'Quelqu’un à relancer', group: 'En attente', level: 'timeSensitive', sound: 'chime' },
  rappel: { label: 'Rappel', group: 'Rappels', level: 'timeSensitive', sound: 'chime' },
  fil: { label: 'Fil continu', group: 'Fils', level: 'timeSensitive', sound: 'birdsong' },
}

/** Volume le plus fort, sur les 10 de Bark. Au-delà (relances préparées avant la V0.83), le volume doux du genre s'applique. */
const VOL_MAX = 4
export const volOf = (v) => (Number.isInteger(v) && v >= 0 && v <= VOL_MAX ? { vol: v } : {})

/** Clé seule, ou adresse copiée telle quelle depuis Bark (« https://api.day.app/CLÉ/… »). */
export function barkTarget(env) {
  const raw = String(env.BARK_KEY ?? '').trim()
  if (!raw) return null
  if (!/^https?:/i.test(raw)) return /^[\w-]+$/.test(raw) ? { server: SERVER, key: raw } : null
  try {
    const u = new URL(raw)
    const key = u.pathname.split('/').filter(Boolean)[0]
    return u.protocol === 'https:' && key ? { server: u.origin, key } : null
  } catch { return null }
}

const secretOf = (env) => new TextEncoder().encode(String(env.BARK_SECRET ?? '').trim())
/** « ok », « absent » ou « invalide » (Bark attend 32 caractères). */
export const barkCipher = (env) => { const n = secretOf(env).length; return n === 0 ? 'absent' : n === 32 ? 'ok' : 'invalide' }

const b64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s) }

/** AES-256-GCM comme l'attend Bark : iv de 12 caractères ASCII, étiquette collée à la fin, base64. */
export async function barkEncrypt(fields, env) {
  const iv = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', secretOf(env), 'AES-GCM', false, ['encrypt'])
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: enc.encode(iv) }, key, enc.encode(JSON.stringify(fields)))
  return { ciphertext: b64(new Uint8Array(out)), iv }
}

/** Envoie une relance. Vrai si Bark l'a acceptée (« acceptée » ne veut pas dire « affichée »). */
export async function sendBark(env, msg, kind, fetchImpl = fetch) {
  const to = barkTarget(env)
  const style = BARK_KINDS[kind]
  if (!to || !style) return false
  const { label, ...alert } = style
  // V0.70 : volume choisi dans le Cockpit ; 0 = elle s'affiche partout, sans son
  const look = { ...alert, ...(style.level === 'critical' && 'vol' in volOf(msg.vol) ? { volume: String(msg.vol) } : {}), icon: `${ICONS}${kind}.png` }
  // En clair : seulement de quoi sonner. Le titre et le détail partent chiffrés, ou ne partent pas.
  const body = barkCipher(env) === 'ok'
    ? { ...look, ...(await barkEncrypt({ ...look, title: msg.title, body: msg.body || label }, env)) }
    : { ...look, title: label, body: 'Ouvre le Cockpit pour la voir.' }
  try {
    const res = await fetchImpl(`${to.server}/push`, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ device_key: to.key, ...body }) })
    if (!res.ok) return false
    const r = await res.json().catch(() => null)
    return r?.code === 200
  } catch { return false }
}
