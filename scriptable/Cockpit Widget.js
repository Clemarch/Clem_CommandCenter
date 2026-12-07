// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: tachometer-alt;
// ===== COCKPIT WIDGET — VERSION V0.12 (07/12/2026) =====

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
 */

const APP_URL = 'https://clemarch.github.io/Clem_CommandCenter/'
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

  if (family === 'accessoryRectangular') {
    const first = (s.next || []).find(Boolean)
    line(w, first ? first.h + ' ' + first.t : (s.focus[0] ? s.focus[0].t : 'Rien de prévu'), { bold: true, size: 13 })
    if (s.focus[0] && first) line(w, '› ' + s.focus[0].t, { size: 12 })
    if (s.inbox || s.late) line(w, [s.late ? s.late + ' en retard' : '', s.inbox ? s.inbox + ' à trier' : ''].filter(Boolean).join(' · '), { size: 11 })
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
  const focus = (s.focus || []).slice(0, small ? 3 : 3)
  if (!focus.length && !next.length) line(w, 'Rien d’urgent aujourd’hui ✨', { size: 13 })
  for (const f of focus) line(w, '○ ' + f.t + (f.due ? '  ' + f.due : ''), { size: small ? 12 : 13 })
  if (!small && s.alerts && s.alerts.length) { w.addSpacer(4); line(w, '⚠︎ ' + s.alerts[0], { size: 11, color: RED }) }
  w.addSpacer()
  if (!small && s.streaks && s.streaks.length) {
    line(w, s.streaks.map((x) => (x.ok ? '🔥' : '⏳') + ' ' + x.n + ' ' + x.c).join('   '), { size: 11, color: GREY })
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
