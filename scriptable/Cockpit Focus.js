// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: orange; icon-glyph: hourglass-half;
// ===== COCKPIT FOCUS — VERSION V0.11 (07/12/2026) =====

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
 *
 * V0.11, bouton de l'écran verrouillé : avec le paramètre « focus:bascule » (ou « focus:lecture »,
 * « focus:45 », « focus:stop »), il lance ou coupe le focus sans ouvrir le Cockpit, et renvoie
 * le nombre de minutes (0 = coupé) pour le raccourci « Focus Cockpit ». Le Cockpit l'adopte à sa synchro.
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

async function writeState(data) {
  const req = new Request(Keychain.get(K_URL) + '/box/focus?replace=1&key=' + encodeURIComponent(Keychain.get(K_KEY)))
  req.method = 'POST'
  req.headers = { 'Content-Type': 'text/plain; charset=utf-8' }
  req.body = JSON.stringify(data)
  req.timeoutInterval = 8
  await req.loadString()
  Keychain.set(K_STATE, JSON.stringify({ fetched: Date.now(), data }))
}

function findProfile(q, profiles) {
  const k = key(String(q).replace(/^(?:le |mon )?profil\s+/i, ''))
  if (!k) return null
  const list = profiles || []
  return list.find((p) => key(p.name) === k) || list.find((p) => key(p.name).indexOf(k) === 0 || (k.length >= 4 && key(p.name).split(' ').indexOf(k) >= 0)) || null
}

/** « focus:bascule », « focus:lecture », « focus:45 », « focus:stop » : renvoie les minutes (0 = coupé). */
async function command(cmd) {
  if (!Keychain.contains(K_URL) || !Keychain.contains(K_KEY)) throw new Error('Lance d’abord « Cockpit Sync » une fois.')
  const s = (await state(true)) || {}
  const now = new Date()
  const active = s.until && new Date(s.until) > now
  const m = cmd.trim().match(/^(bascule|toggle|lance|start|demarre|stop|arrete|fin)?\s*(.*)$/i)
  const verb = key(m[1] || (m[2] ? 'lance' : 'bascule'))
  const rest = m[2].trim()
  const base = { profiles: s.profiles || [], defaultAllow: s.defaultAllow || s.allow || [], lastMinutes: s.lastMinutes || 25 }
  const n = new Notification()
  n.threadIdentifier = 'cockpit-focus'
  if (verb === 'stop' || verb === 'arrete' || verb === 'fin' || ((verb === 'bascule' || verb === 'toggle') && active)) {
    await writeState(Object.assign({}, base, { at: now.toISOString(), origin: 'iphone', id: s.id || null, start: null, until: null, minutes: null, title: '', allow: base.defaultAllow, passes: [] }))
    n.title = 'Focus arrêté'
    n.body = active ? (s.title || 'Focus') + ' · ' + Math.max(0, Math.round((now - new Date(s.start || now)) / 60000)) + ' min' : 'Il n’y avait pas de focus en cours.'
    await n.schedule()
    return '0'
  }
  const num = rest.match(/(\d{1,3})/)
  const profile = findProfile(rest.replace(/\d{1,3}\s*(?:min(?:utes?)?|m)?/i, '').trim(), base.profiles)
  const minutes = Math.max(1, Math.min(240, num ? Number(num[1]) : profile ? profile.minutes : base.lastMinutes))
  const until = new Date(now.getTime() + minutes * 60000)
  const allow = profile ? profile.allow : base.defaultAllow
  await writeState(Object.assign({}, base, { at: now.toISOString(), origin: 'iphone', id: 'ip' + now.getTime(), start: now.toISOString(), until: until.toISOString(), minutes, title: profile ? profile.name : 'Focus', profile: profile ? profile.name : undefined, allow, passes: [] }))
  n.title = 'Focus ' + minutes + ' min' + (profile ? ' · ' + profile.name : '')
  n.body = 'Jusqu’à ' + until.toLocaleTimeString().slice(0, 5) + '. Autorisées : ' + (allow.join(', ') || 'aucune') + '.'
  await n.schedule()
  return String(minutes)
}

function verdict(app, s, now) {
  if (!s || !s.until || new Date(s.until) <= now) return 'ok'
  if (!app) return 'ok'
  // Plan B (si l'action « Obtenir l'app actuelle » manque) : « * » bloque toute app cochée dans l'automatisation
  if (app === '*') return 'bloquer'
  const k = key(app)
  const passes = (s.passes || []).filter((p) => new Date(p.until) > now).map((p) => p.app)
  return ALWAYS.concat(s.allow || [], passes).some((a) => key(a) === k) ? 'ok' : 'bloquer'
}

async function main() {
  const app = String(args.shortcutParameter || (args.queryParameters || {}).app || '').trim()
  const cmd = app.match(/^focus\s*:\s*(.*)$/i)
  if (cmd) return command(cmd[1])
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
