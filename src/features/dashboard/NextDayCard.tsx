import { useState } from 'react'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import { useWatched } from '../../lib/useWatched'
import { prepDay, prepTarget, type Prep, type PrepKind } from '../../domain/jarvis/tomorrow'

const ICON: Record<PrepKind, [string, string]> = {
  ride: ['🕗', 'Départ'], first: ['🕗', 'Premier rendez-vous'], ticket: ['🎫', 'Billet'], weather: ['🌤️', 'Météo'], sleep: ['🛏️', 'Nuit'], address: ['📍', 'Adresse'], cash: ['💶', 'Argent liquide'], task: ['✅', 'À faire'],
}
const FIRST = 4

/** V0.79 : en voyage, le lendemain préparé dès 16 h, et relu le matin même. Tout est sur l'iPhone, lisible sans réseau. */
export function NextDayCard({ now }: { now: Date }) {
  const { push } = useNav()
  const [all, setAll] = useState(false)
  const date = prepTarget(now)
  const prep = useWatched(() => Promise.all([db.tasks.toArray(), db.meta.bulkGet(['trips', 'calendar', 'docs', 'prepWeather'])]), async () => (date ? prepDay(date, now) : null), [date], null as Prep | null)
  if (!date || !prep?.lines.length || prep.date !== date) return null
  const today = now.getHours() < 10
  const lines = all ? prep.lines : prep.lines.slice(0, FIRST)
  return (
    <section aria-label="Préparer le lendemain" className="card mt-3 px-4 py-3">
      <h2 className="text-[16px] leading-snug font-semibold">{today ? 'Aujourd’hui' : 'Demain'}{prep.place ? ` à ${prep.place}` : ''}</h2>
      <ul className="mt-1.5 space-y-1.5 text-[14.5px] leading-snug">
        {lines.map((l, i) => {
          const open = l.docId ? { kind: 'doc' as const, id: l.docId } : l.taskId ? { kind: 'task' as const, id: l.taskId } : null
          const body = <><span role="img" aria-label={ICON[l.kind][1]}>{ICON[l.kind][0]}</span><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{l.text}{open && ' ›'}</span></>
          return <li key={i}>{open ? <button className="flex min-h-[32px] w-full gap-2 text-left active:opacity-70" onClick={() => push(open)}>{body}</button> : <p className="flex gap-2">{body}</p>}</li>
        })}
      </ul>
      {prep.lines.length > FIRST && <button className="mt-1 min-h-[36px] text-[13.5px] font-semibold text-accent" onClick={() => setAll(!all)}>{all ? 'Réduire' : `Tout voir (${prep.lines.length})`}</button>}
    </section>
  )
}
