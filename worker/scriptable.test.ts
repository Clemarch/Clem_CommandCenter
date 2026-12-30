import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'

/** Exécute scriptable/Cockpit Sync.js dans un faux Scriptable branché sur le vrai Worker. */
const SCRIPT = readFileSync(new URL('../scriptable/Cockpit Sync.js', import.meta.url), 'utf8')

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let a: unknown[] = []
      const s = {
        bind(...x: unknown[]) { a = x; return s },
        async run() { const r = sql.prepare(q).run(...(a as never[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } },
        async all() { return { results: sql.prepare(q).all(...(a as never[])) } },
        async first() { return sql.prepare(q).get(...(a as never[])) ?? null },
      }
      return s
    },
  }
}

interface Cal { title: string; identifier?: string; color?: { hex: string }; allowsContentModifications?: boolean }
interface Rem { identifier?: string; title: string; notes?: string; calendar: Cal; priority: number; dueDate?: Date; dueDateIncludesTime?: boolean; isCompleted: boolean; completionDate?: Date; alarms: Date[]; save(): void; addAlarm(a: Date): void }

let env: { TOKEN: string; DB: ReturnType<typeof fakeD1> }
let cals: Cal[]
let store: Rem[]
let keychain: Record<string, string>
let notes: string[]
let pending: Array<{ identifier: string; title: string; sound: string; nextTriggerDate: Date }>
let files: Record<string, string>
type Ev = { identifier: string; title: string; startDate: Date; endDate: Date; isAllDay: boolean; calendar: Cal; location?: string; notes?: string }
let events: Ev[] | null
/** iCloud Drive › Scriptable : chemin → contenu en base64, `null` pour un dossier. */
let cloud: Record<string, string | null>
let evCals: Cal[]
let seq = 0
const ids = (): Record<string, string> => JSON.parse(files['/docs/cockpit-ids.json'] ?? '{}')
/** Rappel relié à un identifiant Cockpit (fichier d'identifiants, ou ancienne ligne dans les notes). */
const byCc = (id: string) => store.find((r) => ids()[r.identifier ?? ''] === id || r.notes?.includes(id))
const norm = (t: string) => t.replace(/[^\p{L}]+/gu, '').toLowerCase()

function makeReminder(init: Partial<Rem> & { title: string; calendar: Cal }): Rem {
  const r: Rem = {
    priority: 0, isCompleted: false, alarms: [], ...init,
    save() { if (!r.identifier) r.identifier = `R${++seq}`; if (r.isCompleted && !r.completionDate) r.completionDate = new Date(); if (!store.includes(r)) store.push(r) },
    addAlarm(a: Date) { r.alarms.push(a) },
  }
  return r
}

async function run(param?: string) {
  let output: unknown
  const ctx = {
    args: { shortcutParameter: param, queryParameters: {} },
    config: { runsInApp: false },
    Keychain: { contains: (k: string) => k in keychain, get: (k: string) => keychain[k], set: (k: string, v: string) => { keychain[k] = v } },
    Alert: class {},
    Data: { fromBase64String: (s: string) => ({ toBase64String: () => s }) },
    FileManager: { iCloud: () => ({
      documentsDirectory: () => '/cloud',
      joinPath: (a: string, b: string) => `${a}/${b}`,
      fileExists: (f: string) => f in cloud,
      isDirectory: (f: string) => cloud[f] === null,
      createDirectory: (f: string) => { const p = f.split('/'); for (let i = 3; i <= p.length; i++) cloud[p.slice(0, i).join('/')] = null },
      listContents: (f: string) => Object.keys(cloud).filter((x) => x.startsWith(`${f}/`) && !x.slice(f.length + 1).includes('/')).map((x) => x.slice(f.length + 1)),
      downloadFileFromiCloud: async () => {},
      fileSize: (f: string) => Math.round((cloud[f] ?? '').length * 0.75 / 1000),
      read: (f: string) => ({ toBase64String: () => cloud[f] }),
      write: (f: string, d: { toBase64String(): string }) => { if (cloud[f.split('/').slice(0, -1).join('/')] !== null) throw new Error('dossier absent'); cloud[f] = d.toBase64String() },
      move: (a: string, b: string) => { if (cloud[b.split('/').slice(0, -1).join('/')] !== null) throw new Error('dossier absent'); cloud[b] = cloud[a]; delete cloud[a] },
    }), local: () => ({
      documentsDirectory: () => '/docs',
      joinPath: (a: string, b: string) => `${a}/${b}`,
      fileExists: (f: string) => f in files,
      readString: (f: string) => files[f],
      writeString: (f: string, v: string) => { files[f] = v },
    }) },
    Notification: class {
      identifier = ''; title = ''; body = ''; sound = ''; threadIdentifier = ''; openURL = ''; nextTriggerDate?: Date
      setTriggerDate(d: Date) { this.nextTriggerDate = d }
      async schedule() { if (this.nextTriggerDate) pending.push(this as never); else notes.push(this.body) }
      static async allPending() { return [...pending] }
      static removePending(ids: string[]) { pending = pending.filter((n) => !ids.includes(n.identifier)) }
    },
    Script: { setShortcutOutput: (v: unknown) => { output = v }, complete: () => {} },
    ...(events ? { CalendarEvent: class {
      identifier = ''; title = ''; startDate = new Date(); endDate = new Date(); isAllDay = false; calendar: Cal = { title: '' }; location = ''; notes = ''
      save() { if (!this.identifier) { this.identifier = `EV${++seq}`; events!.push(this) } }
      remove() { events = events!.filter((e) => e !== this) }
      static async between(a: Date, b: Date, cs: Cal[]) { return events!.filter((e) => cs.includes(e.calendar) && e.endDate > a && e.startDate < b) }
    } } : {}),
    Calendar: {
      forEvents: async () => [...new Set([...evCals, ...(events ?? []).map((e) => e.calendar)])],
      defaultForEvents: async () => evCals[0] ?? null,
      forReminders: async () => [...cals],
      createForReminders: async (t: string) => { const c = { title: t }; cals.push(c); return c },
    },
    Reminder: Object.assign(function Reminder(this: Rem) { return makeReminder({ title: '', calendar: { title: '' } }) }, {
      all: async (cs: Cal[]) => store.filter((r) => cs.includes(r.calendar)),
      allIncomplete: async (cs: Cal[]) => store.filter((r) => cs.includes(r.calendar) && !r.isCompleted),
      completedBetween: async (a: Date, b: Date, cs: Cal[]) => store.filter((r) => cs.includes(r.calendar) && r.isCompleted && r.completionDate && r.completionDate >= a && r.completionDate <= b),
    }),
    Request: class {
      method = 'GET'; headers = {}; body?: string; response?: { statusCode: number }
      constructor(public url: string) {}
      async loadString() {
        const res: Response = await handle(new Request(this.url, { method: this.method, body: this.method === 'GET' ? undefined : this.body ?? '' }), env)
        this.response = { statusCode: res.status }
        return res.text()
      }
    },
    Date, Math, Number, String, encodeURIComponent, console,
  }
  await vm.runInNewContext(`(async () => {\n${SCRIPT}\n})()`, ctx)
  return output as string
}

const box = (path: string, init: RequestInit = {}) => handle(new Request('https://box.test' + path, { ...init, headers: { Authorization: 'Bearer k' } }), env) as Promise<Response>

beforeEach(() => {
  env = { TOKEN: 'k', DB: fakeD1() }
  cals = [{ title: 'Courses perso' }, { title: 'Courses' }]
  store = []
  keychain = { 'cockpit.mailbox.url': 'https://box.test', 'cockpit.mailbox.key': 'k' }
  notes = []
  pending = []
  files = {}
  cloud = {}
  events = null
  evCals = []
})

describe('Scriptable « Cockpit Sync »', () => {
  it('envoie les captures de l’Inbox et les ajouts manuels, puis coche l’Inbox ; ignore les listes hors Cockpit', async () => {
    const out1 = await run()
    expect(cals.map((c) => c.title)).toContain('Inbox')
    const inbox = cals.find((c) => c.title === 'Inbox')!
    store.push(makeReminder({ title: 'Rappeler Paul', calendar: inbox }))
    store.push(makeReminder({ title: 'Beurre', calendar: cals[1] }))
    store.push(makeReminder({ title: 'Perso', calendar: cals[0] }))
    const out = await run('push')
    expect(out1).toContain('0 envoyé')
    expect(out).toContain('2 envoyé')
    const text = await (await box('/box/to-cockpit')).text()
    expect(text).toMatch(/Inbox\|0\|ccin:sc[a-z0-9]+\|Rappeler Paul/)
    expect(text).toContain('Courses|0||Beurre')
    expect(text).not.toContain('Perso')
    expect(store.find((r) => r.title === 'Rappeler Paul')!.isCompleted).toBe(true)
  })

  it('crée, met à jour, coche et adopte les rappels envoyés par le Cockpit, puis acquitte', async () => {
    store.push(makeReminder({ title: 'Lait', calendar: cals[1] })) // ajouté à la main, déjà importé dans le Cockpit
    await box('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS x\n#lists:Inbox|Tâches|Courses\nccid:t1|Tâches|Haute|2026-12-07 09:00|0|Déclarer les impôts\nccid:l1|Courses|Aucune||0|Lait' })
    expect(await run('pull')).toContain('2 rappel')
    const t = byCc('ccid:t1')!
    expect(t.calendar.title).toBe('Tâches')
    expect(t.priority).toBe(1)
    expect(t.dueDate!.getHours()).toBe(9)
    expect(t.notes ?? '').not.toContain('ccid') // identifiant rangé à part, notes propres
    expect(pending).toEqual([]) // l'heure d'échéance est notifiée par Rappels lui-même
    expect(store.filter((r) => r.title === 'Lait')).toHaveLength(1)
    expect(byCc('ccid:l1')!.title).toBe('Lait')
    expect((await (await box('/box/to-reminders?format=json')).json()).entries).toHaveLength(0)

    await box('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS y\nccid:t1|Tâches|Haute|2026-12-07 09:00|1|Déclarer les impôts' })
    await run('pull')
    expect(t.isCompleted).toBe(true)
    expect(store.filter((r) => r.title === 'Déclarer les impôts')).toHaveLength(1)

    // Le cochage fait côté Rappels repart vers le Cockpit avec son ccid.
    await run('push')
    expect(await (await box('/box/to-cockpit')).text()).toContain('Tâches|1|ccid:t1|Déclarer les impôts')
  })

  it('fil continu : resonne chaque jour tant qu’il attend ; coché, il repart avec un nouveau rappel', async () => {
    const day = (n: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d }
    const p = (n: number) => String(n).padStart(2, '0')
    const f = (d: Date) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`
    await box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS f\nccid:f1.s0|Tâches|Moyenne|${f(day(-2, 16))}|0|Trier les photos\nccid:t1|Tâches|Haute|${f(day(-2, 9))}|0|Impôts` })
    await run()
    const s0 = byCc('ccid:f1.s0')!
    expect(s0.dueDate!.getTime()).toBe(day(0, 16).getTime())
    expect(byCc('ccid:t1')!.dueDate!.getTime()).toBe(day(-2, 9).getTime()) // une tâche garde sa date
    s0.isCompleted = true
    s0.completionDate = new Date()
    await box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS g\nccid:f1.s1|Tâches|Moyenne|${f(day(3, 16))}|0|Trier les photos\nccid:f1.s0|Tâches|Moyenne||1|Trier les photos` })
    await run()
    expect(await (await box('/box/to-cockpit')).text()).toContain('Tâches|1|ccid:f1.s0|')
    expect(byCc('ccid:f1.s1')!.isCompleted).toBeFalsy()
    expect(byCc('ccid:f1.s1')!.dueDate!.getTime()).toBe(day(3, 16).getTime())
    expect(s0.isCompleted).toBe(true)
  })

  it('accepte l’ancien préfixe « Cockpit · » et apprend les nouvelles listes (#lists:)', async () => {
    const brico = { title: 'Bricolage' }
    cals.push(brico)
    store.push(makeReminder({ title: 'Vis', calendar: brico }))
    expect(await run('push')).toContain('0 envoyé') // liste encore inconnue : ignorée
    await box('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS z\n#lists:Inbox|Tâches|Bricolage\nccid:t9|Cockpit · Tâches|Aucune||0|Ancien format' })
    await run('pull')
    expect(byCc('ccid:t9')!.calendar.title).toBe('Tâches')
    expect(cals.some((c) => c.title.startsWith('Cockpit'))).toBe(false)
    expect(JSON.parse(keychain['cockpit.lists'])).toContain('Bricolage')
    expect(await run('push')).toContain('1 envoyé')
    expect(await (await box('/box/to-cockpit')).text()).toContain('Bricolage|0||Vis')
  })

  it('reconnaît une liste au nom proche (« inbox 📥 »), envoie l’échéance et liste ce qu’il suit', async () => {
    const inbox = { title: ' inbox 📥' }
    cals.push(inbox)
    store.push(makeReminder({ title: 'Mettre mes gants', calendar: inbox, dueDate: new Date(2026, 11, 7, 8, 30), dueDateIncludesTime: true }))
    const out = await run('push')
    expect(out).toContain('1 envoyé')
    expect(out).toContain('Listes suivies')
    expect(out).toContain('Inbox (0)')
    expect(cals.filter((c) => norm(c.title) === 'inbox')).toHaveLength(1)
    expect(await (await box('/box/to-cockpit')).text()).toMatch(/\nInbox\|0\|ccin:sc[a-z0-9]+\|Mettre mes gants \(le 07\/12 à 08:30\)/)
  })

  it('un long rappel de l’Inbox (PDF partagé) garde ses lignes ; un court reste sur une ligne', async () => {
    const inbox = { title: 'Inbox' }
    cals.push(inbox)
    const pdf = 'EUROPE — LA SUITE\nTurquie · Finlande\n' + 'LUNDI 7 DÉCEMBRE — barque | snorkeling\n'.repeat(12)
    store.push(makeReminder({ title: pdf, calendar: inbox }))
    store.push(makeReminder({ title: 'Appeler\nPaul', calendar: inbox }))
    await run('push')
    const text = await (await box('/box/to-cockpit')).text()
    const long = text.split('\n').find((l) => l.includes('EUROPE'))!
    expect(long).toContain('EUROPE — LA SUITE\u2029Turquie · Finlande\u2029LUNDI 7 DÉCEMBRE — barque ¦ snorkeling')
    expect(text).toMatch(/\|Appeler Paul(\n|$)/)
    const { parseImportPacket } = await import('../src/bridge/remindersBridge')
    const item = parseImportPacket(text.split('\n').filter((l) => !l.startsWith('#cursor')).join('\n')).items.find((i) => i.title.startsWith('EUROPE'))!
    expect(item.title.split('\n').slice(0, 3)).toEqual(['EUROPE — LA SUITE', 'Turquie · Finlande', 'LUNDI 7 DÉCEMBRE — barque ¦ snorkeling'])
  })
  it('V0.24 : une relance confiée à Bark reste dans la liste, sans heure ; elle la retrouve si Bark est coupé', async () => {
    const send = (prio: string) => box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS a\nccid:b1|Tâches|${prio}|2099-12-07 09:00|0|Visa` })
    await send('Basse'); await run()
    expect(byCc('ccid:b1')!.dueDate).toBeTruthy()
    await send('Basse;muet'); await run()
    expect(byCc('ccid:b1')).toMatchObject({ title: 'Visa', dueDate: null, isCompleted: false })
    expect(pending).toHaveLength(0)
    await send('Basse'); await run()
    expect(byCc('ccid:b1')!.dueDate).toBeTruthy()
  })

  it('programme notification, relance et sonnerie ; renvoie les alarmes Horloge des 24 h', async () => {
    const soon = new Date(Date.now() + 3 * 3600e3)
    const p = (n: number) => String(n).padStart(2, '0')
    const due = `${soon.getFullYear()}-${p(soon.getMonth() + 1)}-${p(soon.getDate())} ${p(soon.getHours())}:${p(soon.getMinutes())}`
    await box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS a\nccid:l1|Tâches|Aucune;r5;alarme|${due}|0|Gants` })
    const out = (await run('alarmes')) as unknown as Array<{ heure: string; libelle: string }>
    expect(out).toEqual([{ heure: `${p(soon.getHours())}:${p(soon.getMinutes())}`, libelle: 'Gants' }])
    expect(pending.map((n) => [n.identifier, n.sound, n.title])).toEqual([['cc-ccid:l1-r', 'alert', 'Relance : Gants']])
    expect(await run('alarmes')).toEqual([]) // une seule fois
    await box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS b\nccid:l1|Tâches|Aucune|${due}|1|Gants` })
    await run('pull')
    expect(pending).toHaveLength(0)
  })

  it('range les anciens identifiants des notes à part et lit la liste « Cockpit · Inbox » comme l’Inbox', async () => {
    const taches = { title: 'Tâches' }
    const old = { title: 'Cockpit · Inbox' }
    cals.push(taches, old)
    const r = makeReminder({ title: 'Gants', calendar: taches, notes: 'perso\nccid:t5' })
    r.save()
    store.push(makeReminder({ title: 'Jarvis ajoute du pain aux courses', calendar: old }))
    const out = await run('push')
    expect(r.notes).toBe('perso')
    expect(ids()[r.identifier!]).toBe('ccid:t5')
    expect(out).toContain('1 envoyé')
    expect(await (await box('/box/to-cockpit')).text()).toMatch(/\nInbox\|0\|ccin:sc[a-z0-9]+\|Jarvis ajoute du pain aux courses/)
    // Le Cockpit renvoie la tâche : pas de doublon, le rappel existant est mis à jour
    await box('/box/to-reminders?replace=1', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS q\nccid:t5|Tâches|Aucune||0|Mettre les gants' })
    await run('pull')
    expect(store.filter((x) => x.calendar === taches)).toHaveLength(1)
    expect(r.title).toBe('Mettre les gants')
  })

  it('envoie l’agenda des 5 semaines (sans les anniversaires), une seule fois tant qu’il ne change pas', async () => {
    const work = { title: 'Travail' }
    const bday = { title: 'Anniversaires' }
    const t0 = new Date(); t0.setHours(14, 0, 0, 0)
    events = [
      { identifier: 'E1', title: 'Réunion équipe', startDate: t0, endDate: new Date(t0.getTime() + 3600_000), isAllDay: false, calendar: work, location: 'Salle 3\n2e étage' },
      { identifier: 'E2', title: 'Anniv Paul', startDate: t0, endDate: t0, isAllDay: true, calendar: bday },
    ]
    const out = await run('push')
    expect(out).toContain('Agenda : envoyé (1 événements')
    expect(out).toContain('Script V0.96')
    const { entries } = await (await box('/box/to-cockpit?format=json')).json() as { entries: Array<{ text: string }> }
    const cal = entries.find((e) => e.text.startsWith('COCKPIT-CAL/1'))!
    const rows = JSON.parse(cal.text.slice(cal.text.indexOf('\n') + 1))
    expect(rows).toEqual([{ id: 'E1', t: 'Réunion équipe', s: t0.toISOString(), e: new Date(t0.getTime() + 3600_000).toISOString(), a: 0, c: 'Travail', l: 'Salle 3' }])
    expect(await run('push')).toContain('Agenda : inchangé')
    // Accès refusé : aucun calendrier visible, la fenêtre explique quoi faire
    const keep = events
    events = []
    expect(await run('push')).toContain("pas d'accès au Calendrier")
    events = keep
    // Sans accès au calendrier (API absente) : rien ne casse
    events = null
    expect(await run('push')).toContain('Cockpit Sync')
  })

  it('crée, déplace et retire les événements capturés par le Cockpit, et lui renvoie les calendriers', async () => {
    const perso = { title: 'Perso', identifier: 'C1', color: { hex: '1BADF8' } }
    const nous = { title: 'Nous deux', identifier: 'C2' }
    const feries = { title: 'Jours fériés', identifier: 'C3', allowsContentModifications: false }
    evCals = [perso, nous, feries]
    events = []
    const s0 = new Date(Date.now() + 5 * 864e5); s0.setHours(10, 35, 0, 0)
    const e0 = new Date(s0.getTime() + 12 * 3600e3)
    const op = { id: 'ccev:a1', op: 'save', t: 'Vol Paris → Helsinki', s: s0.toISOString(), e: e0.toISOString(), a: 0, l: 'CDG T2E', n: 'Réf. XYZ', cal: 'Perso', calId: 'C1' }
    await box('/box/to-calendar?replace=1', { method: 'POST', body: JSON.stringify([op]) })
    const out = await run('agenda')
    expect(out).toContain('1 ajouté(s)')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ title: 'Vol Paris → Helsinki', location: 'CDG T2E', notes: 'Réf. XYZ', calendar: perso, isAllDay: false })
    expect((await (await box('/box/to-calendar?format=json')).json()).entries).toHaveLength(0)
    const back = (await (await box('/box/to-cockpit?format=json')).json() as { entries: Array<{ text: string }> }).entries
    const cals = back.find((e) => e.text.startsWith('COCKPIT-CALS/1'))!
    const data = JSON.parse(cals.text.slice(cals.text.indexOf('\n') + 1))
    expect(data.cals.map((c: { t: string }) => c.t)).toEqual(['Perso', 'Nous deux']) // pas les jours fériés
    expect(data.cals[0]).toMatchObject({ id: 'C1', c: '1BADF8', d: 1 })
    expect(data.done).toEqual([{ id: 'ccev:a1', op: 'save', ok: 1, ios: events[0].identifier }])
    expect(back.some((e) => e.text.startsWith('COCKPIT-CAL/1'))).toBe(true) // l'agenda repart aussitôt
    // Changement de calendrier et d'heure : le même événement est modifié, pas recréé
    const s1 = new Date(s0.getTime() + 3600e3)
    await box('/box/to-calendar?replace=1', { method: 'POST', body: JSON.stringify([{ ...op, s: s1.toISOString(), cal: 'Nous deux', calId: 'C2' }]) })
    await run('pull')
    expect(events).toHaveLength(1)
    expect(events[0].calendar).toBe(nous)
    expect(events[0].startDate.getTime()).toBe(s1.getTime())
    // Retiré dans le Cockpit : effacé du Calendrier
    await box('/box/to-calendar?replace=1', { method: 'POST', body: JSON.stringify([{ id: 'ccev:a1', op: 'remove', s: s1.toISOString() }]) })
    expect(await run('agenda')).toContain('1 retiré(s)')
    expect(events).toHaveLength(0)
    // Un événement effacé à la main dans Calendrier n'est pas recréé : le Cockpit est prévenu
    await box('/box/to-calendar?replace=1', { method: 'POST', body: JSON.stringify([{ ...op, id: 'ccev:b2', ios: 'EV999' }]) })
    expect(await run('agenda')).toContain('introuvable')
    expect(events).toHaveLength(0)
  })

  it('V0.22 : un événement à toi modifié par Jarvis garde ses notes et son calendrier ; la version part au Cockpit', async () => {
    const perso = { title: 'Perso', identifier: 'C1' }
    const nous = { title: 'Nous deux', identifier: 'C2' }
    evCals = [perso, nous]
    events = []
    await run('agenda') // crée un événement à la main, comme dans Calendrier
    const s0 = new Date(Date.now() + 2 * 864e5); s0.setHours(14, 0, 0, 0)
    const ev = { identifier: 'MINE1', title: 'Dentiste', startDate: s0, endDate: new Date(s0.getTime() + 3600e3), isAllDay: false, calendar: nous, location: 'Rue X', notes: 'Apporter la radio', save() {}, remove() {} }
    events.push(ev as never)
    const s1 = new Date(s0.getTime() + 2 * 3600e3)
    await box('/box/to-calendar?replace=1', { method: 'POST', body: JSON.stringify([{ id: 'ccext:MINE1', op: 'save', k: 1, t: 'Dentiste', s: s1.toISOString(), e: new Date(s1.getTime() + 3600e3).toISOString(), a: 0, cal: 'Nous deux', ios: 'MINE1' }]) })
    expect(await run('agenda')).toContain('1 ajouté(s) ou modifié(s)')
    expect(ev).toMatchObject({ notes: 'Apporter la radio', calendar: nous, location: 'Rue X' })
    expect(ev.startDate.getTime()).toBe(s1.getTime())
    const back = (await (await box('/box/to-cockpit?format=json')).json() as { entries: Array<{ text: string }> }).entries
    const cals = back.filter((e) => e.text.startsWith('COCKPIT-CALS/1')).at(-1)!
    expect(JSON.parse(cals.text.slice(cals.text.indexOf('\n') + 1)).v).toBe('V0.96')
  })

  it('briefing du matin : une notification par jour à partir du résumé du Cockpit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 7, 7, 30))
    await box('/box/widget?replace=1', { method: 'POST', body: JSON.stringify({ at: new Date(2026, 11, 7, 7).toISOString(), focus: [{ t: 'Impôts' }], next: [{ h: '08:30', t: 'Gants' }], late: 1, inbox: 0, alerts: [], streaks: [] }) })
    await run('pull')
    expect(notes).toEqual(['08:30 Gants\nFocus : Impôts\n1 en retard'])
    await run('pull')
    expect(notes).toHaveLength(1)
    vi.setSystemTime(new Date(2026, 11, 7, 14))
    keychain['cockpit.morning.day'] = 'x'
    await run('pull')
    expect(notes).toHaveLength(1)
    vi.useRealTimers()
  })

  it('clé fausse : notification d’erreur lisible, rien n’est coché', async () => {
    keychain['cockpit.mailbox.key'] = 'faux'
    const inbox = { title: 'Inbox' }
    cals.push(inbox)
    store.push(makeReminder({ title: 'Idée', calendar: inbox }))
    await run()
    expect(notes[0]).toContain('Clé refusée')
    expect(store[0].isCompleted).toBe(false)
  })
})

describe('V0.93 : cartes Rappels sur l’écran verrouillé', () => {
  const D = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m)
  const send = async (lock: object[], pins: number | undefined = 3) => {
    await box('/box/widget?replace=1', { method: 'POST', body: JSON.stringify({ at: D(28, 9).toISOString(), focus: [], next: [], late: 0, inbox: 0, alerts: [], streaks: [], lock, pins }) })
  }
  const rows = (ids: string[], opt = 'Haute;muet') => box('/box/to-reminders?replace=1', { method: 'POST', body: `COCKPIT/1 TO_REMINDERS x\n${ids.map((i) => `ccid:${i}|Tâches|${opt}|2026-12-28 09:00|0|Tâche ${i}`).join('\n')}` })
  const due = (id: string) => byCc(`ccid:${id}`)!.dueDate?.getTime()
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(D(28, 13)) })
  afterEach(() => vi.useRealTimers())

  it('les 3 plus urgentes reçoivent une heure, la première en dernier ; chaque carte revient après 4 heures', async () => {
    await rows(['a', 'b', 'c', 'd', 'soir'])
    const lock = [{ t: 'A', i: 'a', c: 'Court A' }, { t: 'B', i: 'b' }, { t: 'C', i: 'c' }, { t: 'D', i: 'd', d: D(28, 0).toISOString() }, { t: 'Soir', i: 'soir', f: D(28, 14).toISOString() }]
    await send(lock)
    await run()
    expect([due('d'), due('a'), due('b'), due('c'), due('soir')]).toEqual([D(28, 13, 4).getTime(), D(28, 13, 3).getTime(), D(28, 13, 2).getTime(), undefined, D(28, 14).getTime()])
    expect([byCc('ccid:a')!.title, byCc('ccid:b')!.title]).toEqual(['Court A', 'Tâche b'])
    // Un nouveau paquet et un nouveau passage ne font pas revenir une carte récente
    vi.setSystemTime(D(28, 13, 30)); await rows(['a', 'b', 'c', 'd', 'soir']); await run()
    expect(due('d')).toBe(D(28, 13, 4).getTime())
    // Cochée : la suivante prend sa place
    byCc('ccid:d')!.isCompleted = true
    await run()
    expect(due('c')).toBe(D(28, 13, 32).getTime())
    expect(due('a')).toBe(D(28, 13, 3).getTime())
    // Quatre heures après : les anciennes reviennent, la récente attend
    vi.setSystemTime(D(28, 17, 30)); await run()
    expect([due('a'), due('b'), due('c')]).toEqual([D(28, 17, 33).getTime(), D(28, 17, 32).getTime(), D(28, 13, 32).getTime()])
    // Prévue à 14 h, pas parmi les 3 plus urgentes : elle garde sa carte, sans revenir
    vi.setSystemTime(D(28, 18, 30)); await run()
    expect([due('soir'), due('c')]).toEqual([D(28, 14).getTime(), D(28, 18, 32).getTime()])
    // Une place se libère : elle revient aussi ; ce qui est reporté dans Rappels attend son heure
    byCc('ccid:b')!.dueDate = D(28, 21)
    vi.setSystemTime(D(28, 20)); const out = await run()
    expect([due('a'), due('c'), due('soir'), due('b')]).toEqual([D(28, 17, 33).getTime(), D(28, 18, 32).getTime(), D(28, 20, 2).getTime(), D(28, 21).getTime()])
    expect(out).toContain('Cartes : 4, à')
  })

  it('le lendemain, les cartes reviennent à 7 h ; un report fait dans Rappels est respecté', async () => {
    await rows(['a']); await send([{ t: 'A', i: 'a' }]); await run()
    byCc('ccid:a')!.dueDate = D(28, 16)
    vi.setSystemTime(D(28, 15)); await run()
    expect(due('a')).toBe(D(28, 16).getTime())
    vi.setSystemTime(D(29, 0, 30)); await run()
    expect(due('a')).toBe(D(29, 7).getTime())
  })

  it('cartes coupées : l’heure est retirée, sauf celle que le Cockpit vient de donner ; une alarme sonne par Scriptable', async () => {
    await rows(['a', 'b']); await send([{ t: 'A', i: 'a' }, { t: 'B', i: 'b' }])
    await box('/box/to-reminders', { method: 'POST', body: 'COCKPIT/1 TO_REMINDERS y\nccid:al|Tâches|Haute;alarme|2026-12-28 17:00|0|Train' })
    await run()
    expect(due('al')).toBe(D(28, 17).getTime())
    expect(pending.find((n) => n.identifier === 'cc-ccid:al')?.sound).toBe('alert')
    await send([], undefined); await rows(['a'], 'Haute'); await run()
    expect(due('a')).toBe(D(28, 9).getTime())
    expect(due('b')).toBeFalsy()
  })
})

describe('scripts Scriptable : version visible en haut', () => {
  it('chaque script annonce sa version juste après l’en-tête, et Cockpit Sync affiche la même', () => {
    for (const name of ['Cockpit Sync', 'Cockpit Focus', 'Cockpit Widget', 'Cockpit Ici']) {
      const lines = readFileSync(new URL(`../scriptable/${name}.js`, import.meta.url), 'utf8').split('\n')
      expect(lines[3]).toMatch(new RegExp(`^// ===== ${name.toUpperCase()} — VERSION V\\d+\\.\\d+ \\(\\d{2}/\\d{2}/\\d{4}\\) =====$`))
    }
    const sync = readFileSync(new URL('../scriptable/Cockpit Sync.js', import.meta.url), 'utf8')
    expect(sync.split('\n')[3]).toContain(`VERSION ${sync.match(/const VERSION = '(V[\d.]+)'/)![1]} `)
  })
})

describe('V0.74 : le dossier « Cockpit » de Fichiers', () => {
  const ROOT = '/cloud/Cockpit'
  const bytes = (n: number, k = 251) => Uint8Array.from({ length: n }, (_, i) => (i * 7) % k)
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
  /** Une copie telle que l'app l'envoie : fiche, puis contenu, en morceaux. */
  const media = async (id: string, content: Uint8Array) => {
    const head = new TextEncoder().encode(JSON.stringify({ id, name: 'é.pdf' }))
    const all = new Uint8Array(4 + head.length + content.length)
    new DataView(all.buffer).setUint32(0, head.length)
    all.set(head, 4)
    all.set(content, 4 + head.length)
    const parts = Math.ceil(all.length / 1_400_000)
    for (let p = 0; p < parts; p++) expect((await box(`/backup/media?id=${id}&part=${p}&parts=${parts}`, { method: 'POST', body: all.slice(p * 1_400_000, (p + 1) * 1_400_000) })).status).toBe(200)
  }
  const want = (files: Array<{ id: string; path: string }>) => box('/folder', { method: 'POST', body: JSON.stringify({ files }) })
  const seen = () => Object.keys(cloud).filter((k) => cloud[k] !== null).map((k) => k.slice(ROOT.length + 1)).sort()

  it('range les documents à l’octet près, une seule fois, et suit un renommage', async () => {
    const big = bytes(3_000_001)
    const small = bytes(1000)
    await media('a', big)
    await media('b', small)
    await want([{ id: 'a', path: 'Voyages/Maroc.pdf' }, { id: 'b', path: 'Billets/Bus.pdf' }, { id: 'pas-copie', path: 'Billets/Vol.pdf' }])
    expect(await run()).toContain('Dossier Cockpit : 2 rangé(s) dans Fichiers.')
    expect(seen()).toEqual(['Billets/Bus.pdf', 'Voyages/Maroc.pdf'])
    expect(cloud[`${ROOT}/Voyages/Maroc.pdf`] === b64(big)).toBe(true)
    expect(cloud[`${ROOT}/Billets/Bus.pdf`]).toBe(b64(small))
    expect(await run()).not.toContain('Dossier Cockpit')
    await want([{ id: 'a', path: 'Voyages/Maroc v2.pdf' }, { id: 'b', path: 'Billets/Bus.pdf' }])
    await run()
    expect(seen()).toEqual(['Billets/Bus.pdf', 'Voyages/Maroc v2.pdf'])
  })

  it('n’efface rien : un document retiré du Cockpit va dans « Retirés », un fichier que tu as enlevé ne revient pas', async () => {
    await media('a', bytes(1000))
    await media('b', bytes(2000))
    await want([{ id: 'a', path: 'Billets/A.pdf' }, { id: 'b', path: 'Billets/B.pdf' }])
    await run()
    delete cloud[`${ROOT}/Billets/B.pdf`]
    await run()
    expect(seen()).toEqual(['Billets/A.pdf'])
    await want([{ id: 'b', path: 'Billets/B.pdf' }])
    await run()
    expect(seen()).toEqual(['Retirés/A.pdf'])
    // Une liste vide (app réinstallée) ne touche à rien
    await want([])
    await run()
    expect(seen()).toEqual(['Retirés/A.pdf'])
  })

  it('ne passe jamais par-dessus un fichier à toi, et reprend sa liste si Scriptable l’a oubliée', async () => {
    cloud[`${ROOT}/Billets`] = null
    cloud[ROOT] = null
    cloud[`${ROOT}/Billets/A.pdf`] = b64(bytes(90_000))
    await media('a', bytes(4000))
    await want([{ id: 'a', path: 'Billets/A.pdf' }])
    await run()
    expect(seen()).toEqual(['Billets/A (2).pdf', 'Billets/A.pdf'])
    await media('c', bytes(50_000))
    await want([{ id: 'c', path: 'Billets/C.pdf' }])
    await run()
    files = {}
    await run()
    expect(seen().filter((x) => x.includes('/C'))).toEqual(['Billets/C.pdf'])
  })

  it('« À ranger » : le fichier part entier vers Documents, puis va dans « Envoyés »', async () => {
    await run()
    const content = bytes(3_100_000)
    cloud[`${ROOT}/À ranger/Billet été.pdf`] = b64(content)
    cloud[`${ROOT}/À ranger/.DS_Store`] = b64(bytes(9))
    expect(await run()).toContain('1 envoyé(s) au Cockpit')
    expect(seen()).toEqual(['À ranger/.DS_Store', 'À ranger/Envoyés/Billet été.pdf'])
    const list = await (await box('/inbound')).json() as Array<{ id: string; name: string; size: number; parts: number; kind: string }>
    expect(list).toMatchObject([{ name: 'Billet été.pdf', size: 3_100_000, kind: 'doc' }])
    const got: Buffer[] = []
    for (let i = 0; i < list[0].parts; i++) got.push(Buffer.from(await (await box(`/inbound/${list[0].id}/${i}`)).text(), 'base64'))
    expect(Buffer.concat(got).equals(Buffer.from(content))).toBe(true)
    expect(await run()).not.toContain('Dossier Cockpit')
    expect(await (await box('/inbound')).json()).toHaveLength(1)
  })

  it('refuse un chemin qui sort du dossier, et la clé des raccourcis', async () => {
    await want([{ id: 'x', path: '../secret.pdf' }, { id: 'y', path: 'Billets/../../z.pdf' }, { id: 'z', path: 'Billets/ok.pdf' }])
    const { files: kept } = await (await box('/folder')).json() as { files: Array<{ id: string }> }
    expect(kept.map((f) => f.id)).toEqual(['z'])
    const env2 = { ...env, SHORTCUT_TOKEN: 'rac' }
    expect((await handle(new Request('https://box.test/folder?key=rac'), env2)).status).toBe(403)
  })
})
