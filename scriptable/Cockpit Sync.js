// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: sync-alt;

/**
 * Cockpit Sync : synchronise l'app Rappels avec la boîte aux lettres du Cockpit.
 * App gratuite « Scriptable » (App Store). Remplace les Raccourcis à 30 blocs.
 *
 * Ce que fait un passage :
 *  1. Rappels → Cockpit : captures de « Cockpit · Inbox », rappels cochés (7 jours)
 *     et ajouts faits à la main dans les listes « Cockpit · … » partent dans le casier
 *     to-cockpit. Les captures de l'Inbox sont ensuite cochées (elles vivent dans le Cockpit).
 *  2. Cockpit → Rappels : le paquet du casier to-reminders crée, met à jour ou coche
 *     les rappels (alarme à l'échéance), puis le casier est acquitté.
 *
 * Premier lancement : depuis l'app Scriptable, il demande l'adresse et la clé
 * (gardées dans le trousseau de l'iPhone). Ensuite : Raccourcis › action Scriptable
 * « Run Script » / « Exécuter le script », sans rien d'autre.
 * Paramètre facultatif (Raccourcis) : "push", "pull" ou "reglages".
 */

const PREFIX = 'Cockpit · '
const INBOX = PREFIX + 'Inbox'
const HEADER = 'COCKPIT/1 TO_COCKPIT'
const PRIORITY = { Haute: 1, Moyenne: 5, Basse: 9, Aucune: 0 }
const ID_RE = /cc(id|in):[A-Za-z0-9._-]+/
const K_URL = 'cockpit.mailbox.url'
const K_KEY = 'cockpit.mailbox.key'

function ccIdOf(r) {
  const m = (r.notes || '').match(ID_RE)
  return m ? m[0] : ''
}
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '¦').trim()

/** « 2026-12-07 09:00 » (heure locale) → Date */
function parseDue(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 9), Number(m[5] || 0))
}

async function settings(force) {
  let url = Keychain.contains(K_URL) ? Keychain.get(K_URL) : ''
  let key = Keychain.contains(K_KEY) ? Keychain.get(K_KEY) : ''
  if (url && key && !force) return { url, key }
  if (!config.runsInApp) throw new Error('Réglages manquants : ouvre le script une fois dans l’app Scriptable.')
  const a = new Alert()
  a.title = 'Boîte aux lettres du Cockpit'
  a.message = 'Adresse du Worker (sans /health) et clé secrète TOKEN.'
  a.addTextField('https://cockpit-mailbox….workers.dev', url)
  a.addSecureTextField('Clé secrète', key)
  a.addAction('Enregistrer')
  a.addCancelAction('Annuler')
  if ((await a.presentAlert()) === -1) throw new Error('Annulé')
  url = a.textFieldValue(0).trim().replace(/\/+$/, '')
  key = a.textFieldValue(1).trim()
  if (url && !/^https?:\/\//.test(url)) url = 'https://' + url
  Keychain.set(K_URL, url)
  Keychain.set(K_KEY, key)
  return { url, key }
}

async function call(cfg, path, method, body) {
  const sep = path.includes('?') ? '&' : '?'
  const req = new Request(cfg.url + path + sep + 'key=' + encodeURIComponent(cfg.key))
  req.method = method || 'GET'
  req.headers = { 'Content-Type': 'text/plain; charset=utf-8' }
  if (body !== undefined) req.body = body
  const text = await req.loadString()
  const code = req.response && req.response.statusCode
  if (code === 401) throw new Error('Clé refusée : relance le script dans Scriptable avec le paramètre « reglages ».')
  if (!code || code >= 300) throw new Error('Boîte aux lettres : erreur ' + code + ' ' + text)
  return text
}

async function cockpitLists() {
  const all = await Calendar.forReminders()
  const mine = all.filter((c) => c.title.startsWith(PREFIX))
  const byTitle = {}
  for (const c of mine) byTitle[c.title] = c
  return { mine, byTitle }
}

async function listNamed(lists, title) {
  if (!lists.byTitle[title]) {
    const c = await Calendar.createForReminders(title)
    lists.byTitle[title] = c
    lists.mine.push(c)
  }
  return lists.byTitle[title]
}

/** Rappels → Cockpit */
async function push(cfg, lists) {
  await listNamed(lists, INBOX)
  const open = await Reminder.allIncomplete(lists.mine)
  const since = new Date(Date.now() - 7 * 864e5)
  const done = await Reminder.completedBetween(since, new Date(), lists.mine)
  const lines = []
  const inbox = []
  for (const r of open) {
    const list = r.calendar.title
    let id = ccIdOf(r)
    if (list === INBOX) {
      if (!id) {
        id = 'ccin:sc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
        r.notes = (r.notes ? r.notes + '\n' : '') + id
        r.save()
      }
      lines.push([list, '0', id, clean(r.title)].join('|'))
      inbox.push(r)
    } else if (!id) {
      lines.push([list, '0', '', clean(r.title)].join('|'))
    }
  }
  for (const r of done) {
    const id = ccIdOf(r)
    if (id.startsWith('ccid:')) lines.push([r.calendar.title, '1', id, clean(r.title)].join('|'))
  }
  if (!lines.length) return 0
  await call(cfg, '/box/to-cockpit', 'POST', [HEADER, ...lines].join('\n'))
  for (const r of inbox) {
    r.isCompleted = true
    r.save()
  }
  return lines.length
}

/** Cockpit → Rappels */
async function pull(cfg, lists) {
  const text = await call(cfg, '/box/to-reminders', 'GET')
  const cursor = ((text.match(/#cursor:(\d+)/) || [])[1]) || '0'
  const rows = text.split('\n').filter((l) => l.startsWith('ccid:'))
  if (!rows.length) return 0
  const existing = await Reminder.all(lists.mine)
  const byId = {}
  for (const r of existing) {
    const id = ccIdOf(r)
    if (id) byId[id] = r
  }
  let changed = 0
  for (const row of rows) {
    const [id, list, prio, due, doneFlag, ...rest] = row.split('|')
    const title = rest.join('|').trim()
    const done = doneFlag === '1'
    let r = byId[id]
    let adopted = false
    if (!r) {
      // Rappel ajouté à la main dans Rappels puis importé dans le Cockpit : on l'adopte.
      r = existing.find((x) => !ccIdOf(x) && x.calendar.title === list && x.title.trim() === title)
      if (r) {
        r.notes = (r.notes ? r.notes + '\n' : '') + id
        byId[id] = r
        adopted = true
      }
    }
    if (!r) {
      if (done) continue
      r = new Reminder()
      r.title = title
      r.notes = id
      r.calendar = await listNamed(lists, list)
      r.priority = PRIORITY[prio] || 0
      const d = parseDue(due)
      if (d) {
        r.dueDate = d
        r.dueDateIncludesTime = true
        r.addAlarm(Alarm.fromDate(d))
      }
      r.save()
      byId[id] = r
      changed++
      continue
    }
    if (done) {
      if (!r.isCompleted || adopted) { r.isCompleted = true; r.save(); changed++ }
      continue
    }
    let dirty = adopted
    if (r.title !== title) { r.title = title; dirty = true }
    const p = PRIORITY[prio] || 0
    if (r.priority !== p) { r.priority = p; dirty = true }
    if (r.calendar.title !== list) { r.calendar = await listNamed(lists, list); dirty = true }
    const d = parseDue(due)
    const before = r.dueDate ? r.dueDate.getTime() : 0
    if (d && d.getTime() !== before) {
      r.dueDate = d
      r.dueDateIncludesTime = true
      r.addAlarm(Alarm.fromDate(d))
      dirty = true
    }
    if (dirty) { r.save(); changed++ }
  }
  await call(cfg, '/box/to-reminders/ack?upto=' + cursor, 'POST', '')
  return changed
}

async function main() {
  const mode = String(args.shortcutParameter || (args.queryParameters || {}).mode || 'tout').toLowerCase()
  const cfg = await settings(mode === 'reglages')
  const lists = await cockpitLists()
  let sent = 0
  let applied = 0
  if (mode !== 'pull') sent = await push(cfg, lists)
  if (mode !== 'push') applied = await pull(cfg, lists)
  const summary = 'Cockpit Sync : ' + sent + ' envoyé(s) au Cockpit, ' + applied + ' rappel(s) mis à jour.'
  if (config.runsInApp) {
    const a = new Alert()
    a.title = 'Synchro faite ✓'
    a.message = summary
    a.addAction('OK')
    await a.present()
  }
  return summary
}

try {
  Script.setShortcutOutput(await main())
} catch (e) {
  const n = new Notification()
  n.title = 'Cockpit Sync : échec'
  n.body = String((e && e.message) || e)
  await n.schedule()
  Script.setShortcutOutput(n.body)
}
Script.complete()
