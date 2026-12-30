/** Prochain rendez-vous (V0.22) : le briefing de Jarvis (notes à relire, décisions passées, points ouverts), dans les 3 h. */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import { meetingBriefing } from '../../domain/jarvis/run'
import type { Briefing } from '../../domain/jarvis/briefing'

export function MeetingCard({ now }: { now: Date }) {
  const { push } = useNav()
  const sig = useLiveQuery(async () => {
    const m = await db.meta.bulkGet(['calendar', 'calOut'])
    return `${(m[0]?.value as { at?: string } | undefined)?.at ?? ''}|${JSON.stringify(m[1]?.value ?? '').length}`
  }, [], '')
  const [b, setB] = useState<Briefing | null>(null)
  useEffect(() => { let alive = true; void meetingBriefing(now, 180).then((x) => { if (alive) setB(x) }).catch(() => {}); return () => { alive = false } }, [sig, now])
  if (!b) return null
  const hm = (iso: string) => { const d = new Date(iso); return `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}` }
  return (
    <section className="card mt-5 p-4">
      <div className="kicker !text-[12px]">{b.minutesUntil <= 0 ? 'EN COURS' : b.minutesUntil < 60 ? `DANS ${b.minutesUntil} MIN` : `À ${hm(b.event.start)}`} · BRIEFING</div>
      <div className="mt-1 text-[18px] leading-tight font-semibold">{b.event.title}</div>
      {b.event.location && <div className="mt-0.5 text-[13.5px] text-ink-3">{b.event.location}</div>}
      {b.decisions.length > 0 && (
        <ul className="mt-2 space-y-1 text-[13.5px]">
          {b.decisions.slice(0, 3).map((d, i) => <li key={i} className="flex gap-1.5"><span className="shrink-0">✓</span><button className="text-left" onClick={() => push({ kind: 'note', id: d.noteId })}>{d.text}</button></li>)}
        </ul>
      )}
      {(b.notes.length > 0 || b.openTasks.length > 0) && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {b.notes.map((n) => <button key={n.id} onClick={() => push({ kind: 'note', id: n.id })} className="max-w-full rounded-2xl text-left wrap-anywhere bg-bg-3 px-2.5 py-1 text-[12.5px]">📝 {n.label}</button>)}
          {b.openTasks.map((t) => <button key={t.id} onClick={() => push({ kind: 'task', id: t.id })} className="max-w-full rounded-2xl text-left wrap-anywhere bg-accent/10 px-2.5 py-1 text-[12.5px] text-accent">☐ {t.label}</button>)}
        </div>
      )}
      {!b.notes.length && !b.openTasks.length && <p className="mt-2 text-[13px] text-ink-3">Rien de lié dans tes notes ou tâches : pense à noter ce qui en sort.</p>}
    </section>
  )
}
