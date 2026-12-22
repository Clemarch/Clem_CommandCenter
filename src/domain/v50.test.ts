import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { resetGraphCache } from './network'
import { runJarvis, placeHabit } from './jarvis/run'
import { answerQuestion, isQuestionFor } from './jarvis/answer'
import { mergeHealth, parseHealth, shortNight, HEALTH_KEY, LIGHT_DAY_MAX } from './life/health'
import { agoLabel, dayLog, mergePast, parsePastQuestion, searchPast, timeShare, PAST_KEY, type LifeData } from './life/past'
import { habitSlots, missingThisWeek, usualHour } from './life/habits'
import { planOpts } from './jarvis/deepwork'

// Lundi 21 décembre 2026, 8 h
const NOW = new Date(2026, 11, 21, 8, 0)
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

describe('V0.50 : santé (Raccourci Santé)', () => {
  it('lit nuit et pas sous plusieurs formes', () => {
    expect(parseHealth('Jarvis santé sommeil 6h40 pas 8432', NOW)).toEqual({ sleepMin: 400, sleepDay: '2026-12-21', steps: 8432, stepsDay: '2026-12-21' })
    expect(parseHealth("santé : sommeil 7:05, pas d'hier 10 234", NOW)).toEqual({ sleepMin: 425, sleepDay: '2026-12-21', steps: 10234, stepsDay: '2026-12-20' })
    expect(parseHealth("j'ai dormi 5,5 h", NOW)).toMatchObject({ sleepMin: 330 })
    expect(parseHealth('santé sommeil 380 min', NOW)).toMatchObject({ sleepMin: 380 })
    expect(parseHealth('pas 12000', NOW)).toMatchObject({ steps: 12000 })
    expect(parseHealth('pas de réunion demain', NOW)).toBeNull()
    expect(parseHealth('santé sommeil 30 h', NOW)).toBeNull()
  })

  it('garde 60 jours ; une nuit de moins de 6 h allège la journée', () => {
    const log = mergeHealth({ '2026-09-01': { steps: 1 } }, parseHealth('santé sommeil 5h20', NOW)!, NOW)
    expect(log).toEqual({ '2026-12-21': { sleepMin: 320 } })
    expect(shortNight(log, NOW)).toBe(320)
    expect(shortNight(mergeHealth({}, parseHealth('santé sommeil 7h', NOW)!, NOW), NOW)).toBeNull()
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v50h-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => vi.useRealTimers())
    it('« santé sommeil 5h20 pas 8000 » est noté, annulable, et le plan du jour passe à 3 blocs', async () => {
      const r = await runJarvis('Jarvis santé sommeil 5h20 pas 8000', { now: NOW })
      expect(r.message).toMatch(/^Santé notée : nuit de 5 h 20 : journée allégée, 8.000 pas$/)
      expect((await planOpts([], NOW)).max).toBe(LIGHT_DAY_MAX)
      await r.undo!()
      expect(await A.getMeta(HEALTH_KEY)).toEqual({})
      expect((await planOpts([], NOW)).max).toBeUndefined()
    })
  })
})

describe('V0.50 : mémoire du passé et journal de vie', () => {
  const ev = (id: string, title: string, d: number, h: number) => ({ id, title, start: at(d, h), end: at(d, h + 1) })

  it('archive les rendez-vous finis, sans doublon ni bloc de deep work, 13 mois', () => {
    const old = { id: 'x', title: 'Très vieux', start: '2025-06-01T10:00:00.000Z', end: '2025-06-01T11:00:00.000Z' }
    const past = mergePast([old, ev('a', 'Dentiste', 18, 10)], [ev('a', 'Dentiste', 18, 10), ev('b', 'Point équipe', 21, 7), ev('c', 'Plus tard', 21, 14), { ...ev('d', 'Deep', 20, 9), id: 'deep:1' }], NOW)
    expect(past.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('comprend « quand suis-je allé chez le dentiste ? » et trouve la dernière fois', () => {
    expect(parsePastQuestion('quand suis-je allé chez le dentiste ?')).toBe('dentiste')
    expect(parsePastQuestion("c'était quand la dernière fois que j'ai vu Léa")).toBe('lea')
    expect(parsePastQuestion('quand ai-je fait la vidange ?')).toBe('vidange')
    expect(parsePastQuestion('quand est le prochain rdv ?')).toBeNull()
    const d = { tasks: [{ id: 't', title: 'Faire la vidange', status: 'done', completedAt: at(2, 18), tags: [] }], past: [ev('a', 'Dentiste Dr Martin', 3, 10), ev('b', 'Dentiste Dr Martin', 18, 10)], entries: [], resolutions: [], notes: [] } as unknown as LifeData
    const hits = searchPast(d, 'dentiste', NOW)
    expect(hits.map((h) => h.at)).toEqual([at(18, 10), at(3, 10)])
    expect(agoLabel(hits[0].at, NOW)).toBe('vendredi dernier')
    expect(agoLabel(hits[1].at, NOW)).toBe('jeudi 3 décembre (il y a 18 jours)')
    expect(searchPast(d, 'vidange', NOW)[0]).toMatchObject({ kind: 'task', id: 't' })
  })

  it('une ligne par jour : rendez-vous, tâches faites, focus, suivis, nuit', () => {
    const d: LifeData = {
      tasks: [{ id: 't1', title: 'Payer le loyer', status: 'done', completedAt: at(20, 11), importance: 2, tags: [] }, { id: 't2', title: 'Ranger', status: 'done', completedAt: at(20, 12), importance: 0, tags: [] }] as never,
      past: [ev('a', 'Brunch avec Léa', 20, 11)], entries: [{ id: 'e', resolutionId: 'r', at: at(20, 18), delta: 1 }], resolutions: [{ id: 'r', name: 'Sport' }] as never,
      notes: [], projects: [], sessions: [], focus: [{ at: at(20, 16), minutes: 50, title: 'Impôts' }, { at: at(20, 17), minutes: 40, title: 'Impôts' }],
      health: { '2026-12-20': { sleepMin: 450, steps: 9000 } },
    }
    expect(dayLog(d, new Date(2026, 11, 20)).line).toBe(`Brunch avec Léa · 2 tâches faites (Payer le loyer, Ranger) · 1 h 30 de focus · Sport +1 · nuit de 7 h 30 · ${(9000).toLocaleString('fr-FR')} pas`)
    expect(dayLog(d, new Date(2026, 11, 19))).toMatchObject({ empty: true, line: 'Rien de noté' })
  })

  it('où va le temps : focus et tâches d’un projet, rendez-vous qui le nomment ; suivis face à l’objectif', () => {
    const d: LifeData = {
      tasks: [{ id: 't1', title: 'Dossier', status: 'done', completedAt: at(19, 11), projectId: 'p', durationMin: 60, tags: [] }, { id: 't2', title: 'Plans', status: 'active', projectId: 'p', tags: [] }] as never,
      past: [ev('a', 'Visite chantier Maison', 18, 14)], entries: [{ id: 'e', resolutionId: 'r', at: at(19, 18), delta: 1 }],
      resolutions: [{ id: 'r', name: 'Sport', goal: { n: 3, per: 'week' } }] as never, notes: [], projects: [{ id: 'p', name: 'Maison' }] as never, sessions: [],
      focus: [{ at: at(20, 16), minutes: 45, taskId: 't2', title: 'Plans' }],
    }
    expect(timeShare(d, NOW, 7)).toEqual([
      { name: 'Maison', minutes: 165, kind: 'project' },
      { name: 'Sport', minutes: 0, kind: 'resolution', doneCount: 1, goalPerWeek: 3 },
    ])
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v50p-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => vi.useRealTimers())
    it('répond au passé, au journal et au temps, sans IA', async () => {
      await A.setMeta(PAST_KEY, [ev('a', 'Dentiste', 3, 10)])
      expect(await isQuestionFor('quand suis-je allé chez le dentiste', NOW)).toBe(true)
      expect((await answerQuestion('quand suis-je allé chez le dentiste ?', { now: NOW })).text).toMatch(/^La dernière fois : jeudi 3 décembre \(il y a 18 jours\) \(rendez-vous « Dentiste »\)/)
      const id = await A.createTask({ title: 'Payer le loyer' })
      await db.tasks.update(id, { status: 'done', completedAt: at(20, 11) })
      expect((await answerQuestion('qu’est-ce que j’ai fait hier ?', { now: NOW })).text).toMatch(/^Dimanche 20 : 1 tâche faite \(Payer le loyer\)/)
      expect((await answerQuestion('mon journal de la semaine', { now: NOW })).text.split('\n')).toHaveLength(7)
      expect((await answerQuestion('où va mon temps ?', { now: NOW })).text).toMatch(/^Sur 7 jours/)
    })
  })
})

describe('V0.50 : habitudes placées dans l’agenda', () => {
  it('heure habituelle : la médiane des entrées, sinon 18 h', () => {
    expect(usualHour([])).toBe(18)
    expect(usualHour([{ at: at(1, 7), delta: 1 }, { at: at(3, 7), delta: 1 }, { at: at(5, 8), delta: 1 }])).toBe(7)
  })

  it('pose les séances qui manquent, un jour chacune, espacées, hors rendez-vous', () => {
    const events = [{ id: 'e', title: 'Dîner', start: at(22, 17, 30), end: at(22, 21) }]
    const slots = habitSlots({ tasks: [], events, entries: [], resolutionId: 'r' }, NOW, 3)
    expect(slots).toHaveLength(3)
    expect(new Set(slots.map((s) => s.start.getDate())).size).toBe(3)
    expect(slots.every((s) => s.start.getHours() >= 15 && s.start.getHours() <= 19)).toBe(true)
    expect(slots.some((s) => s.start.getDate() === 22 && s.start < new Date(at(22, 21)) && s.end > new Date(at(22, 17, 30)))).toBe(false)
    expect(missingThisWeek({ id: 'r', goal: { n: 3, per: 'week' } }, [{ at: at(21, 7), delta: 1 }], [], NOW)).toBe(2)
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v50s-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => vi.useRealTimers())
    it('« place mes séances de sport » : tâches reliées au suivi, un seul Annuler ; sans objectif, il le dit', async () => {
      const sport = (await db.resolutions.toArray()).find((r) => r.slug === 'sport')!
      expect((await placeHabit(sport.id, 60, NOW)).message).toMatch(/n’a pas d’objectif par semaine/)
      await db.resolutions.update(sport.id, { goal: { n: 3, per: 'week' } })
      const r = await runJarvis('place mes séances de sport cette semaine', { now: NOW })
      expect(r.message).toMatch(/^Sport : 3 séances placées/)
      const tasks = (await db.tasks.toArray()).filter((t) => t.resolutionId === sport.id)
      expect(tasks).toHaveLength(3)
      expect(tasks.every((t) => t.timed && t.durationMin === 60)).toBe(true)
      expect((await placeHabit(sport.id, 60, NOW)).message).toMatch(/rien à placer/)
      await r.undo!()
      expect((await db.tasks.toArray()).filter((t) => t.resolutionId === sport.id)).toHaveLength(0)
      // Une phrase ordinaire n'est pas prise pour une habitude
      expect((await runJarvis('cale un café avec Léa demain', { now: NOW, fallback: 'task' })).message).not.toMatch(/séance/)
    })
  })
})

describe('V0.50 : nombres envoyés par Raccourcis', () => {
  it('secondes, heures décimales, « ,0 »', () => {
    expect(parseHealth('santé sommeil 24000 pas 8432,0', NOW)).toMatchObject({ sleepMin: 400, steps: 8432 })
    expect(parseHealth('santé sommeil 6,5', NOW)).toMatchObject({ sleepMin: 390 })
    expect(parseHealth('santé sommeil 420', NOW)).toMatchObject({ sleepMin: 420 })
  })
})

describe('V0.50.1 : corrections', () => {
  it('« c’est quand la dernière fois… » et « propose-lui » sont compris', async () => {
    expect(parsePastQuestion("c'est quand la dernière fois que j'ai fait du sport ?")).toBe('sport')
    const { parseSlotAsk } = await import('./slots')
    expect(parseSlotAsk('propose-lui 2 créneaux de 30 min mardi', NOW)).toMatchObject({ count: 2, minutes: 30 })
    const { localDebriefNote } = await import('./debrief')
    expect(localDebriefNote('compte rendu réunion budget : on valide', NOW).title).toBe('CR · Réunion budget · 21 déc.')
  })
})
