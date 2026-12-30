// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: sync-alt;
// ===== COCKPIT SYNC — VERSION V0.96 (29/12/2026) =====

/**
 * Cockpit Sync : synchronise l'app Rappels avec la boîte aux lettres du Cockpit.
 * App gratuite « Scriptable » (App Store). Remplace les Raccourcis à 30 blocs.
 *
 * Ce que fait un passage :
 *  1. Rappels → Cockpit : captures de la liste « Inbox », rappels cochés (7 jours)
 *     et ajouts faits à la main dans les listes du Cockpit (Tâches, Courses…) partent dans le casier
 *     to-cockpit. Les captures de l'Inbox sont ensuite cochées (elles vivent dans le Cockpit).
 *  2. Cockpit → Rappels : le paquet du casier to-reminders crée, met à jour ou coche
 *     les rappels (alarme à l'échéance), puis le casier est acquitté.
 *  3. Agenda : les événements des 14 prochains jours partent au Cockpit (s'ils ont changé),
 *     pour que le plan du jour évite tes rendez-vous. La première fois, iOS demande l'accès au calendrier.
 *  4. Événements (V0.13) : ceux que le Cockpit a capturés (billet, invitation, phrase à Jarvis) sont créés,
 *     modifiés ou retirés dans le calendrier choisi. La liste de tes calendriers repart au Cockpit (pour le choix).
 *
 *  5. Fichiers (V0.25) : tes documents sont rangés dans iCloud Drive › Scriptable › Cockpit ; ce que tu déposes
 *     dans « À ranger » part dans le Cockpit.
 *
 *  6. Cartes (V0.90) : si le Cockpit le demande, les tâches et fils les plus urgents reçoivent une heure dans Rappels.
 *     Leur carte reste alors sur l'écran verrouillé. Les autres rappels n'ont pas d'heure.
 *
 * Premier lancement : depuis l'app Scriptable, il demande l'adresse et la clé
 * (gardées dans le trousseau de l'iPhone). Ensuite : Raccourcis › action Scriptable
 * « Run Script » / « Exécuter le script », sans rien d'autre.
 * Paramètre facultatif (Raccourcis) : "push", "pull", "reglages", "alarmes" ou "agenda"
 * ("agenda" = seulement créer les événements du Cockpit et renvoyer l'agenda : c'est le bouton
 *  « Ajouter maintenant » du Cockpit, qui ouvre scriptable:///run/Cockpit%20Sync?mode=agenda).
 * ("alarmes" = synchro complète, puis renvoie au Raccourci la liste des alarmes Horloge
 *  à créer dans les 24 h : [{ heure: "08:30", libelle: "…" }]).
 */

// Noms des listes dans l'app Rappels. Si tu as nommé ta liste de captures
// autrement qu'« Inbox », change le texte entre apostrophes ci-dessous.
const INBOX = 'Inbox'
const TASKS = 'Tâches'
// Listes connues d'avance ; les autres sont apprises à chaque synchro (ligne #lists:).
const DEFAULT_LISTS = [INBOX, TASKS, 'Courses']
const LEGACY = 'Cockpit · '
const K_LISTS = 'cockpit.lists'
// Notifications de Scriptable pour les relances (« relance 5 min après »).
// L'app Rappels notifie déjà à l'heure de l'échéance : Scriptable ne s'en charge que si NOTIFY_AT_DUE vaut true.
const NOTIFY = true
const NOTIFY_AT_DUE = false
const K_ALARMS = 'cockpit.alarms'
const K_ALARMS_DONE = 'cockpit.alarms.done'
const HEADER = 'COCKPIT/1 TO_COCKPIT'
const PRIORITY = { Haute: 1, Moyenne: 5, Basse: 9, Aucune: 0 }
const ID_RE = /cc(id|in):[A-Za-z0-9._-]+/
// Agenda (V0.6) : les événements des 14 prochains jours (tous tes calendriers) partent au Cockpit,
// pour que « organise ma journée » et « trouve-moi 1 h » évitent tes rendez-vous. Lecture seule.
// Mets false pour ne rien envoyer ; ajoute des noms à CAL_SKIP pour ignorer certains calendriers.
const CALENDAR = true
const CAL_SKIP = ['Anniversaires', 'Birthdays', 'Jours fériés', 'Holidays', 'Siri Suggestions', 'Suggestions de Siri']
const CAL_HEADER = 'COCKPIT-CAL/1'
const K_CAL = 'cockpit.calendar.hash'
// Événements créés par le Cockpit (V0.13) : identifiant Cockpit → identifiant iOS, dans un fichier local.
const CALS_HEADER = 'COCKPIT-CALS/1'
const K_CALS = 'cockpit.calendars.hash'
const EV_FILE = 'cockpit-events.json'
// Briefing du matin : au premier passage entre 5 h et 11 h, une notification résume ta journée
// (focus, premier rendez-vous, retards), à partir du résumé déposé par le Cockpit. Mets false pour l'éteindre.
const MORNING = true
const K_MORNING = 'cockpit.morning.day'
// Version affichée en bas de la fenêtre « Synchro faite » : si elle manque, c'est l'ancien script.
const VERSION = 'V0.96'
// Dossier « Cockpit » (V0.25), dans Fichiers › iCloud Drive › Scriptable : tes documents rangés, lisibles sans réseau.
// Un fichier déposé dans « À ranger » part dans Documents du Cockpit. Mets false pour l'éteindre.
const FOLDER = true
const FOLDER_FILE = 'cockpit-folder.json'
const TO_FILE = 'À ranger'
const K_URL = 'cockpit.mailbox.url'
const K_KEY = 'cockpit.mailbox.key'

// Identifiants Cockpit rangés à part (fichier local de Scriptable), plus dans les notes des rappels.
const ID_FILE = 'cockpit-ids.json'
const fm = FileManager.local()
const idPath = fm.joinPath(fm.documentsDirectory(), ID_FILE)
let IDS = {}
try { IDS = fm.fileExists(idPath) ? JSON.parse(fm.readString(idPath)) : {} } catch (e) { IDS = {} }
let idsDirty = false
function saveIds() { if (idsDirty) { fm.writeString(idPath, JSON.stringify(IDS)); idsDirty = false } }

// Cartes de l'écran verrouillé (V0.90) : heure donnée à chaque rappel épinglé (`t` : heure de la tâche).
const pinPath = fm.joinPath(fm.documentsDirectory(), 'cockpit-pins.json')
let PINS = {}
try { if (fm.fileExists(pinPath)) PINS = JSON.parse(fm.readString(pinPath)) } catch (e) { /* on repart de zéro */ }
/** Résumé du Cockpit ; null si on ne l'a pas. */
let SNAP = null
// Les cartes n'arrivent qu'entre ces heures
const PIN_FROM = 7
const PIN_TO = 22
// Une carte tient plusieurs heures (vu : plus de 4 h), sans garantie d'Apple. Plus vieille que ça (en minutes), elle revient au passage suivant
const PIN_AGE = 240
// Pour la fenêtre « Synchro faite »
let pinStatus = ''

async function snapshot(cfg) {
  const data = JSON.parse(await call(cfg, '/box/widget?format=json'))
  const last = data.entries && data.entries[data.entries.length - 1]
  return last ? JSON.parse(last.text) : null
}

/** Donne une heure aux rappels les plus urgents : à chaque passage, si leur carte a 4 heures ou n'existe pas encore. */
async function pinCards(lists) {
  if (!SNAP) { pinStatus = 'Cartes : résumé du Cockpit introuvable, rien n’a changé. Ouvre le Cockpit avec du réseau.'; return }
  const open = {}
  for (const r of await Reminder.allIncomplete(lists.mine)) { const id = ccIdOf(r); if (id) open[id] = r }
  const now = new Date()
  const h = now.getHours()
  const since = now.getTime() - PIN_AGE * 60000
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const next = {}
  if (SNAP.pins && SNAP.lock) {
    const old = {}
    for (const id of Object.keys(PINS)) if (PINS[id].at >= since) old[id] = PINS[id]
    const known = SNAP.lock.filter((x) => x.i && open['ccid:' + x.i]).map((x) => ({ id: 'ccid:' + x.i, short: x.c, from: x.f ? new Date(x.f) : null, late: !!x.d && new Date(x.d) <= now }))
    const due = known.filter((x) => !x.from || x.from <= now)
    const sorted = [...due.filter((x) => x.late), ...due.filter((x) => !x.late)]
    // Une tâche prévue à une heure précise a sa carte à cette heure-là, même si le script ne tourne pas
    for (const x of known) if (x.from && x.from > now && (x.from.getHours() || x.from.getMinutes())) next[x.id] = { at: x.from.getTime(), t: 1 }
    for (const x of sorted) if (old[x.id] && old[x.id].t) next[x.id] = old[x.id]
    let at = Math.floor(now.getTime() / 60000) * 60000 + 120000
    if (h < PIN_FROM || h >= PIN_TO) { const d = new Date(now.getTime()); if (h >= PIN_TO) d.setDate(d.getDate() + 1); d.setHours(PIN_FROM, 0, 0, 0); at = d.getTime() }
    // Reportée à la main dans Rappels : son heure est gardée, et une autre prend la place
    const moved = (id) => PINS[id] && open[id].dueDate && open[id].dueDate > now && open[id].dueDate.getTime() !== PINS[id].at
    for (const x of sorted) if (moved(x.id)) next[x.id] = PINS[x.id]
    // La plus urgente arrive en dernier : iOS la met en haut
    for (const x of sorted.filter((x) => !moved(x.id)).slice(0, SNAP.pins).reverse()) {
      if (next[x.id]) continue
      if (old[x.id]) next[x.id] = old[x.id]
      else { next[x.id] = { at }; at += 60000 }
    }
    // Prévue aujourd'hui à une heure précise, sans être parmi les plus urgentes : sa carte reste, sans revenir
    for (const x of sorted) if (!next[x.id] && PINS[x.id] && PINS[x.id].t && PINS[x.id].at >= today) next[x.id] = PINS[x.id]
    // Une carte n'a qu'une ligne : le titre court y tient en entier plus souvent
    for (const x of known) if (next[x.id] && x.short && open[x.id].title !== x.short) { open[x.id].title = x.short; open[x.id].save() }
    for (const id of Object.keys(next)) {
      // Déjà donnée : on n'y touche plus
      if (PINS[id] && PINS[id].at === next[id].at) continue
      open[id].dueDate = new Date(next[id].at)
      open[id].dueDateIncludesTime = true
      open[id].save()
    }
  }
  for (const id of Object.keys(PINS)) {
    const r = open[id]
    if (next[id] || !r || !r.dueDate || r.dueDate.getTime() !== PINS[id].at) continue
    r.dueDate = null
    r.save()
  }
  PINS = next
  const times = Object.keys(next).map((id) => next[id].at).sort()
  const clock = (t) => { const d = new Date(t); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) }
  pinStatus = !SNAP.pins ? 'Cartes : coupées (Cockpit › Réglages › Notifications › Cartes).' : 'Cartes : ' + times.length + (times.length ? ', à ' + times.map(clock).join(', ') + '.' : '.')
  fm.writeString(pinPath, JSON.stringify(PINS))
}

function ccIdOf(r) {
  if (r.identifier && IDS[r.identifier]) return IDS[r.identifier]
  const m = (r.notes || '').match(ID_RE)
  return m ? m[0] : ''
}

/** Notes sans la ligne technique « ccid:… ». */
const stripId = (notes) => String(notes || '').replace(new RegExp('\\n?' + ID_RE.source + '\\s*', 'g'), '').trim()

/**
 * Relie un rappel à son identifiant Cockpit. Le rappel est enregistré au passage.
 * Si iOS ne donne pas d'identifiant au rappel, on garde l'ancienne méthode (ligne dans les notes).
 */
function setId(r, id) {
  r.save()
  if (r.identifier) {
    IDS[r.identifier] = id
    idsDirty = true
    const tidy = stripId(r.notes)
    if (tidy !== (r.notes || '')) { r.notes = tidy; r.save() }
  } else if (!(r.notes || '').includes(id)) {
    r.notes = (r.notes ? r.notes + '\n' : '') + id
    r.save()
  }
}

/** Migration : les identifiants écrits dans les notes passent dans le fichier, les notes redeviennent propres. */
function migrateIds(reminders) {
  let n = 0
  for (const r of reminders) {
    const m = (r.notes || '').match(ID_RE)
    if (!m || !r.identifier) continue
    if (!IDS[r.identifier]) { IDS[r.identifier] = m[0]; idsDirty = true }
    r.notes = stripId(r.notes)
    r.save()
    n++
  }
  return n
}
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '¦').trim()
/** Un long rappel de l'Inbox (PDF ou page partagés) garde ses lignes : le Cockpit en a besoin pour le ranger. */
const PARA = '\u2029'
function inboxText(r) {
  const t = String(r.title || '')
  const n = String(r.notes || '')
  const all = (t.length + n.length > 400 && n ? t + '\n' + n : t).replace(/\r\n?/g, '\n').replace(/\|/g, '¦').trim()
  return all.length <= 400 || all.indexOf('\n') < 0 ? clean(all) : all.split('\n').map((l) => l.trim()).join(PARA)
}

/** « Haute;r5;alarme » → niveau Rappels, relance en minutes, sonnerie. « muet » (V0.24) : Bark s'en charge, pas d'heure. */
function parsePrio(p) {
  const [name, ...opts] = String(p || '').split(';')
  let follow = 0
  let alarm = false
  let mute = false
  for (const o of opts) {
    if (/^r\d+$/.test(o)) follow = Number(o.slice(1))
    if (o === 'alarme') alarm = true
    if (o === 'muet') mute = true
  }
  return { level: PRIORITY[name] || 0, follow, alarm, mute }
}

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

/** Ancien nom « Cockpit · Courses » → « Courses ». */
const listName = (s) => {
  const t = String(s || '').trim()
  return t.startsWith(LEGACY) ? t.slice(LEGACY.length).trim() : t
}

function knownNames() {
  let saved = []
  try { saved = JSON.parse(Keychain.contains(K_LISTS) ? Keychain.get(K_LISTS) : '[]') } catch (e) { saved = [] }
  return new Set([...DEFAULT_LISTS, ...saved])
}

function rememberNames(names) {
  const set = knownNames()
  let grew = false
  for (const n of names) if (n && !set.has(n)) { set.add(n); grew = true }
  if (grew) Keychain.set(K_LISTS, JSON.stringify([...set].filter((n) => !DEFAULT_LISTS.includes(n))))
}

/** Comparaison tolérante : « inbox », « Inbox 📥 » et « Taches » valent « Inbox » et « Tâches ». */
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase()

async function cockpitLists() {
  const all = await Calendar.forReminders()
  const canon = {}
  for (const n of knownNames()) canon[norm(n)] = n
  const mine = []
  const byTitle = {}
  // Les anciennes listes « Cockpit · Inbox », « Cockpit · Courses »… sont lues comme « Inbox », « Courses ».
  const nameOf = (title) => canon[norm(title)] || canon[norm(listName(title))]
  for (const c of all) {
    const name = nameOf(c.title)
    if (!name) continue
    mine.push(c)
    const exact = canon[norm(c.title)] === name
    if (!byTitle[name] || exact) byTitle[name] = c
  }
  const canonOf = (cal) => nameOf(cal.title) || cal.title
  return { all, mine, byTitle, canon, canonOf, created: [] }
}

async function listNamed(lists, title) {
  if (!lists.byTitle[title]) {
    const c = await Calendar.createForReminders(title)
    lists.byTitle[title] = c
    lists.canon[norm(title)] = title
    lists.mine.push(c)
    lists.created.push(title)
  }
  return lists.byTitle[title]
}

/** Échéance d'un rappel de l'Inbox, ajoutée au texte : « (le 07/12 à 08:30) ». */
function dueText(r) {
  const d = r.dueDate
  if (!d) return ''
  const p = (n) => String(n).padStart(2, '0')
  const day = p(d.getDate()) + '/' + p(d.getMonth() + 1)
  return r.dueDateIncludesTime === false ? ' (le ' + day + ')' : ' (le ' + day + ' à ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ')'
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
    const list = lists.canonOf(r.calendar)
    let id = ccIdOf(r)
    if (list === INBOX) {
      if (!id) {
        id = 'ccin:sc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
        setId(r, id)
      }
      lines.push([list, '0', id, inboxText(r) + dueText(r)].join('|'))
      inbox.push(r)
    } else if (!id) {
      lines.push([list, '0', '', clean(r.title)].join('|'))
    }
  }
  for (const r of done) {
    const id = ccIdOf(r)
    if (!id.startsWith('ccid:')) continue
    lines.push([lists.canonOf(r.calendar), '1', id, clean(r.title)].join('|'))
    Notification.removePending(['cc-' + id, 'cc-' + id + '-r'])
  }
  if (!lines.length) return 0
  await call(cfg, '/box/to-cockpit', 'POST', [HEADER, ...lines].join('\n'))
  for (const r of inbox) {
    r.isCompleted = true
    r.save()
  }
  return lines.length
}

/**
 * Fils continus en attente (V0.23) : un rappel laissé en retard la veille sonne de nouveau aujourd'hui, à la même heure.
 * Il reste en retard, en rouge, tant qu'il n'est pas coché. Seuls les rappels des fils (« ccid:….s3 ») sont concernés.
 */
async function rollThreads(lists) {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  for (const r of await Reminder.allIncomplete(lists.mine)) {
    if (!/\.s\d+$/.test(ccIdOf(r)) || !r.dueDate || r.dueDate.getTime() >= midnight.getTime()) continue
    const d = new Date(midnight.getTime())
    d.setHours(r.dueDate.getHours(), r.dueDate.getMinutes(), 0, 0)
    r.dueDate = d
    r.dueDateIncludesTime = true
    r.save()
  }
}

/** Cockpit → Rappels */
async function pull(cfg, lists) {
  const text = await call(cfg, '/box/to-reminders', 'GET')
  const cursor = ((text.match(/#cursor:(\d+)/) || [])[1]) || '0'
  const lines = text.split('\n')
  const rows = lines.filter((l) => l.startsWith('ccid:'))
  const declared = lines.find((l) => l.startsWith('#lists:'))
  const names = (declared ? declared.slice(7).split('|') : []).concat(rows.map((l) => listName(l.split('|')[1])))
  rememberNames(names.map((n) => n.trim()).filter(Boolean))
  const all = await Calendar.forReminders()
  for (const n of names) {
    if (!n || lists.byTitle[n]) continue
    lists.canon[norm(n)] = n
    const c = all.find((x) => norm(x.title) === norm(n))
    if (c) { lists.byTitle[n] = c; lists.mine.push(c) }
  }
  if (!rows.length) {
    if (Number(cursor) > 0) await call(cfg, '/box/to-reminders/ack?upto=' + cursor, 'POST', '')
    return 0
  }
  const existing = await Reminder.all(lists.mine)
  const byId = {}
  for (const r of existing) {
    const id = ccIdOf(r)
    if (id) byId[id] = r
  }
  let changed = 0
  const planned = []
  for (const row of rows) {
    const [id, rawList, prioRaw, due, doneFlag, ...rest] = row.split('|')
    const list = listName(rawList)
    const title = rest.join('|').trim()
    const done = doneFlag === '1'
    const prio = parsePrio(prioRaw)
    // V0.24 : relance confiée à Bark. Le rappel reste dans la liste, sans heure, pour ne pas sonner deux fois.
    const when = prio.mute ? null : parseDue(due)
    planned.push({ id, title, done, due: when, follow: prio.follow, alarm: prio.alarm })
    let r = byId[id]
    let adopted = false
    if (!r) {
      // Rappel ajouté à la main dans Rappels puis importé dans le Cockpit : on l'adopte.
      r = existing.find((x) => !ccIdOf(x) && lists.canonOf(x.calendar) === list && x.title.trim() === title)
      if (r) {
        setId(r, id)
        byId[id] = r
        adopted = true
      }
    }
    if (!r) {
      if (done) continue
      r = new Reminder()
      r.title = title
      r.calendar = await listNamed(lists, list)
      r.priority = prio.level
      const d = when
      if (d) {
        r.dueDate = d
        r.dueDateIncludesTime = true
      }
      setId(r, id)
      byId[id] = r
      changed++
      continue
    }
    if (done) {
      if (!r.isCompleted || adopted) { r.isCompleted = true; r.save(); changed++ }
      continue
    }
    let dirty = adopted
    // Une carte garde son titre court et son signe
    const card = prio.mute && PINS[id] && SNAP && SNAP.pins && (SNAP.lock || []).find((x) => 'ccid:' + x.i === id)
    const shown = (card && card.c) || title
    if (r.title !== shown) { r.title = shown; dirty = true }
    const p = prio.level
    if (r.priority !== p) { r.priority = p; dirty = true }
    if (lists.canonOf(r.calendar) !== list) { r.calendar = await listNamed(lists, list); dirty = true }
    const d = when
    const before = r.dueDate ? r.dueDate.getTime() : 0
    if (prio.mute && r.dueDate && !PINS[id]) { r.dueDate = null; dirty = true }
    if (d && d.getTime() !== before) {
      r.dueDate = d
      r.dueDateIncludesTime = true
      dirty = true
    }
    if (dirty) { r.save(); changed++ }
  }
  await planNotifications(planned)
  await call(cfg, '/box/to-reminders/ack?upto=' + cursor, 'POST', '')
  return changed
}

/**
 * Le paquet du Cockpit est complet : on aligne les notifications programmées
 * (identifiants « cc-ccid:… ») et la liste des sonneries à créer dans Horloge.
 */
async function planNotifications(items) {
  const now = Date.now()
  const alarms = items.filter((i) => i.alarm && !i.done && i.due).map((i) => ({ id: i.id, due: i.due.toISOString(), title: i.title }))
  Keychain.set(K_ALARMS, JSON.stringify(alarms))
  if (!NOTIFY) return
  const want = {}
  for (const it of items) {
    if (it.done || !it.due) continue
    // Avec les cartes, le son de Rappels est coupé : une alarme sonne par Scriptable
    if ((NOTIFY_AT_DUE || (SNAP && SNAP.pins && it.alarm)) && it.due.getTime() > now) want['cc-' + it.id] = { date: it.due, title: it.title, alarm: it.alarm }
    const again = new Date(it.due.getTime() + it.follow * 60000)
    if (it.follow && again.getTime() > now) want['cc-' + it.id + '-r'] = { date: again, title: 'Relance : ' + it.title, alarm: it.alarm }
  }
  const stale = []
  const keep = {}
  for (const n of await Notification.allPending()) {
    if (!n.identifier || !n.identifier.startsWith('cc-')) continue
    const w = want[n.identifier]
    const at = n.nextTriggerDate ? new Date(n.nextTriggerDate).getTime() : 0
    if (w && Math.abs(at - w.date.getTime()) < 60000 && n.title === w.title) keep[n.identifier] = true
    else stale.push(n.identifier)
  }
  if (stale.length) Notification.removePending(stale)
  for (const id of Object.keys(want)) {
    if (keep[id]) continue
    const w = want[id]
    const n = new Notification()
    n.identifier = id
    n.title = w.title
    n.body = w.alarm ? '⏰ C’est l’heure (Cockpit)' : 'Cockpit'
    n.sound = w.alarm ? 'alert' : 'default'
    n.threadIdentifier = 'cockpit'
    n.openURL = 'x-apple-reminderkit://'
    n.setTriggerDate(w.date)
    await n.schedule()
  }
}

/** Sonneries Horloge à créer dans les 24 h (une seule fois chacune). */
function alarmsToCreate() {
  const read = (k) => { try { return JSON.parse(Keychain.contains(k) ? Keychain.get(k) : '[]') } catch (e) { return [] } }
  const now = Date.now()
  const made = read(K_ALARMS_DONE).filter((k) => new Date(k.split('@')[1]).getTime() > now - 864e5)
  const out = []
  for (const a of read(K_ALARMS)) {
    const t = new Date(a.due).getTime()
    const key = a.id + '@' + a.due
    if (t <= now || t > now + 864e5 || made.includes(key)) continue
    made.push(key)
    const d = new Date(a.due)
    out.push({ heure: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'), libelle: a.title })
  }
  Keychain.set(K_ALARMS_DONE, JSON.stringify(made))
  return out
}

/** Petite empreinte pour ne renvoyer l'agenda que s'il a changé (ou une fois par jour). */
function hashOf(str) {
  let h = 5381
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0
  return String(h >>> 0)
}

// Renvoie { n, status } : status dit toujours où en est l'agenda, pour la fenêtre de fin de synchro.
async function pushCalendar(cfg) {
  if (!CALENDAR) return { n: 0, status: 'Agenda : désactivé (CALENDAR = false en haut du script).' }
  if (typeof CalendarEvent === 'undefined') return { n: 0, status: 'Agenda : indisponible dans cette version de Scriptable.' }
  const denied = { n: 0, status: "Agenda : pas d'accès au Calendrier. Réglages de l'iPhone › Apps › Scriptable › Calendriers › Accès complet, puis relance le script." }
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start.getTime() + 35 * 864e5)
  let all = []
  try { all = await Calendar.forEvents() } catch (e) { return denied }
  if (!all.length) return denied
  const cals = all.filter((c) => !CAL_SKIP.includes(c.title))
  if (!cals.length) return { n: 0, status: 'Agenda : tous tes calendriers sont dans CAL_SKIP, rien à envoyer.' }
  let events = []
  try { events = await CalendarEvent.between(start, end, cals) } catch (e) { return denied }
  const rows = events.slice(0, 250).map((e) => ({
    id: e.identifier, t: String(e.title || '').slice(0, 80), s: e.startDate.toISOString(), e: e.endDate.toISOString(),
    a: e.isAllDay ? 1 : 0, c: e.calendar ? e.calendar.title : '', l: String(e.location || '').split('\n')[0].slice(0, 60),
    // V0.91 : ce qui est écrit dans l'événement (code d'accès, référence), pour que Jarvis le retrouve
    ...(e.notes ? { n: String(e.notes).trim().slice(0, 400) } : {}),
  }))
  const json = JSON.stringify(rows)
  const hash = hashOf(start.toISOString() + json)
  if (Keychain.contains(K_CAL) && Keychain.get(K_CAL) === hash) return { n: 0, status: 'Agenda : inchangé depuis le dernier envoi (' + rows.length + ' événements sur 5 semaines).' }
  await call(cfg, '/box/to-cockpit', 'POST', CAL_HEADER + ' ' + new Date().toISOString() + '\n' + json)
  Keychain.set(K_CAL, hash)
  return { n: rows.length, status: 'Agenda : envoyé (' + rows.length + ' événements sur 5 semaines, ' + cals.length + ' calendrier(s)).' }
}

/** Calendriers où l'on peut écrire (ni abonnements, ni anniversaires, ni jours fériés). */
async function writableCals() {
  let all = []
  try { all = await Calendar.forEvents() } catch (e) { return [] }
  return all.filter((c) => c.allowsContentModifications !== false && !c.isSubscribed && !CAL_SKIP.includes(c.title))
}

function loadEvIds() {
  const path = fm.joinPath(fm.documentsDirectory(), EV_FILE)
  try { return fm.fileExists(path) ? JSON.parse(fm.readString(path)) : {} } catch (e) { return {} }
}
function saveEvIds(map) { fm.writeString(fm.joinPath(fm.documentsDirectory(), EV_FILE), JSON.stringify(map)) }

/** Retrouve un événement déjà créé (iOS ne sait pas le chercher par identifiant : on cherche autour de sa date). */
async function findEvent(iosId, dates, cals) {
  if (!iosId) return null
  const times = dates.filter(Boolean).map((d) => new Date(d).getTime()).filter((t) => !isNaN(t))
  if (!times.length) return null
  const from = new Date(Math.min(...times) - 3 * 864e5)
  const to = new Date(Math.max(...times) + 3 * 864e5)
  let found = []
  try { found = await CalendarEvent.between(from, to, cals) } catch (e) { return null }
  return found.find((e) => e.identifier === iosId) || null
}

/**
 * Cockpit → Calendrier : crée, modifie ou retire les événements capturés par le Cockpit,
 * puis renvoie au Cockpit la liste des calendriers et le résultat de chaque opération.
 */
async function calendarOut(cfg) {
  const res = { saved: 0, removed: 0, errors: [], status: '' }
  if (typeof CalendarEvent === 'undefined') { res.status = ''; return res }
  const cals = await writableCals()
  const data = JSON.parse(await call(cfg, '/box/to-calendar?format=json'))
  const entries = data.entries || []
  let ops = []
  if (entries.length) { try { ops = JSON.parse(entries[entries.length - 1].text) } catch (e) { ops = [] } }
  const map = loadEvIds()
  const done = []
  let fallback = null
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || !op.id) continue
    const known = map[op.id] || (op.ios ? { ios: op.ios, s: op.s } : null)
    try {
      if (op.op === 'remove') {
        const ev = known ? await findEvent(known.ios, [known.s, op.s], await allEventCals()) : null
        if (ev) ev.remove()
        delete map[op.id]
        res.removed++
        done.push({ id: op.id, op: 'remove', ok: 1 })
        continue
      }
      let cal = cals.find((c) => c.identifier === op.calId) || cals.find((c) => c.title === op.cal)
      if (!cal) { if (!fallback) fallback = await Calendar.defaultForEvents(); cal = fallback }
      if (!cal) throw new Error('aucun calendrier modifiable')
      let ev = known ? await findEvent(known.ios, [known.s, op.s], await allEventCals()) : null
      if (known && !ev) throw new Error('introuvable dans Calendrier (supprimé à la main ?)')
      // V0.22 : un événement à toi modifié par Jarvis : seuls le titre, l'heure et le lieu changent
      if (op.k === 1) {
        if (!ev) throw new Error('introuvable dans Calendrier')
        if (op.t) ev.title = String(op.t)
        if (op.s) ev.startDate = new Date(op.s)
        if (op.e) ev.endDate = new Date(op.e)
        ev.isAllDay = op.a === 1
        if (op.l) ev.location = op.l
        ev.save()
        map[op.id] = { ios: ev.identifier, s: op.s }
        res.saved++
        done.push({ id: op.id, op: 'save', ok: 1, ios: ev.identifier })
        continue
      }
      if (!ev) ev = new CalendarEvent()
      ev.title = String(op.t || 'Événement')
      ev.startDate = new Date(op.s)
      ev.endDate = new Date(op.e || op.s)
      ev.isAllDay = op.a === 1
      ev.location = op.l || ''
      ev.notes = op.n || ''
      ev.calendar = cal
      ev.save()
      map[op.id] = { ios: ev.identifier, s: op.s }
      res.saved++
      done.push({ id: op.id, op: 'save', ok: 1, ios: ev.identifier })
    } catch (e) {
      const err = String((e && e.message) || e)
      res.errors.push(String(op.t || op.id) + ' : ' + err)
      done.push({ id: op.id, op: op.op, ok: 0, err })
    }
  }
  saveEvIds(map)
  if (entries.length) await call(cfg, '/box/to-calendar/ack?upto=' + data.cursor, 'POST')
  // Le Cockpit apprend tes calendriers (pour choisir où créer) et ce qui a été fait
  let def = null
  try { def = await Calendar.defaultForEvents() } catch (e) { def = null }
  const list = cals.map((c) => ({ id: c.identifier, t: c.title, c: c.color && c.color.hex ? c.color.hex : undefined, d: def && def.identifier === c.identifier ? 1 : undefined }))
  const calsHash = hashOf(JSON.stringify(list))
  const calsChanged = list.length && !(Keychain.contains(K_CALS) && Keychain.get(K_CALS) === calsHash)
  if (done.length || calsChanged || !Keychain.contains(K_CALS + '.v22')) {
    await call(cfg, '/box/to-cockpit', 'POST', CALS_HEADER + ' ' + new Date().toISOString() + '\n' + JSON.stringify({ v: VERSION, cals: list, done }))
    Keychain.set(K_CALS + '.v22', '1')
    if (list.length) Keychain.set(K_CALS, calsHash)
  }
  const parts = []
  if (res.saved) parts.push(res.saved + ' ajouté(s) ou modifié(s)')
  if (res.removed) parts.push(res.removed + ' retiré(s)')
  if (res.errors.length) parts.push(res.errors.length + ' en erreur (' + res.errors.join(' ; ') + ')')
  res.status = parts.length ? 'Événements du Cockpit : ' + parts.join(', ') + '.' : ''
  return res
}

/** Tous les calendriers d'événements (pour retrouver un événement, même déplacé). */
async function allEventCals() {
  try { return await Calendar.forEvents() } catch (e) { return [] }
}

/** « 48656C6C6F » → base64. `rest` : les octets en trop, repris avec la suite (la base64 va par trois octets). */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function hexTo64(hex, last) {
  const n = last ? hex.length : hex.length - (hex.length % 6)
  const out = []
  for (let i = 0; i < n; i += 6) {
    const h = hex.slice(i, Math.min(i + 6, n))
    const v = parseInt((h + '0000').slice(0, 6), 16)
    out.push(B64[v >> 18] + B64[(v >> 12) & 63] + (h.length > 2 ? B64[(v >> 6) & 63] : '=') + (h.length > 4 ? B64[v & 63] : '='))
  }
  return { text: out.join(''), rest: hex.slice(n) }
}

const newId = () => { let s = ''; while (s.length < 24) s += 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 56)]; return s }

/**
 * Le dossier « Cockpit ». Le Cockpit dit ce qu'il doit contenir ; un fichier que tu as effacé ou déplacé ici n'est pas
 * remis, et rien n'est effacé : ce qui n'est plus dans le Cockpit va dans « Retirés ».
 */
async function folderSync(cfg) {
  if (!FOLDER) return ''
  let ic, root
  try { ic = FileManager.iCloud(); root = ic.joinPath(ic.documentsDirectory(), 'Cockpit') } catch (e) { return 'Dossier : iCloud Drive est coupé pour Scriptable.' }
  const at = (p) => p.split('/').reduce((a, b) => ic.joinPath(a, b), root)
  const mkdir = (p) => { if (!ic.fileExists(p)) ic.createDirectory(p, true) }
  /** Jamais par-dessus un autre fichier : « Billet (2).pdf ». */
  const free = (p) => {
    const m = p.match(/^(.*?)(\.[^./]{1,8})?$/)
    let to = p
    for (let i = 2; ic.fileExists(at(to)); i++) to = m[1] + ' (' + i + ')' + (m[2] || '')
    return to
  }
  const inbox = at(TO_FILE)
  mkdir(inbox)
  const path = fm.joinPath(fm.documentsDirectory(), FOLDER_FILE)
  let mine = {}
  try { mine = fm.fileExists(path) ? JSON.parse(fm.readString(path)) : {} } catch (e) { mine = {} }
  const save = () => fm.writeString(path, JSON.stringify(mine))
  let sent = 0
  let got = 0
  let left = 0
  // Une automatisation est vite coupée par iOS : le reste part au passage suivant
  const until = Date.now() + (config.runsInApp ? 120000 : 15000)
  const errors = []

  // 1. « À ranger » → Cockpit
  for (const raw of ic.listContents(inbox)) {
    const name = raw.replace(/^\.(.+)\.icloud$/, '$1')
    const file = ic.joinPath(inbox, name)
    if (name.startsWith('.') || (ic.fileExists(file) && ic.isDirectory(file))) continue
    if (sent >= 5 || Date.now() > until) { left++; continue }
    try {
      await ic.downloadFileFromiCloud(file)
      const data = ic.read(file).toBase64String().replace(/\s+/g, '')
      const size = (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
      if (!size) continue
      const step = 1800000 // multiple de 4 : chaque morceau se décode seul
      const parts = Math.ceil(data.length / step)
      const id = newId()
      for (let i = 0; i < parts; i++) await call(cfg, '/folder/in?id=' + id + '&name=' + encodeURIComponent(name) + '&size=' + size + '&part=' + i + '&parts=' + parts, 'POST', data.slice(i * step, (i + 1) * step))
      mkdir(at(TO_FILE + '/Envoyés'))
      ic.move(file, at(free(TO_FILE + '/Envoyés/' + name)))
      sent++
    } catch (e) { errors.push(name + ' : ' + String((e && e.message) || e)) }
  }

  // 2. Cockpit → dossier
  const files = JSON.parse(await call(cfg, '/folder')).files || []
  let bytes = 0
  for (const f of files) {
    const old = mine[f.id]
    try {
      if (old) {
        if (old.want === f.path) continue
        // Renommé ou reclassé dans le Cockpit : le fichier suit, s'il est toujours là
        if (ic.fileExists(at(old.path))) {
          const to = free(f.path)
          if (to.includes('/')) mkdir(at(to.split('/').slice(0, -1).join('/')))
          ic.move(at(old.path), at(to))
          mine[f.id] = { want: f.path, path: to }
        } else mine[f.id] = { want: f.path, path: old.path }
        save()
        continue
      }
      if (!f.ready || f.size > 15e6) continue
      if (got >= 15 || Date.now() > until || bytes + f.size > 25e6) { left++; continue }
      // Déjà là (Scriptable réinstallé, qui a oublié sa liste) : repris tel quel, pas de double
      if (ic.fileExists(at(f.path)) && Math.abs((ic.fileSize(at(f.path)) || 0) * 1000 / f.size - 1) < 0.06) {
        mine[f.id] = { want: f.path, path: f.path }
        save()
        continue
      }
      const chunks = []
      let rest = ''
      let n = 0
      while (n < f.size) {
        const hex = await call(cfg, '/folder/' + encodeURIComponent(f.id) + '?at=' + (f.from + n))
        if (!hex.length || !/^[0-9A-F]+$/.test(hex.slice(0, 64))) throw new Error('fichier illisible')
        n += hex.length / 2
        const r = hexTo64(rest + hex, n >= f.size)
        chunks.push(r.text)
        rest = r.rest
      }
      if (n !== f.size) throw new Error('fichier incomplet')
      const to = free(f.path)
      if (to.includes('/')) mkdir(at(to.split('/').slice(0, -1).join('/')))
      ic.write(at(to), Data.fromBase64String(chunks.join('')))
      mine[f.id] = { want: f.path, path: to }
      save()
      bytes += f.size
      got++
    } catch (e) { errors.push(f.path + ' : ' + String((e && e.message) || e)) }
  }
  // Une liste vide (app réinstallée) ne retire rien
  if (files.length) {
    for (const id of Object.keys(mine)) {
      if (files.some((f) => f.id === id)) continue
      try {
        if (ic.fileExists(at(mine[id].path))) { mkdir(at('Retirés')); ic.move(at(mine[id].path), at(free('Retirés/' + mine[id].path.split('/').pop()))) }
        delete mine[id]
        save()
      } catch (e) { errors.push(mine[id].path + ' : ' + String((e && e.message) || e)) }
    }
  }
  const said = []
  if (sent) said.push(sent + ' envoyé(s) au Cockpit')
  if (got) said.push(got + ' rangé(s) dans Fichiers')
  if (left) said.push(left + ' au prochain passage')
  if (errors.length) said.push('en erreur : ' + errors.slice(0, 3).join(' ; '))
  return said.length ? 'Dossier Cockpit : ' + said.join(', ') + '.' : ''
}

async function morningBrief(cfg) {
  const now = new Date()
  const day = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate()
  if (!MORNING || now.getHours() < 5 || now.getHours() >= 11) return false
  if (Keychain.contains(K_MORNING) && Keychain.get(K_MORNING) === day) return false
  const s = SNAP
  if (!s) return false
  if (new Date(s.at).toDateString() !== now.toDateString() && Date.now() - new Date(s.at).getTime() > 36 * 3600e3) return false
  const parts = []
  if (s.next && s.next[0]) parts.push(s.next[0].h + ' ' + s.next[0].t)
  if (s.focus && s.focus.length) parts.push('Focus : ' + s.focus.map((f) => f.t).join(', '))
  if (s.late) parts.push(s.late + ' en retard')
  const n = new Notification()
  n.title = 'Ta journée'
  n.body = parts.join('\n') || 'Rien d’urgent aujourd’hui.'
  n.openURL = 'https://clemarch.github.io/Clem_CommandCenter/'
  n.threadIdentifier = 'cockpit-morning'
  await n.schedule()
  Keychain.set(K_MORNING, day)
  return true
}

async function main() {
  const mode = String(args.shortcutParameter || (args.queryParameters || {}).mode || 'tout').toLowerCase()
  const cfg = await settings(mode === 'reglages')
  if (mode === 'agenda') return agendaOnly(cfg)
  const lists = await cockpitLists()
  migrateIds(await Reminder.all(lists.mine))
  saveIds()
  let sent = 0
  let applied = 0
  if (mode !== 'pull') sent = await push(cfg, lists)
  let events = { status: '' }
  if (mode !== 'push') { try { events = await calendarOut(cfg) } catch (e) { events = { status: 'Événements du Cockpit : erreur (' + String((e && e.message) || e) + ').' } } }
  let agenda = { n: 0, status: '' }
  if (mode !== 'pull') { try { agenda = await pushCalendar(cfg) } catch (e) { agenda = { n: 0, status: 'Agenda : erreur (' + String((e && e.message) || e) + ').' } } }
  if (mode !== 'push') {
    try { SNAP = await snapshot(cfg) } catch (e) { /* pas de résumé : les cartes ne bougent pas */ }
    applied = await pull(cfg, lists)
    await pinCards(lists)
  }
  if (!SNAP || !SNAP.pins) await rollThreads(lists)
  saveIds()
  if (mode !== 'push') { try { await morningBrief(cfg) } catch (e) { /* pas de résumé : rien à dire */ } }
  let folder = ''
  if (mode !== 'push') { try { folder = await folderSync(cfg) } catch (e) { folder = 'Dossier Cockpit : erreur (' + String((e && e.message) || e) + ').' } }
  if (mode === 'alarmes') return alarmsToCreate()
  const open = await Reminder.allIncomplete(lists.mine)
  const count = {}
  for (const r of open) { const n = lists.canonOf(r.calendar); count[n] = (count[n] || 0) + 1 }
  const seen = Object.keys(lists.byTitle).map((n) => n + ' (' + (count[n] || 0) + ')').join(', ')
  let summary = 'Cockpit Sync : ' + sent + ' envoyé(s) au Cockpit, ' + applied + ' rappel(s) mis à jour.' + (events.status ? '\n' + events.status : '') + (agenda.status ? '\n' + agenda.status : '') + (folder ? '\n' + folder : '') + (pinStatus ? '\n' + pinStatus : '') + '\nListes suivies (rappels non cochés) : ' + (seen || 'aucune') + '\nScript ' + VERSION
  if (lists.created.length) summary += '\nListe(s) créée(s) car introuvable(s) : ' + lists.created.join(', ') + '. Si tu en avais une au nom proche, renomme-la exactement ainsi.'
  if (config.runsInApp) {
    const a = new Alert()
    a.title = 'Synchro faite ✓'
    a.message = summary
    a.addAction('OK')
    await a.present()
  }
  return summary
}

/** Bouton « Ajouter maintenant » du Cockpit : seulement les événements, puis l'agenda à jour. */
async function agendaOnly(cfg) {
  const ev = await calendarOut(cfg)
  // L'agenda repart tout de suite : le Cockpit voit l'événement dans ton calendrier
  try { Keychain.set(K_CAL, '') } catch (e) { /* rien */ }
  const agenda = await pushCalendar(cfg)
  const ok = ev.saved + ev.removed
  const msg = (ev.status || 'Aucun événement en attente.') + (agenda.status ? '\n' + agenda.status : '') + '\nScript ' + VERSION
  if (config.runsInApp) {
    const a = new Alert()
    a.title = ev.errors.length ? 'Calendrier : à vérifier' : ok ? 'Ajouté au Calendrier ✓' : 'Calendrier à jour'
    a.message = msg + '\n\nReviens au Cockpit avec « ◀ » en haut à gauche.'
    a.addAction('OK')
    await a.present()
  }
  return msg
}

try {
  Script.setShortcutOutput(await main())
} catch (e) {
  try { saveIds() } catch (e2) { /* rien */ }
  const n = new Notification()
  n.title = 'Cockpit Sync : échec'
  n.body = String((e && e.message) || e)
  await n.schedule()
  Script.setShortcutOutput(n.body)
}
Script.complete()
