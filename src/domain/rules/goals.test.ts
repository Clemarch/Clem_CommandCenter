import { describe, expect, it } from 'vitest'
import { bestDays, goalProgress, heatmap } from './goals'
import { radar } from './dashboard'

const at = (m: number, d: number, h = 18) => new Date(2026, m, d, h).toISOString()
const e = (iso: string, delta: 1 | -1 = 1) => ({ at: iso, delta })

describe('objectifs chiffrés', () => {
  it('semaine : fait, attendu à ce jour, statut', () => {
    const now = new Date(2026, 11, 9, 12) // mercredi midi
    const g = goalProgress([e(at(11, 7)), e(at(11, 8))], { n: 3, per: 'week' }, now)
    expect(g.done).toBe(2)
    expect(g.expected).toBeCloseTo(1.1, 1)
    expect(g.status).toBe('onTrack')
    expect(g.label).toBe('2/3 cette semaine · dans les temps')
    const late = goalProgress([], { n: 3, per: 'week' }, new Date(2026, 11, 12, 12))
    expect(late.status).toBe('behind')
    expect(late.label).toContain('il en faut 3 en 2 j')
    expect(goalProgress([e(at(11, 7)), e(at(11, 8)), e(at(11, 8, 9))], { n: 3, per: 'week' }, now).status).toBe('done')
  })

  it('année : les −1 comptent, les entrées futures non', () => {
    const now = new Date(2026, 5, 30)
    const g = goalProgress([e(at(0, 5)), e(at(2, 5)), e(at(2, 6), -1), e(at(8, 1))], { n: 12, per: 'year' }, now)
    expect(g.done).toBe(1)
    expect(g.status).toBe('behind')
  })

  it('radar : objectif en retard en fin de période', () => {
    const now = new Date(2026, 11, 12, 12) // samedi
    const r = radar({ tasks: [], projects: [], resolutions: [{ id: 'r', name: 'Sport', slug: 'sport', description: '', order: 0, createdAt: at(0, 1), updatedAt: at(0, 1), goal: { n: 3, per: 'week' } }], entries: [], now })
    expect(r.map((x) => x.key)).toContain('goal:r')
  })
})

describe('heatmap', () => {
  it('26 colonnes de 7 jours, lundi en haut, intensité relative', () => {
    const now = new Date(2026, 11, 10, 12)
    const cols = heatmap([e(at(11, 9)), e(at(11, 9, 19)), e(at(11, 8))], now)
    expect(cols).toHaveLength(26)
    expect(cols[25][0].date.getDay()).toBe(1)
    expect(cols[25][2]).toMatchObject({ n: 2, level: 4 })
    expect(cols[25][1]).toMatchObject({ n: 1, level: 2 })
    expect(cols[25][6].future).toBe(true)
  })

  it('jours forts', () => {
    const now = new Date(2026, 11, 10)
    const sat = [5, 12, 19, 26].map((d) => e(at(9, d)))
    expect(bestDays([...sat, e(at(9, 7))], now)).toMatch(/^Tu avances surtout le lundi/)
    expect(bestDays(sat, now)).toBeNull()
  })
})
