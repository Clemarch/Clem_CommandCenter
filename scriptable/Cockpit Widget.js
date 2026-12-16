// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: tachometer-alt;
// ===== COCKPIT WIDGET — VERSION V0.44 (16/12/2026) =====

/**
 * Cockpit Widget : le résumé du jour sur l'écran d'accueil (ou l'écran verrouillé).
 * App gratuite « Scriptable ». Utilise l'adresse et la clé déjà enregistrées par « Cockpit Sync ».
 *
 * Installation : nouveau script dans Scriptable, colle ce texte, nomme-le « Cockpit Widget ».
 * Puis écran d'accueil › appui long › + › Scriptable › taille moyenne (ou petite) ›
 * touche le widget › Script : Cockpit Widget. Pour l'écran verrouillé : widget Scriptable rectangulaire.
 *
 * Le Cockpit dépose ce résumé à chaque synchro (ouverture de l'app, toutes les 5 min quand elle est ouverte).
 * iOS rafraîchit le widget de lui-même (environ toutes les 15 à 30 min).
 *
 * V0.23 : en taille moyenne ou grande, deux boutons en bas, « ⌨︎ Écrire à Jarvis » et « 🎙 Parler ».
 * Ils lancent les raccourcis « Jarvis » et « Jarvis voix » (à créer une fois, docs/CAPTURER_PARTOUT.md §5) :
 * ta phrase part dans la boîte aux lettres sans ouvrir l'app. Toucher ailleurs ouvre le Cockpit.
 * En petite taille et sur l'écran verrouillé, le widget lance « Jarvis ».
 *
 * V0.44 : écran verrouillé avec compte à rebours jusqu'au prochain rendez-vous, tenu à jour par iOS
 * à la minute près (« dans 25 min ») même sans rafraîchir le widget. Trois formats :
 * rectangulaire (rendez-vous + compte à rebours + priorité), rond (minutes restantes), en ligne (prochain rendez-vous au-dessus de l'heure).
 */

const APP_URL = 'https://clemarch.github.io/Clem_CommandCenter/'
// Les boutons lancent les raccourcis « Jarvis » (clavier) et « Jarvis voix » (dictée) : iOS ouvrirait sinon Safari,
// qui n'a pas les données de l'app de l'écran d'accueil. Voir docs/CAPTURER_PARTOUT.md §5.
const JARVIS_KEYS = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Jarvis')
const JARVIS_MIC = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Jarvis voix')
const K_URL = 'cockpit.mailbox.url'
const K_KEY = 'cockpit.mailbox.key'
const BLUE = new Color('#0a84ff')
const GREY = Color.dynamic(new Color('#6e6e73'), new Color('#98989d'))
const INK = Color.dynamic(new Color('#1c1c1e'), new Color('#f2f2f7'))
const RED = new Color('#ff3b30')

async function load() {
  if (!Keychain.contains(K_URL) || !Keychain.contains(K_KEY)) throw new Error('Lance d’abord « Cockpit Sync » une fois dans Scriptable.')
  const req = new Request(Keychain.get(K_URL) + '/box/widget?format=json&key=' + encodeURIComponent(Keychain.get(K_KEY)))
  const data = await req.loadJSON()
  const last = data && data.entries && data.entries[data.entries.length - 1]
  if (!last) throw new Error('Ouvre le Cockpit une fois pour envoyer le résumé.')
  return JSON.parse(last.text)
}

function line(stack, text, opts) {
  const t = stack.addText(text)
  t.font = (opts && opts.bold) ? Font.semiboldSystemFont(opts.size || 13) : Font.systemFont((opts && opts.size) || 13)
  t.textColor = (opts && opts.color) || INK
  t.lineLimit = 1
  return t
}

function build(s, family) {
  const w = new ListWidget()
  w.url = APP_URL
  w.setPadding(12, 14, 12, 14)
  const now = new Date()
  const today = s.day === now.toISOString().slice(0, 10) || new Date(s.at).toDateString() === now.toDateString()

  if (family === 'accessoryRectangular' || family === 'small') w.url = JARVIS_KEYS
  // V0.44 : le prochain rendez-vous à venir, avec son heure de début (compte à rebours tenu par iOS)
  const upcoming = (s.next || []).find((n) => n && n.at && new Date(n.at) > now)
  if (family === 'accessoryRectangular') {
    if (upcoming) {
      line(w, upcoming.h + ' ' + upcoming.t, { bold: true, size: 13 })
      const d = w.addDate(new Date(upcoming.at))
      d.applyRelativeStyle()
      d.font = Font.systemFont(12)
      d.lineLimit = 1
    } else line(w, s.focus[0] ? s.focus[0].t : 'Rien de prévu', { bold: true, size: 13 })
    if (s.focus[0] && upcoming) line(w, '› ' + s.focus[0].t, { size: 11 })
    else if (s.inbox || s.late) line(w, [s.late ? s.late + ' en retard' : '', s.inbox ? s.inbox + ' à trier' : ''].filter(Boolean).join(' · '), { size: 11 })
    if (upcoming) w.refreshAfterDate = new Date(upcoming.at)
    return w
  }
  if (family === 'accessoryCircular') {
    w.url = APP_URL
    const mins = upcoming ? Math.max(0, Math.round((new Date(upcoming.at) - now) / 60000)) : null
    const big = w.addText(mins === null ? '–' : mins >= 120 ? Math.round(mins / 60) + 'h' : String(mins))
    big.font = Font.boldSystemFont(16)
    big.centerAlignText()
    const small = w.addText(mins === null ? 'libre' : mins >= 120 ? 'avant rdv' : 'min')
    small.font = Font.systemFont(9)
    small.centerAlignText()
    w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000)
    return w
  }
  if (family === 'accessoryInline') {
    // Une seule ligne au-dessus de l'heure : iOS n'en affiche qu'une
    w.url = APP_URL
    w.addText(upcoming ? upcoming.h + ' ' + upcoming.t : (s.focus[0] ? '○ ' + s.focus[0].t : 'Rien de prévu'))
    if (upcoming) w.refreshAfterDate = new Date(upcoming.at)
    return w
  }

  const head = w.addStack()
  head.centerAlignContent()
  line(head, 'COCKPIT', { bold: true, size: 11, color: BLUE })
  head.addSpacer()
  const badges = [s.late ? s.late + ' en retard' : '', s.inbox ? s.inbox + ' à trier' : ''].filter(Boolean).join(' · ')
  if (badges) line(head, badges, { size: 11, color: s.late ? RED : GREY })
  w.addSpacer(6)

  if (!today) line(w, 'Résumé d’hier : ouvre le Cockpit', { size: 11, color: GREY })
  const small = family === 'small'
  const next = (s.next || []).slice(0, small ? 1 : 2)
  for (const n of next) line(w, n.h + '  ' + (n.ev ? '📅 ' : '') + n.t, { bold: true, size: small ? 12 : 13 })
  if (next.length) w.addSpacer(4)
  // Taille moyenne : 2 priorités, pour laisser la place aux boutons de Jarvis
  const focus = (s.focus || []).slice(0, small ? 3 : family === 'large' ? 5 : 2)
  if (!focus.length && !next.length) line(w, 'Rien d’urgent aujourd’hui ✨', { size: 13 })
  for (const f of focus) line(w, '○ ' + f.t + (f.due ? '  ' + f.due : ''), { size: small ? 12 : 13 })
  if (family === 'large' && s.alerts && s.alerts.length) { w.addSpacer(4); line(w, '⚠︎ ' + s.alerts[0], { size: 11, color: RED }) }
  w.addSpacer()
  if (family === 'large' && s.streaks && s.streaks.length) {
    line(w, s.streaks.map((x) => (x.ok ? '🔥' : '⏳') + ' ' + x.n + ' ' + x.c).join('   '), { size: 11, color: GREY })
  }
  if (!small) {
    w.addSpacer(6)
    const row = w.addStack()
    row.spacing = 8
    for (const [label, url] of [['⌨︎  Écrire à Jarvis', JARVIS_KEYS], ['🎙  Parler', JARVIS_MIC]]) {
      const b = row.addStack()
      b.url = url
      b.backgroundColor = BLUE
      b.cornerRadius = 10
      b.setPadding(6, 10, 6, 10)
      b.centerAlignContent()
      const t = b.addText(label)
      t.font = Font.semiboldSystemFont(12)
      t.textColor = Color.white()
      t.lineLimit = 1
      if (label.startsWith('⌨')) row.addSpacer()
    }
  }
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000)
  return w
}

let widget
try {
  widget = build(await load(), config.widgetFamily || 'medium')
} catch (e) {
  widget = new ListWidget()
  widget.url = APP_URL
  const t = widget.addText('Cockpit : ' + String((e && e.message) || e))
  t.font = Font.systemFont(12)
}
if (config.runsInWidget) Script.setWidget(widget)
else await widget.presentMedium()
Script.complete()
