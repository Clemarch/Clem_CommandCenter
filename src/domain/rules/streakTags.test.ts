import { describe, expect, it } from 'vitest'
import { computeStreak } from './streak'
import { canonicalTag, canonicalTags, suggestTags } from './tags'

const at = (d: string) => ({ at: new Date(`${d}T12:00:00`).toISOString(), delta: 1 })

describe('série 🔥', () => {
  const day = { every: 1, unit: 'day' as const }
  it('compte les jours d’affilée et reste vivante tant que la journée n’est pas finie', () => {
    const e = [at('2026-12-01'), at('2026-12-02'), at('2026-12-03')]
    const s = computeStreak(e, day, new Date('2026-12-04T10:00:00'))
    expect(s.current).toBe(3)
    expect(s.doneThisPeriod).toBe(false)
    expect(s.dueBy?.getDate()).toBe(5) // à faire avant la fin du 4
  })
  it('casse après un jour manqué, garde le record', () => {
    const e = [at('2026-11-20'), at('2026-11-21'), at('2026-11-22'), at('2026-12-01')]
    const s = computeStreak(e, day, new Date('2026-12-03T10:00:00'))
    expect(s.current).toBe(0)
    expect(s.best).toBe(3)
  })
  it('plusieurs entrées le même jour comptent pour 1, un −1 qui annule ne compte pas', () => {
    const e = [at('2026-12-01'), at('2026-12-01'), at('2026-12-02'), { ...at('2026-12-02'), delta: -1 }]
    const s = computeStreak(e, day, new Date('2026-12-02T20:00:00'))
    expect(s.current).toBe(1)
    expect(s.doneThisPeriod).toBe(false)
  })
  it('tous les 2 jours : un jour de trou ne casse pas', () => {
    const e = [at('2026-12-01'), at('2026-12-03'), at('2026-12-05')]
    expect(computeStreak(e, { every: 2, unit: 'day' }, new Date('2026-12-07T09:00:00')).current).toBe(3)
    expect(computeStreak(e, { every: 2, unit: 'day' }, new Date('2026-12-08T09:00:00')).current).toBe(0)
  })
  it('chaque semaine (lundi → dimanche)', () => {
    const e = [at('2026-11-17'), at('2026-11-27'), at('2026-12-06')] // 3 semaines consécutives
    const s = computeStreak(e, { every: 1, unit: 'week' }, new Date('2026-12-09T09:00:00'))
    expect(s.current).toBe(3)
    expect(s.doneThisPeriod).toBe(false)
  })
})

describe('tags', () => {
  it('accents et casse : la première orthographe gagne', () => {
    expect(canonicalTag('#Sante', ['santé'])).toBe('santé')
    expect(canonicalTag('SANTÉ', ['sante'])).toBe('sante')
    expect(canonicalTags(['Santé', 'sante', '#SANTE'], [])).toEqual(['santé'])
  })
  it('les alias renvoient vers le tag canonique', () => {
    expect(canonicalTag('#Health', ['santé'], { health: 'santé' })).toBe('santé')
  })
  it('suggestions : préfixe sans accent, puis alias', () => {
    const known = [{ tag: 'santé', count: 4 }, { tag: 'sport', count: 9 }, { tag: 'voyage-finlande', count: 2 }]
    expect(suggestTags('sa', known)).toEqual(['santé'])
    expect(suggestTags('s', known)[0]).toBe('sport')
    expect(suggestTags('finlan', known)).toEqual(['voyage-finlande'])
    expect(suggestTags('heal', known, { health: 'santé' })).toEqual(['santé'])
    expect(suggestTags('sa', known, {}, ['santé'])).toEqual([])
  })
})

import { coverQuery, parseCommons } from '../../lib/covers'
describe('couverture Wikimedia', () => {
  it('nettoie le nom du projet', () => {
    expect(coverQuery('Roadtrip Europe 26-27')).toBe('Roadtrip Europe')
    expect(coverQuery('🌴 Finlande 2026')).toBe('Finlande')
  })
  it('lit la réponse de l’API (ordre, crédit sans HTML)', () => {
    const json = { query: { pages: {
      '2': { index: 2, title: 'File:B.jpg', imageinfo: [{ thumburl: 'https://upload.wikimedia.org/b.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:B.jpg', extmetadata: { Artist: { value: '<a href="x">Jane</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
      '1': { index: 1, title: 'File:A plage.png', imageinfo: [{ thumburl: 'https://upload.wikimedia.org/a.png', descriptionurl: 'https://commons.wikimedia.org/wiki/File:A.png' }] },
      '3': { index: 3, title: 'File:C.pdf' },
    } } }
    const hits = parseCommons(json)
    expect(hits.map((h) => h.title)).toEqual(['A plage', 'B'])
    expect(hits[1].credit).toBe('Jane · CC BY-SA 4.0')
    expect(hits[0].credit).toBe('Wikimedia Commons')
  })
})

import { extractActions, noteWeight } from './notes'
describe('notes palier 1', () => {
  const now = new Date('2026-12-06T10:00:00')
  it('repère les choses à faire', () => {
    const body = `Réunion copro.
Il faut appeler le syndic avant le 15.
- [ ] Envoyer le RIB à Paul
- [x] Payer la facture
Penser à réserver la salle vendredi. Le reste est ok.
Acheter des ampoules`
    const a = extractActions(body, now)
    expect(a.map((x) => x.title)).toEqual(['Appeler le syndic', 'Envoyer le RIB à Paul', 'Réserver la salle', 'Acheter des ampoules'])
    expect(a[0].hardDeadline).toBeTruthy()
    expect(new Date(a[2].dueAt!).getDay()).toBe(5)
  })
  it('pondère récence, usage et tâches liées', () => {
    const base = { links: 0, taskPressure: 0, hasUpcomingDate: false }
    const fresh = noteWeight({ ...base, updatedAt: now.toISOString() }, now)
    const old = noteWeight({ ...base, updatedAt: '2026-09-01T10:00:00Z' }, now)
    const oldButUseful = noteWeight({ ...base, updatedAt: '2026-09-01T10:00:00Z', openCount: 12, links: 4, taskPressure: 9 }, now)
    expect(fresh).toBeGreaterThan(old)
    expect(oldButUseful).toBeGreaterThan(old + 0.3)
  })
})

import { describeStreak } from './streak'
describe('série 🔥 libre', () => {
  it('tous les 3 mois', () => {
    const e = [at('2026-01-10'), at('2026-03-20'), at('2026-06-05'), at('2026-09-30')]
    const s = computeStreak(e, { every: 3, unit: 'month' }, new Date('2026-12-06T10:00:00'))
    expect(s.current).toBe(4)
    expect(s.dueBy?.getMonth()).toBe(0) // dernier +1 en septembre : à refaire avant fin décembre
    expect(computeStreak(e, { every: 3, unit: 'month' }, new Date('2027-01-02T10:00:00')).current).toBe(0)
  })
  it('chaque année', () => {
    const e = [at('2024-05-01'), at('2025-07-01'), at('2026-02-01')]
    expect(computeStreak(e, { every: 1, unit: 'year' }, new Date('2026-12-06T10:00:00')).current).toBe(3)
  })
  it('libellés', () => {
    expect(describeStreak({ every: 3, unit: 'month' })).toBe('tous les 3 mois')
    expect(describeStreak({ every: 2, unit: 'week' })).toBe('toutes les 2 semaines')
    expect(describeStreak({ every: 1, unit: 'year' })).toBe('chaque année')
  })
})
