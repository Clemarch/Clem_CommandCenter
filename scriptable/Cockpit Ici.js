// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: green; icon-glyph: map-marker-alt;
// ===== COCKPIT ICI — VERSION V0.44 (16/12/2026) =====

/**
 * Cockpit Ici (V0.44) : rappels par lieu. En arrivant au supermarché, à la pharmacie, au bureau…
 * une notification te montre ce que le Cockpit a pour cet endroit (liste Courses, tâches #pharmacie, colis à retirer).
 *
 * Installation : nouveau script dans Scriptable, colle ce texte, nomme-le « Cockpit Ici ».
 * Puis Raccourcis › Automatisation › + › « Arriver » › choisis le lieu › « Exécuter immédiatement »
 * › action Scriptable « Run Script » : Script « Cockpit Ici », Parameter : le mot du lieu
 * (courses, pharmacie, bureau, maison, colis, bricolage, gare, boulangerie, ou un tag « #lieu-garage » → garage).
 * Détails : docs/CAPTURER_PARTOUT.md, § 6 bis. Rappels par lieu.
 *
 * Utilise l'adresse et la clé déjà enregistrées par « Cockpit Sync ». Rien n'est écrit, rien n'est envoyé.
 */

const APP_URL = 'https://clemarch.github.io/Clem_CommandCenter/'
const K_URL = 'cockpit.mailbox.url'
const K_KEY = 'cockpit.mailbox.key'
// Mêmes mots que le Cockpit (src/domain/here.ts) : « Carrefour » ou « supermarché » donnent « courses »
const PLACES = {
  courses: ['courses', 'supermarche', 'magasin', 'carrefour', 'monoprix', 'franprix', 'lidl', 'leclerc', 'auchan', 'intermarche', 'casino', 'picard', 'super u', 'marche', 'epicerie'],
  pharmacie: ['pharmacie', 'parapharmacie', 'medicament', 'ordonnance'],
  bureau: ['bureau', 'travail', 'boulot', 'taf'],
  maison: ['maison', 'chez moi', 'domicile', 'appart', 'appartement'],
  colis: ['colis', 'poste', 'relais', 'point relais', 'consigne', 'locker', 'mondial relay', 'chronopost'],
  bricolage: ['bricolage', 'brico', 'leroy merlin', 'castorama', 'quincaillerie'],
  gare: ['gare', 'train', 'aeroport', 'avion'],
  boulangerie: ['boulangerie', 'pain'],
}

function norm(s) {
  return ' ' + String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' '
}

function keyOf(said) {
  const t = norm(said)
  for (const k of Object.keys(PLACES)) if (t.includes(' ' + k + ' ') || PLACES[k].some((w) => t.includes(' ' + w + ' '))) return k
  return t.trim().replace(/\s+/g, '-')
}

async function load() {
  if (!Keychain.contains(K_URL) || !Keychain.contains(K_KEY)) throw new Error('Lance d’abord « Cockpit Sync » une fois dans Scriptable.')
  const req = new Request(Keychain.get(K_URL) + '/box/widget?format=json&key=' + encodeURIComponent(Keychain.get(K_KEY)))
  const data = await req.loadJSON()
  const last = data && data.entries && data.entries[data.entries.length - 1]
  if (!last) throw new Error('Ouvre le Cockpit une fois pour envoyer le résumé.')
  return JSON.parse(last.text)
}

const said = String((args.shortcutParameter || args.queryParameters.lieu || (args.plainTexts && args.plainTexts[0]) || '')).trim()
const key = keyOf(said)
const n = new Notification()
n.openURL = APP_URL
try {
  const s = await load()
  const items = (s.here && s.here[key]) || []
  if (items.length) {
    n.title = '📍 ' + (said || key) + ' : ' + items.length + (items.length > 1 ? ' choses' : ' chose') + ' à faire'
    n.body = items.slice(0, 8).map((x) => '• ' + x).join('\n') + (items.length > 8 ? '\n…' : '')
    await n.schedule()
  }
  // Rien pour ce lieu : pas de notification (une automatisation silencieuse vaut mieux qu'un « rien »)
  Script.setShortcutOutput(items.join('\n'))
} catch (e) {
  n.title = 'Cockpit Ici'
  n.body = String((e && e.message) || e)
  await n.schedule()
}
Script.complete()
