import { describe, expect, it } from 'vitest'
import { budgetOutlook, syncTone } from './health'

describe('V0.36 tableau de bord', () => {
  it('projette la dépense du mois et compare au budget visé et au plafond', () => {
    const mid = new Date(2026, 11, 15, 12)
    expect(budgetOutlook({ usd: 1.5, cap: 10 }, mid).tone).toBe('ok')
    const warn = budgetOutlook({ usd: 3, cap: 10 }, mid)
    expect(warn.tone).toBe('warn')
    expect(warn.projected).toBeCloseTo(6.2, 1)
    expect(budgetOutlook({ usd: 6, cap: 10 }, mid).tone).toBe('bad')
    expect(budgetOutlook({ usd: 10, cap: 10 }, mid).label).toMatch(/Plafond atteint/)
  })
  it('ne s’affole pas les premiers jours du mois', () => {
    expect(budgetOutlook({ usd: 0.4, cap: 10 }, new Date(2026, 11, 1, 9)).tone).toBe('ok')
  })
  it('synchro : erreur, jamais faite, ou trop ancienne', () => {
    const now = new Date('2026-12-15T10:00:00Z')
    expect(syncTone('2026-12-15T09:50:00Z', undefined, now)).toBe('ok')
    expect(syncTone(undefined, undefined, now)).toBe('warn')
    expect(syncTone('2026-12-13T09:00:00Z', undefined, now)).toBe('warn')
    expect(syncTone('2026-12-15T09:50:00Z', 'Erreur 401', now)).toBe('bad')
  })
})
