/**
 * V0.50 (vague 4) : dans Suivi, « Où va ton temps » (projets et suivis face à leurs objectifs) et le journal de vie
 * (une ligne par jour, sans rien écrire). Tout est calculé sur l'iPhone, sans IA.
 */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { SectionTitle } from '../../ui/primitives'
import { loadLife } from '../../domain/life/lifeData'
import { lifeJournal, timeShare, type DayLog, type TimeShare } from '../../domain/life/past'

const h = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}` : `${m} min`)

export function TimeShareCard() {
  const [days, setDays] = useState(7)
  // Recalculé quand une tâche, un suivi ou l'agenda change
  const sig = useLiveQuery(async () => `${await db.tasks.count()}|${await db.resolutionEntries.count()}|${await db.events.count()}`, [], '')
  const rows = useLiveQuery(async () => timeShare(await loadLife(new Date(), 40), new Date(), days), [days, sig], [] as TimeShare[])
  const projects = rows.filter((r) => r.kind === 'project')
  const res = rows.filter((r) => r.kind === 'resolution')
  if (!projects.length && !res.length) return null
  const max = Math.max(1, ...projects.map((p) => p.minutes))
  return (
    <>
      <SectionTitle right={<button className="tap text-[13.5px] text-accent" onClick={() => setDays(days === 7 ? 30 : 7)}>{days === 7 ? '30 jours' : '7 jours'}</button>}>Où va ton temps · {days} j</SectionTitle>
      <div className="card space-y-2 p-4">
        {projects.slice(0, 6).map((p) => (
          <div key={p.name}>
            <div className="flex items-baseline justify-between gap-2 text-[14px]"><span className="wrap-anywhere">{p.name}</span><span className="num shrink-0 text-ink-3">{h(p.minutes)}</span></div>
            <div className="mt-1 h-1.5 rounded-full bg-bg-3"><div className="h-1.5 rounded-full bg-accent" style={{ width: `${(p.minutes / max) * 100}%` }} /></div>
          </div>
        ))}
        {res.length > 0 && (
          <div className={`flex flex-wrap gap-1.5 ${projects.length ? 'pt-1' : ''}`}>
            {res.map((r) => {
              const behind = r.goalPerWeek !== undefined && (r.doneCount ?? 0) < r.goalPerWeek
              return <span key={r.name} className={`num rounded-full px-2.5 py-1 text-[12.5px] ${behind ? 'bg-urg/10 text-urg' : 'bg-bg-3'}`}>{r.name} {r.doneCount ?? 0}{r.goalPerWeek ? `/${r.goalPerWeek}` : ''}</span>
            })}
          </div>
        )}
        <p className="text-[12px] text-ink-3">Focus sur les tâches d’un projet, tâches faites avec leur durée, rendez-vous dont le titre nomme le projet. Les suivis : fait sur objectif.</p>
      </div>
    </>
  )
}

export function JournalCard() {
  const [all, setAll] = useState(false)
  const sig = useLiveQuery(async () => `${await db.tasks.count()}|${await db.resolutionEntries.count()}|${await db.notes.count()}|${await db.events.count()}`, [], '')
  const logs = useLiveQuery(async () => lifeJournal(await loadLife(new Date(), 40), new Date(), 14), [sig], [] as DayLog[])
  const shown = logs.filter((l, i) => i === 0 || !l.empty).slice(0, all ? 14 : 4)
  if (!logs.length) return null
  return (
    <>
      <SectionTitle right={logs.length > 4 ? <button className="tap text-[13.5px] text-accent" onClick={() => setAll(!all)}>{all ? 'Moins' : '14 jours'}</button> : undefined}>Journal de vie</SectionTitle>
      <div className="card divide-y divide-line px-4">
        {shown.map((l) => (
          <div key={l.day.toISOString()} className="py-2.5">
            <div className="kicker !text-[11.5px]">{format(l.day, 'EEEE d MMMM', { locale: fr })}</div>
            <p className={`mt-0.5 text-[14px] leading-snug ${l.empty ? 'text-ink-3' : ''}`}>{l.line}</p>
          </div>
        ))}
      </div>
      <p className="px-1 pt-1.5 text-[12px] text-ink-3">Tiré de ce qui s’est passé : rendez-vous, tâches faites, focus, suivis, notes. Demande à Jarvis « qu’est-ce que j’ai fait mardi ? » ou « quand suis-je allé chez le dentiste ? ».</p>
    </>
  )
}
