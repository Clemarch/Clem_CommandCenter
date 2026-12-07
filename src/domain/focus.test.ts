import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { adoptFocus, allowFor, appName, changeAllow, currentFocus, findProfile, focusMinutes, focusState, getProfiles, isAllowed, nextAllow, sameApp, startFocus, stopFocus } from './focus'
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
    const id = await A.createTask({ title: 'Apprendre le thaï', kind: 'thread' })
    const s = await startFocus({ minutes: 30, taskId: id })
    expect(s.title).toBe('Apprendre le thaï')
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

