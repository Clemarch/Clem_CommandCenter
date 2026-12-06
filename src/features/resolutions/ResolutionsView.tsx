import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { startOfMonth, startOfWeek, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Resolution, ResolutionEntry } from '../../db/types'
import { Header, Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { incrementResolution, setResolutionStreak, undoEntry } from '../../domain/actions'
import { computeStreak, describeStreak, dueLabel, STREAK_PRESETS, type StreakState } from '../../domain/rules/streak'
import { useNow } from '../../app/lifecycle'
import { RelatedNotes } from '../../ui/RelatedNotes'

interface Row extends Resolution { total: number; week: number; month: number; entries: ResolutionEntry[]; fire?: StreakState }

function Fire({ fire, now }: { fire: StreakState; now: Date }) {
  if (fire.current === 0) return <div className="mt-0.5 text-[12.5px] text-ink-3">🔥 0{fire.best > 0 && ` · record ${fire.best}`} · un +1 relance la série</div>
  return (
    <div className="num mt-0.5 text-[12.5px]">
      <span className="font-semibold text-[#ff6b00]">🔥 {fire.current}</span>
      <span className="text-ink-3">{fire.doneThisPeriod ? ' · tenu ✓' : fire.dueBy ? ` · ${dueLabel(fire.dueBy, now)}` : ''}</span>
    </div>
  )
}

export function ResolutionsView() {
  const now = useNow()
  const toast = useToast()
  const [detail, setDetail] = useState<Row | null>(null)
  const [comment, setComment] = useState('')
  const rows = useLiveQuery(async () => {
    const rs = await db.resolutions.orderBy('order').filter((r) => !r.deletedAt).toArray()
    const w = startOfWeek(now, { weekStartsOn: 1 }).toISOString()
    const m = startOfMonth(now).toISOString()
    return Promise.all(rs.map(async (r) => {
      const entries = (await db.resolutionEntries.where('resolutionId').equals(r.id).toArray()).sort((a, b) => b.at.localeCompare(a.at))
      const sum = (since?: string) => entries.filter((e) => !since || e.at >= since).reduce((s, e) => s + e.delta, 0)
      return { ...r, total: sum(), week: sum(w), month: sum(m), entries, fire: r.streak ? computeStreak(entries, r.streak, now) : undefined }
    }))
  }, [now.toDateString()], [] as Row[])

  const plus = async (r: Row, c?: string) => {
    const entryId = await incrementResolution(r.id, 1, c)
    toast.show(`${r.name} +1`, { undo: () => undoEntry(entryId) })
  }
  const current = detail ? rows.find((r) => r.id === detail.id) ?? detail : null

  return (
    <>
      <Header title="Suivi" kicker="Où j’en suis" />
      <div className="space-y-2 px-4">
        {rows.map((r) => (
          <div key={r.id} className="card flex items-center gap-3 py-3 pr-3 pl-4">
            <button className="min-w-0 flex-1 text-left" onClick={() => { setDetail(r); setComment('') }}>
              <div className="text-[16.5px] font-semibold tracking-tight">{r.name}</div>
              <div className="num mt-0.5 text-[12.5px] text-ink-3">semaine {r.week} · mois {r.month}</div>
              {r.fire && <Fire fire={r.fire} now={now} />}
            </button>
            <span className="num w-14 text-right text-[30px] leading-none font-semibold tracking-tight">{r.total}</span>
            {r.autoTrack ? (
              <span className="w-14 text-center text-[11px] leading-tight text-ink-3">auto<br />1/jour</span>
            ) : (
              <button aria-label={`${r.name} +1`} onClick={() => plus(r)} className="num h-14 w-14 rounded-2xl bg-bg-3 text-[18px] font-semibold text-accent active:scale-95 border border-line">+1</button>
            )}
          </div>
        ))}
        <p className="px-1 pt-2 text-[12.5px] text-ink-3">Compteurs simples. Objectifs et graphiques arrivent en Phase 2.</p>
      </div>
      <Sheet open={!!current} onClose={() => setDetail(null)} title={current?.name}>
        {current && (
          <div className="pb-2">
            <p className="px-1 text-[14px] text-ink-2">{current.description}</p>
            <div className="card mt-3 p-3">
              <div className="flex items-baseline justify-between">
                <span className="text-[15px] font-semibold">Série 🔥</span>
                {current.fire && <span className="num text-[13px] text-ink-3">record {current.fire.best}</span>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Fréquence de la série">
                {STREAK_PRESETS.map((p) => {
                  const on = p.rule ? current.streak?.every === p.rule.every && current.streak?.unit === p.rule.unit : !current.streak
                  return <button key={p.label} type="button" aria-pressed={on} onClick={() => setResolutionStreak(current.id, p.rule)} className={`rounded-full px-3 py-1.5 text-[13.5px] ${on ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`}>{p.label}</button>
                })}
              </div>
              <p className="mt-2 text-[12.5px] text-ink-3">{current.streak
                ? `La flamme compte les périodes tenues d’affilée : au moins un +1 ${describeStreak(current.streak)}${current.streak.unit === 'week' ? ' (lundi → dimanche)' : ''}. Un trou plus long et elle repart de zéro ; le record reste.`
                : 'Choisis un rythme pour suivre une série (ex. sport tous les 2 jours, culture chaque semaine).'}</p>
            </div>
            {!current.autoTrack && (
              <form className="mt-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); await plus(current, comment); setComment('') }}>
                <input className="field" placeholder="Commentaire (facultatif)" value={comment} onChange={(e) => setComment(e.target.value)} />
                <Button variant="primary" type="submit">+1</Button>
              </form>
            )}
            <ul className="mt-4 max-h-[45dvh] space-y-1 overflow-y-auto">
              {current.entries.slice(0, 60).map((e) => (
                <li key={e.id} className="flex items-center gap-3 border-b border-line py-2 text-[14px]">
                  <span className="num w-24 shrink-0 text-ink-3">{format(new Date(e.at), 'd MMM HH:mm', { locale: fr })}</span>
                  <span className="flex-1 truncate">{e.comment ?? (e.delta > 0 ? '+1' : '−1')}</span>
                  <button className="tap -my-2 text-[12.5px] text-ink-3" onClick={() => undoEntry(e.id)}>Retirer</button>
                </li>
              ))}
              {current.entries.length === 0 && <li className="py-2 text-ink-3">Pas encore d’entrée.</li>}
            </ul>
            <RelatedNotes type="resolution" id={current.id} onNavigate={() => setDetail(null)} />
          </div>
        )}
      </Sheet>
    </>
  )
}
