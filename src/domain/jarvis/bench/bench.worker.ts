/** Un couloir du banc d'essai, dans son propre fil : sa base, son horloge et son réseau ne touchent pas l'app. */
import { CockpitDB, db as realDb } from '../../../db/schema'
import { useDb } from '../../actions'
import { BENCH_NOW, type BenchCase } from './cases'
import { copyMine, guardedFetch, runCase, type LaneFail, type LaneOpts } from './lane'

interface Scope { onmessage: ((e: MessageEvent) => void) | null; postMessage: (m: unknown) => void; fetch: typeof fetch; Date: DateConstructor }
const scope = self as unknown as Scope

const RealDate = Date
let shift = 0
class BenchDate extends RealDate {
  constructor(...a: unknown[]) { super(...((a.length ? a : [RealDate.now() + shift]) as [number])) }
  static now() { return RealDate.now() + shift }
}

const seen: { ai: number; fail?: LaneFail } = { ai: 0 }
let current: BenchCase | null = null
let opts: LaneOpts | null = null

scope.onmessage = (e: MessageEvent) => {
  const m = e.data as { init?: { lane: number; cfg: LaneOpts['cfg']; engine: LaneOpts['engine'] }; run?: BenchCase }
  if (m.init) {
    const real = scope.fetch.bind(self)
    scope.fetch = guardedFetch(real, () => current, seen)
    scope.Date = BenchDate as unknown as DateConstructor
    useDb(new CockpitDB(`cockpit-bench-${m.init.lane}`))
    opts = {
      cfg: m.init.cfg, engine: m.init.engine, mine: (to, before) => copyMine(realDb, to, before),
      clock: (at) => { const t = at ? RealDate.parse(at) : BENCH_NOW().getTime(); shift = t - RealDate.now() },
    }
  } else if (m.run && opts) {
    current = m.run
    void runCase(m.run, opts, seen).then((result) => scope.postMessage({ result }), (err: unknown) => scope.postMessage({ result: { id: m.run!.id, action: false, right: 0, asked: 0, wrong: [], got: [], ms: 0, ai: 0, sure: false, fail: 'bug', said: String(err).slice(0, 200) } }))
  }
}

