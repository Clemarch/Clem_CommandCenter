import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { adoptFocus, allowFor, allowInSession, appName, changeAllow, currentFocus, deleteProfile, extendFocus, findProfile, focusMinutes, focusPhase, focusState, focusWeek, getProfiles, isAllowed, nextAllow, revokeInSession, sameApp, saveProfile, startFocus, stopFocus } from './focus'
import { runJarvis } from './jarvis/run'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`focus-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
})
afterEach(() => vi.useRealTimers())

describe('focus : noms d’apps et liste blanche', () => {
  it('reconnaît les noms', () => {
    expect(appName('whatsapp')).toBe('WhatsApp')
    expect(appName("l'appli youtube")).toBe('YouTube')
    expect(appName('Strava')).toBe('Strava')
    expect(sameApp('Phone', 'téléphone')).toBe(true)
    expect(nextAllow(['Messages'], { add: ['whatsapp', 'Messages'] })).toEqual(['Messages', 'WhatsApp'])
    expect(nextAllow(['Messages', 'WhatsApp'], { remove: ['whatsapp'] })).toEqual(['Messages'])
    expect(nextAllow(['Messages', 'WhatsApp'], { add: ['spotify'], only: true })).toEqual(['Spotify'])
  })
  it('bloque hors liste pendant la session seulement', () => {
    const s = { allow: ['WhatsApp'], end: new Date(2026, 11, 7, 10, 30).toISOString() }
    expect(isAllowed('Instagram', s)).toBe(false)
    expect(isAllowed('whatsapp', s)).toBe(true)
    expect(isAllowed('Réglages', s)).toBe(true)
    expect(isAllowed('Instagram', s, new Date(2026, 11, 7, 11))).toBe(true)
    expect(isAllowed('Instagram', null)).toBe(true)
  })
})

describe('focus : sessions', () => {
  it('mesure le temps réel et note une séance sur un fil', async () => {
    const id = await A.createTask({ title: 'Apprendre le finnois', kind: 'thread' })
    const s = await startFocus({ minutes: 30, taskId: id })
    expect(s.title).toBe('Apprendre le finnois')
    vi.setSystemTime(new Date(2026, 11, 7, 10, 20))
    const r = await stopFocus()
    expect(r).toMatchObject({ actualMin: 20, completed: false })
    expect(await currentFocus()).toBeNull()
    expect(await db.threadSessions.where('taskId').equals(id).count()).toBe(1)
    expect((await focusMinutes(new Date(2026, 11, 7))).byTask.get(id)).toBe(20)
  })
  it('une session finie à l’heure est complète ; la liste suit les changements', async () => {
    await changeAllow({ add: ['WhatsApp'] })
    const s = await startFocus({ minutes: 25, title: 'Dossier' })
    expect(s.allow).toContain('WhatsApp')
    await changeAllow({ remove: ['whatsapp'] })
    expect((await currentFocus())!.allow).not.toContain('WhatsApp')
    vi.setSystemTime(new Date(2026, 11, 7, 11))
    expect(await stopFocus()).toMatchObject({ actualMin: 25, completed: true })
  })
})

describe('focus : par Jarvis', () => {
  it('« focus 45 min sur les impôts », « pendant le focus autorise WhatsApp et Spotify », « arrête le focus »', async () => {
    await A.createTask({ title: 'Déclarer les impôts' })
    const r1 = await runJarvis('focus 45 min sur les impôts')
    expect(r1.message).toMatch(/^Focus 45 min : Déclarer les impôts · jusqu'à 10:45/)
    const r2 = await runJarvis('pendant le focus, autorise WhatsApp et Spotify')
    expect(r2.message).toMatch(/WhatsApp, Spotify/)
    expect((await currentFocus())!.allow).toEqual(expect.arrayContaining(['WhatsApp', 'Spotify']))
    const r3 = await runJarvis('interdis spotify')
    expect(r3.message).not.toMatch(/Spotify/)
    vi.setSystemTime(new Date(2026, 11, 7, 10, 30))
    const r4 = await runJarvis('arrête le focus')
    expect(r4.message).toBe('Focus terminé : 30 min sur Déclarer les impôts')
  })
})

describe('focus plus simple (V0.11)', () => {
  it('profils : lancement en un mot, création et suppression à la voix', async () => {
    expect(findProfile('lecture', await getProfiles())?.name).toBe('Lecture')
    expect(findProfile('travail', await getProfiles())?.name).toBe('Travail profond')
    let r = await runJarvis('focus lecture')
    expect(r.message).toMatch(/^Focus 30 min : Lecture · jusqu'à 10:30 · autorisées : Livres, Kindle, Musique/)
    expect(await currentFocus()).toMatchObject({ profile: 'Lecture', allow: ['Livres', 'Kindle', 'Musique'] })
    r = await runJarvis('lance le profil admin 40 min')
    expect(await currentFocus()).toMatchObject({ profile: 'Admin', minutes: 40 })
    r = await runJarvis('crée un profil focus Sport de 45 min avec Musique et Strava')
    expect(r.message).toMatch(/^Profil de focus créé : Sport · 45 min · autorisées : Musique, Strava/)
    await runJarvis('mode sport')
    expect(await currentFocus()).toMatchObject({ profile: 'Sport', minutes: 45, allow: ['Musique', 'Strava'] })
    r = await runJarvis('supprime le profil sport')
    expect((await getProfiles()).map((p) => p.name)).not.toContain('Sport')
    await r.undo!()
    expect((await getProfiles()).map((p) => p.name)).toContain('Sport')
    await runJarvis('enregistre ce focus comme profil Écriture')
    expect(findProfile('écriture', await getProfiles())).toMatchObject({ minutes: 45, allow: ['Musique', 'Strava'] })
  })
  it('« autorise Instagram 2 min » : exception courte, la liste ne bouge pas', async () => {
    expect((await runJarvis('autorise Instagram 2 min')).ok).toBe(false)
    await startFocus({ minutes: 30 })
    const r = await runJarvis('pendant le focus, autorise Instagram 2 min')
    expect(r.message).toBe('Instagram autorisé 2 min, puis de nouveau bloqué')
    const s = (await currentFocus())!
    expect(s.allow).not.toContain('Instagram')
    expect(isAllowed('Instagram', s)).toBe(true)
    expect(isAllowed('Instagram', s, new Date(2026, 11, 7, 10, 3))).toBe(false)
    await allowFor(['YouTube'], 5)
    expect((await focusState(await currentFocus())).passes.map((p) => p.app)).toEqual(['Instagram', 'YouTube'])
  })
  it('pendant le focus : autoriser jusqu’à la fin ne touche que la session en cours', async () => {
    expect(await allowInSession(['Instagram'])).toBeNull()
    await changeAllow({ add: ['Musique'], only: true })
    await startFocus({ minutes: 30 })
    await allowFor(['instagram'], 2)
    const s = (await allowInSession(['instagram']))!
    expect(s.allow).toEqual(['Musique', 'Instagram'])
    expect(s.passes).toEqual([])
    expect(isAllowed('Instagram', s, new Date(Date.now() + 20 * 60_000))).toBe(true)
    // La liste par défaut (prochain focus) n'a pas bougé
    expect((await focusState(null)).defaultAllow).toEqual(['Musique'])
    expect((await revokeInSession('Instagram'))!.allow).toEqual(['Musique'])
  })
  it('lancé puis coupé depuis l’écran verrouillé : le Cockpit l’adopte à la synchro', async () => {
    const at = new Date(2026, 11, 7, 9, 30).toISOString()
    const until = new Date(2026, 11, 7, 10, 20).toISOString()
    expect(await adoptFocus({ at, origin: 'iphone', id: 'ip1', start: at, until, minutes: 50, title: 'Travail profond', profile: 'Travail profond', allow: ['Musique'] })).toBe('started')
    expect(await currentFocus()).toMatchObject({ id: 'ip1', origin: 'iphone', minutes: 50, allow: ['Musique'] })
    // Déjà vu, ou écrit par le Cockpit lui-même : rien
    expect(await adoptFocus({ at, origin: 'iphone', id: 'ip1', start: at, until })).toBeNull()
    expect(await adoptFocus({ at: new Date().toISOString(), origin: 'cockpit', until: null })).toBeNull()
    const stopAt = new Date(2026, 11, 7, 9, 55).toISOString()
    expect(await adoptFocus({ at: stopAt, origin: 'iphone', id: 'ip1', until: null })).toBe('stopped')
    expect(await currentFocus()).toBeNull()
    const ev = (await db.events.where('type').equals('focus.session').toArray())[0]
    expect(ev.payload).toMatchObject({ planned: 50, actual: 25, completed: false, origin: 'iphone' })
  })
})

describe('focus impeccable (V0.13)', () => {
  it('pomodoros enchaînés : séances et pauses déduites de l’heure, pause = tout permis, seul le travail compte', async () => {
    const s = await startFocus({ profile: 'pomodoro', title: 'Rapport' })
    expect(s).toMatchObject({ minutes: 25, cycle: { rounds: 4, rest: 5 }, title: 'Rapport' })
    expect(new Date(s.end).getTime() - new Date(s.start).getTime()).toBe((4 * 25 + 3 * 5) * 60_000)
    const at = (m: number) => new Date(2026, 11, 7, 10, m)
    expect(focusPhase(s, at(10))).toMatchObject({ phase: 'work', round: 1 })
    expect(focusPhase(s, at(27))).toMatchObject({ phase: 'rest', round: 1 })
    expect(focusPhase(s, at(27)).phaseEnd).toEqual(at(30))
    expect(focusPhase(s, at(31))).toMatchObject({ phase: 'work', round: 2 })
    expect(isAllowed('Instagram', s, at(27))).toBe(true)
    expect(isAllowed('Instagram', s, at(31))).toBe(false)
    // Arrêt pendant la 2e pause (58 min) : 50 min de travail
    vi.setSystemTime(at(58))
    expect(await stopFocus()).toMatchObject({ actualMin: 50, completed: false })
  })
  it('sans durée : reprend la dernière ; +5 min ; « +10 min », « 3 pomodoros sur … » à la voix', async () => {
    await startFocus({ minutes: 40 })
    await stopFocus()
    expect((await startFocus({})).minutes).toBe(40)
    const x = await extendFocus(5)
    expect(x).toMatchObject({ minutes: 45 })
    expect(new Date(x!.end)).toEqual(new Date(2026, 11, 7, 10, 45))
    const r = await runJarvis('+10 min')
    expect(r.message).toBe('Focus prolongé de 10 min · fin à 10:55')
    await r.undo!()
    expect(new Date((await currentFocus())!.end)).toEqual(new Date(2026, 11, 7, 10, 45))
    await A.createTask({ title: 'Rapport annuel' })
    const p = await runJarvis('3 pomodoros sur le rapport')
    expect(p.message).toMatch(/^Focus 3 × 25 min \(pauses 5 min\) : Rapport annuel · jusqu'à 11:25/)
  })
  it('profils : Pomodoro ajouté à ceux déjà enregistrés, pomodoros gardés dans un profil, suppression définitive', async () => {
    await A.setMeta('focusProfiles', [{ name: 'Lecture', minutes: 30, allow: ['Livres'] }])
    expect((await getProfiles()).map((p) => p.name)).toEqual(['Pomodoro', 'Lecture'])
    await saveProfile({ name: 'sprint', minutes: 20, allow: ['notion'], rounds: 3, rest: 10 })
    expect(findProfile('sprint', await getProfiles())).toEqual({ name: 'Sprint', minutes: 20, allow: ['Notion'], rounds: 3, rest: 10 })
    await deleteProfile('Pomodoro')
    expect((await getProfiles()).map((p) => p.name)).toEqual(['Lecture', 'Sprint'])
  })
  it('bilan de la semaine : minutes par jour, séances, sujet principal, jours d’affilée', async () => {
    vi.setSystemTime(new Date(2026, 11, 6, 9))
    await startFocus({ minutes: 30, title: 'Finnois' })
    vi.setSystemTime(new Date(2026, 11, 6, 9, 30))
    await stopFocus()
    vi.setSystemTime(new Date(2026, 11, 7, 9))
    await startFocus({ minutes: 50, title: 'Rapport' })
    vi.setSystemTime(new Date(2026, 11, 7, 9, 20))
    await stopFocus()
    const w = await focusWeek(new Date(2026, 11, 7, 12))
    expect(w).toMatchObject({ total: 50, sessions: 2, completed: 1, streak: 2, days: [0, 0, 0, 0, 0, 30, 20] })
    expect(w.top[0]).toEqual({ title: 'Finnois', minutes: 30 })
  })
})

