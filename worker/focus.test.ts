import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'

/** Exécute scriptable/Cockpit Focus.js dans un faux Scriptable branché sur le vrai Worker. */
const SCRIPT = readFileSync(new URL('../scriptable/Cockpit Focus.js', import.meta.url), 'utf8')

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

let env: { TOKEN: string; DB: ReturnType<typeof fakeD1> }
let keychain: Record<string, string>
let notes: string[]
/** Notifications programmées (à une heure donnée) : identifiant → « HH:MM titre ». */
let scheduled: Map<string, string>
let fetches: number

async function run(app: string, inApp = false) {
  let output: unknown
  const ctx = {
    args: { shortcutParameter: app, queryParameters: {} },
    config: { runsInApp: inApp },
    Keychain: { contains: (k: string) => k in keychain, get: (k: string) => keychain[k], set: (k: string, v: string) => { keychain[k] = v }, remove: (k: string) => { delete keychain[k] } },
    Alert: class { title = ''; message = ''; addAction() {} async present() { notes.push(`alert:${this.title}`) } },
    Notification: class {
      title = ''; body = ''; threadIdentifier = ''; identifier = ''; sound = ''; when?: Date
      setTriggerDate(d: Date) { this.when = d }
      async schedule() {
        if (this.when) scheduled.set(this.identifier, `${String(this.when.getHours()).padStart(2, '0')}:${String(this.when.getMinutes()).padStart(2, '0')} ${this.title}`)
        else notes.push(`${this.title} | ${this.body}`)
      }
      static async removePending(ids: string[]) { for (const i of ids) scheduled.delete(i) }
    },
    Script: { setShortcutOutput: (v: unknown) => { output = v }, complete: () => {} },
    Request: class {
      timeoutInterval = 0
      method = 'GET'
      body = ''
      headers: Record<string, string> = {}
      constructor(public url: string) {}
      async loadJSON() { fetches++; const res: Response = await handle(new Request(this.url), env); return res.json() }
      async loadString() { const res: Response = await handle(new Request(this.url, { method: this.method, body: this.body || undefined, headers: this.headers }), env); return res.text() }
    },
    Date, Math, JSON, String, encodeURIComponent, console,
  }
  await vm.runInNewContext(`(async () => {\n${SCRIPT}\n})()`, ctx)
  return output as string
}

const box = (path: string, init: RequestInit = {}) => handle(new Request('https://box.test' + path, { ...init, headers: { Authorization: 'Bearer k' } }), env) as Promise<Response>
const post = (s: object) => box('/box/focus?replace=1', { method: 'POST', body: JSON.stringify(s) })

beforeEach(() => {
  env = { TOKEN: 'k', DB: fakeD1() }
  keychain = { 'cockpit.mailbox.url': 'https://box.test', 'cockpit.mailbox.key': 'k' }
  notes = []
  scheduled = new Map()
  fetches = 0
})

describe('Cockpit Focus (Scriptable)', () => {
  it('sans session : tout est permis', async () => {
    expect(await run('Instagram')).toBe('ok')
    await post({ until: null, title: '', allow: ['WhatsApp'] })
    delete keychain['cockpit.focus.state']
    expect(await run('Instagram')).toBe('ok')
    expect(notes).toEqual([])
  })
  it('pendant le focus : liste blanche, apps de secours toujours ouvertes, cache de 60 s', async () => {
    await post({ until: new Date(Date.now() + 20 * 60_000).toISOString(), title: 'Impôts', allow: ['WhatsApp', 'Téléphone'] })
    expect(await run('Instagram')).toBe('bloquer')
    expect(notes[0]).toMatch(/^Focus : Impôts \| Encore (19|20) min\. Instagram n’est pas autorisée\. Autorisées : WhatsApp, Téléphone\./)
    expect(await run('whatsapp')).toBe('ok')
    expect(await run('Phone')).toBe('ok')
    expect(await run('Réglages')).toBe('ok')
    expect(await run('Raccourcis')).toBe('ok')
    // Les apps permises passent par le cache ; un blocage relit la boîte (2 lectures pour le premier Instagram)
    expect(fetches).toBe(2)
    expect(await run('*')).toBe('bloquer')
    // Session finie : l'heure suffit, même avec l'état en cache
    keychain['cockpit.focus.state'] = JSON.stringify({ fetched: Date.now(), data: { until: new Date(Date.now() - 1000).toISOString(), allow: [] } })
    expect(await run('Instagram')).toBe('ok')
  })
  it('exception ajoutée pendant le focus : elle compte tout de suite, malgré le cache', async () => {
    const until = new Date(Date.now() + 20 * 60_000).toISOString()
    await post({ until, title: 'Impôts', allow: ['WhatsApp'] })
    expect(await run('Instagram')).toBe('bloquer')
    expect(notes[0]).toMatch(/« autorise Instagram 5 min » dans le Cockpit/)
    await post({ until, title: 'Impôts', allow: ['WhatsApp'], passes: [{ app: 'Instagram', until: new Date(Date.now() + 2 * 60_000).toISOString() }] })
    expect(await run('Instagram')).toBe('ok')
    expect(await run('YouTube')).toBe('bloquer')
  })
  it('sans réseau ni réglages : ne bloque jamais', async () => {
    keychain = {}
    expect(await run('Instagram')).toBe('ok')
  })
  it('lancé à la main : affiche l’état', async () => {
    await post({ until: new Date(Date.now() + 5 * 60_000).toISOString(), title: 'Impôts', allow: [] })
    expect(await run('', true)).toBe('ok')
    expect(notes).toEqual(['alert:Focus en cours'])
  })
  it('bouton de l’écran verrouillé : bascule, profils, durée, exceptions courtes', async () => {
    const profiles = [{ name: 'Lecture', minutes: 30, allow: ['Livres'] }, { name: 'Travail profond', minutes: 50, allow: ['Musique'] }]
    await post({ at: new Date().toISOString(), origin: 'cockpit', until: null, allow: ['Messages'], defaultAllow: ['Messages'], lastMinutes: 40, profiles })
    expect(await run('focus:bascule')).toBe('40')
    const state = async () => JSON.parse((await (await box('/box/focus?format=json')).json()).entries.at(-1).text)
    expect(await state()).toMatchObject({ origin: 'iphone', minutes: 40, title: 'Focus', allow: ['Messages'], profiles })
    expect(notes.at(-1)).toMatch(/^Focus 40 min \| Jusqu’à .+ Autorisées : Messages\./)
    expect(await run('Instagram')).toBe('bloquer')
    expect(await run('focus:bascule')).toBe('0')
    expect((await state()).until).toBeNull()
    expect(await run('Instagram')).toBe('ok')
    expect(await run('focus:lecture')).toBe('30')
    expect(await state()).toMatchObject({ title: 'Lecture', profile: 'Lecture', allow: ['Livres'] })
    expect(await run('Livres')).toBe('ok')
    expect(await run('focus:travail 20')).toBe('20')
    expect(await run('focus:stop')).toBe('0')
    // Exception courte posée par le Cockpit
    await post({ until: new Date(Date.now() + 20 * 60_000).toISOString(), allow: [], passes: [{ app: 'Instagram', until: new Date(Date.now() + 60_000).toISOString() }] })
    delete keychain['cockpit.focus.state']
    expect(await run('Instagram')).toBe('ok')
    expect(await run('YouTube')).toBe('bloquer')
  })
  it('pomodoros : en pause tout est permis ; fins de séance, de pause et du focus programmées, retirées à l’arrêt', async () => {
    const profiles = [{ name: 'Pomodoro', minutes: 25, allow: ['Musique'], rest: 5, rounds: 3 }]
    await post({ at: new Date().toISOString(), origin: 'cockpit', until: null, allow: [], defaultAllow: [], lastMinutes: 25, profiles })
    // 3 × 25 min + 2 pauses de 5 min = 85 min pour le mode de concentration iOS
    expect(await run('focus:pomodoro')).toBe('85')
    const st = JSON.parse((await (await box('/box/focus?format=json')).json()).entries.at(-1).text)
    expect(st).toMatchObject({ minutes: 25, cycle: { rounds: 3, rest: 5 }, title: 'Pomodoro' })
    expect([...scheduled.values()].map((x) => x.slice(6))).toEqual(['Pause 5 min', 'Séance 2/3', 'Pause 5 min', 'Séance 3/3', 'Focus terminé'])
    expect(await run('Instagram')).toBe('bloquer')
    // 27 min après le début : pause, tout passe
    const start = new Date(st.start).getTime()
    keychain['cockpit.focus.state'] = JSON.stringify({ fetched: Date.now(), data: { ...st, start: new Date(start - 27 * 60_000).toISOString(), until: new Date(start + 58 * 60_000).toISOString() } })
    expect(await run('Instagram')).toBe('ok')
    // Arrêt depuis l'écran verrouillé : plus rien de programmé
    expect(await run('focus:stop')).toBe('0')
    expect(scheduled.size).toBe(0)
  })
  it('session lancée depuis le Cockpit : la fin est programmée au premier passage du script, une seule fois', async () => {
    const until = new Date(Date.now() + 30 * 60_000)
    await post({ at: new Date().toISOString(), origin: 'cockpit', id: 'c1', start: new Date().toISOString(), until: until.toISOString(), minutes: 30, title: 'Rapport', allow: [] })
    await run('Instagram')
    await run('Safari')
    expect([...scheduled.values()]).toEqual([`${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')} Focus terminé`])
    // Arrêtée dans le Cockpit : la notification prévue est retirée au passage suivant
    await post({ at: new Date().toISOString(), origin: 'cockpit', id: null, until: null, allow: [] })
    delete keychain['cockpit.focus.state']
    await run('Instagram')
    expect(scheduled.size).toBe(0)
  })
})
