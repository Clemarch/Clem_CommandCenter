import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { appName, changeAllow, currentFocus, focusMinutes, isAllowed, nextAllow, sameApp, startFocus, stopFocus } from './focus'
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
