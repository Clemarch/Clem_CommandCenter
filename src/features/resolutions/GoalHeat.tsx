import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Resolution, ResolutionEntry } from '../../db/types'
import { Button } from '../../ui/primitives'
import { setResolutionGoal } from '../../domain/actions'
import { bestDays, goalProgress, heatmap, type Goal } from '../../domain/rules/goals'

const PER_LABEL: Record<Goal['per'], string> = { week: 'par semaine', month: 'par mois', year: 'par an' }
const TONE = { done: 'var(--c-ok)', ahead: 'var(--c-ok)', onTrack: 'var(--c-accent)', behind: 'var(--c-lv3)' }

/** Objectif chiffré : réglage + barre de progression (fait / attendu à ce jour). */
export function GoalCard({ r, entries, now }: { r: Resolution; entries: ResolutionEntry[]; now: Date }) {
  const [n, setN] = useState(String(r.goal?.n ?? 3))
  useEffect(() => { setN(String(r.goal?.n ?? 3)) }, [r.id, r.goal?.n])
  const g = r.goal ? goalProgress(entries, r.goal, now) : null
  return (
    <div className="card mt-3 p-3">
      <span className="text-[15px] font-semibold">Objectif</span>
      {!r.goal ? (
        <Button variant="tinted" className="mt-2 w-full" onClick={() => setResolutionGoal(r.id, { n: 3, per: 'week' })}>Fixer un objectif chiffré</Button>
      ) : (
        <>
          <div className="mt-2 flex items-center gap-2">
            <input type="number" inputMode="numeric" min={1} max={999} aria-label="Objectif" className="field num !w-20 text-center" value={n}
              onChange={(e) => { setN(e.target.value); const v = Number(e.target.value); if (v >= 1) void setResolutionGoal(r.id, { ...r.goal!, n: Math.min(999, Math.round(v)) }) }} />
            <select aria-label="Période" className="field flex-1" value={r.goal.per} onChange={(e) => setResolutionGoal(r.id, { ...r.goal!, per: e.target.value as Goal['per'] })}>
              {(Object.keys(PER_LABEL) as Goal['per'][]).map((p) => <option key={p} value={p}>{PER_LABEL[p]}</option>)}
            </select>
            <button className="tap shrink-0 text-[13px] text-ink-3" onClick={() => setResolutionGoal(r.id, undefined)}>Retirer</button>
          </div>
          {g && (
            <>
              <div className="relative mt-3 h-2.5 rounded-full bg-bg-3">
                <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${g.ratio * 100}%`, background: TONE[g.status] }} />
                <div className="absolute -inset-y-1 w-[2px] rounded bg-ink-3" style={{ left: `${Math.min(100, (g.expected / g.target) * 100)}%` }} title="attendu à ce jour" />
              </div>
              <p className="mt-1.5 text-[13px]" style={{ color: g.status === 'behind' ? 'var(--c-lv3)' : undefined }}>{g.label}</p>
            </>
          )}
        </>
      )}
    </div>
  )
}

const FILL = ['var(--c-bg-3)', 'color-mix(in srgb, var(--c-ok) 30%, transparent)', 'color-mix(in srgb, var(--c-ok) 55%, transparent)', 'color-mix(in srgb, var(--c-ok) 78%, transparent)', 'var(--c-ok)']

/** Heatmap sur 26 semaines (une case par jour, lundi en haut). */
export function Heatmap({ entries, now }: { entries: ResolutionEntry[]; now: Date }) {
  const cols = heatmap(entries, now, 26)
  const tip = bestDays(entries, now)
  const S = 11
  const G = 2
  return (
    <div className="card mt-3 p-3">
      <span className="text-[15px] font-semibold">6 derniers mois</span>
      <svg viewBox={`0 0 ${cols.length * (S + G)} ${7 * (S + G) + 12}`} className="mt-2 w-full" role="img" aria-label="Heatmap des entrées">
        {cols.map((col, w) => col.map((c, d) => c.future ? null : (
          <rect key={`${w}-${d}`} x={w * (S + G)} y={d * (S + G)} width={S} height={S} rx={2.5} fill={FILL[c.level]}>
            <title>{`${format(c.date, 'EEE d MMM', { locale: fr })} : ${c.n}`}</title>
          </rect>
        )))}
        {cols.map((col, w) => col[0].date.getDate() <= 7 ? <text key={`m${w}`} x={w * (S + G)} y={7 * (S + G) + 10} fontSize="8.5" fill="var(--c-ink-3)">{format(col[0].date, 'MMM', { locale: fr })}</text> : null)}
      </svg>
      {tip && <p className="mt-1 text-[12.5px] text-ink-3">{tip}</p>}
    </div>
  )
}
