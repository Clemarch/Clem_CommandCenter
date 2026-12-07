// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: orange; icon-glyph: hourglass-half;

/**
 * Cockpit Focus : le gardien du mode focus (liste blanche).
 * App gratuite « Scriptable ». Utilise l'adresse et la clé déjà enregistrées par « Cockpit Sync ».
 *
 * Une automatisation Raccourcis (« Quand j'ouvre une app ») lance ce script avec le nom de l'app ouverte
 * en paramètre. Pendant une session de focus lancée depuis le Cockpit, il répond « bloquer » si l'app
 * n'est pas dans la liste des apps autorisées, et affiche « Encore 12 min sur Impôts ». Sinon « ok ».
 * Le Raccourci renvoie alors à l'écran d'accueil. Sans session en cours, ou sans réseau, il répond « ok ».
 *
 * La liste autorisée se règle dans le Cockpit, ou à la voix : « pendant le focus, autorise WhatsApp ».
 * Lancé à la main dans Scriptable, il affiche l'état de la session et la liste.
 */

const K_URL = 'cockpit.mailbox.url'
const K_KEY = 'cockpit.mailbox.key'
const K_STATE = 'cockpit.focus.state'
// Relire la boîte aux lettres au plus toutes les 60 s (le Cockpit y dépose chaque changement)
const REFRESH_MS = 60 * 1000
// Toujours autorisées, pour ne jamais s'enfermer dehors
const ALWAYS = ['Réglages', 'Settings', 'Raccourcis', 'Shortcuts', 'Scriptable', 'Téléphone', 'Phone', 'Horloge', 'Clock', 'Cockpit']
// Noms anglais et français d'une même app
const SAME = { phone: 'telephone', settings: 'reglages', shortcuts: 'raccourcis', clock: 'horloge', maps: 'plans', music: 'musique', camera: 'appareil photo', weather: 'meteo', reminders: 'rappels', calendar: 'calendrier', files: 'fichiers', twitter: 'x' }

function key(s) {
  const k = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim()
  return SAME[k] || k
}

async function fetchState() {
  if (!Keychain.contains(K_URL) || !Keychain.contains(K_KEY)) return null
  const req = new Request(Keychain.get(K_URL) + '/box/focus?format=json&key=' + encodeURIComponent(Keychain.get(K_KEY)))
  req.timeoutInterval = 4
  const data = await req.loadJSON()
  const last = data && data.entries && data.entries[data.entries.length - 1]
  return last ? JSON.parse(last.text) : { until: null, allow: [] }
}

async function state(force) {
  let cached = null
  try { cached = Keychain.contains(K_STATE) ? JSON.parse(Keychain.get(K_STATE)) : null } catch (e) { cached = null }
  if (!force && cached && Date.now() - cached.fetched < REFRESH_MS) return cached.data
  try {
    const data = await fetchState()
    if (data) Keychain.set(K_STATE, JSON.stringify({ fetched: Date.now(), data }))
    return data
  } catch (e) {
    return cached ? cached.data : null
  }
}

function verdict(app, s, now) {
  if (!s || !s.until || new Date(s.until) <= now) return 'ok'
  if (!app) return 'ok'
  // Plan B (si l'action « Obtenir l'app actuelle » manque) : « * » bloque toute app cochée dans l'automatisation
  if (app === '*') return 'bloquer'
  const k = key(app)
  return ALWAYS.concat(s.allow || []).some((a) => key(a) === k) ? 'ok' : 'bloquer'
}

async function main() {
  const app = String(args.shortcutParameter || (args.queryParameters || {}).app || '').trim()
  const now = new Date()
  const s = await state(config.runsInApp)
  const v = verdict(app, s, now)
  if (v === 'bloquer') {
    const left = Math.max(1, Math.round((new Date(s.until) - now) / 60000))
    const n = new Notification()
    n.title = 'Focus : ' + (s.title || 'en cours')
    n.body = 'Encore ' + left + ' min. ' + (app === '*' ? 'Cette app' : app) + ' n’est pas autorisée. Autorisées : ' + ((s.allow || []).join(', ') || 'aucune') + '.'
    n.threadIdentifier = 'cockpit-focus'
    await n.schedule()
  }
  if (config.runsInApp) {
    const a = new Alert()
    const active = s && s.until && new Date(s.until) > now
    a.title = active ? 'Focus en cours' : 'Pas de focus en cours'
    a.message = (active ? (s.title || '') + ' · jusqu’à ' + new Date(s.until).toLocaleTimeString().slice(0, 5) + '\n' : '')
      + 'Apps autorisées : ' + (((s && s.allow) || []).join(', ') || 'aucune') + '\n(Réglages, Raccourcis, Téléphone, Horloge le sont toujours.)'
      + (s ? '' : '\nLance d’abord « Cockpit Sync » une fois, et règle la synchro dans le Cockpit.')
    a.addAction('OK')
    await a.present()
  }
  return v
}

try {
  Script.setShortcutOutput(await main())
} catch (e) {
  Script.setShortcutOutput('ok')
}
Script.complete()
