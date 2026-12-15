import { describe, expect, it } from 'vitest'
import { readLaunches, startupStats, type Launch } from './perf'

const l = (ms: number, v = '0.40.0'): Launch => ({ at: '2026-12-15T10:00:00Z', ms, v })

describe('V0.40 : mesure du démarrage', () => {
  it('médiane et voyant', () => {
    expect(startupStats([])).toBeNull()
    expect(startupStats([l(600), l(900), l(800)])).toMatchObject({ median: 800, last: 800, n: 3, tone: 'ok' })
    expect(startupStats([l(2000), l(1800)])?.tone).toBe('warn')
    expect(startupStats([l(3500)])?.tone).toBe('bad')
  })

  it('prévient quand la nouvelle version démarre nettement plus lentement', () => {
    const xs = [l(500, 'a'), l(520, 'a'), l(510, 'a'), l(800, 'b'), l(790, 'b'), l(810, 'b')]
    expect(startupStats(xs)).toMatchObject({ tone: 'bad', slower: { version: 'b' } })
    expect(startupStats([...xs.slice(0, 3), l(540, 'b'), l(530, 'b'), l(520, 'b')])?.slower).toBeUndefined()
  })

  it('ignore un stockage abîmé', () => {
    expect(readLaunches({ getItem: () => '{oops' })).toEqual([])
    expect(readLaunches({ getItem: () => JSON.stringify([l(1), { ms: 'x' }]) })).toHaveLength(1)
  })
})
