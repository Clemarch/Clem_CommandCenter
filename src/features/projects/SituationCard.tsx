/**
 * V0.33 : « Où ça en est » en tête d'un projet : avancement, retard, suite (tâches et rendez-vous liés),
 * attente, documents. Calculé à l'ouverture à partir de ce que le Cockpit sait déjà : sans IA, toujours à jour.
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note, Project, Task } from '../../db/types'
import { useNav } from '../../app/nav'
import { describeSituation, situationOf, type SituationEvent } from '../../domain/situation'
import type { CalDraft } from '../../domain/calendar'

export function SituationCard({ project, tasks, notes, now }: { project: Project; tasks: Task[]; notes: Note[]; now: Date }) {
  const { push } = useNav()
  const events = useLiveQuery(async () => {
    const [cal, out] = await Promise.all([db.meta.get('calendar'), db.meta.get('calOut')])
    const ios = ((cal?.value as { events?: SituationEvent[] } | undefined)?.events ?? [])
    const mine = ((out?.value as CalDraft[] | undefined) ?? []).filter((d) => d.status !== 'remove')
    return [...ios, ...mine] as SituationEvent[]
  }, [], [] as SituationEvent[])
  if (!tasks.length && !notes.length) return null
  const s = situationOf(project, { tasks, notes, events }, now)
  return (
    <section className="card p-4" aria-label="Où ça en est">
      <div className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Où ça en est</div>
      <p className="mt-1 text-[15px] leading-snug">{describeSituation(project, s, now)}</p>
      {s.alerts.length > 0 && <p className="mt-1.5 text-[13.5px] font-semibold text-imp">⚠️ {s.alerts.join(' · ')}</p>}
      {(s.late.length > 0 || s.next.length > 0 || s.waiting.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {s.late.slice(0, 2).map((t) => <button key={t.id} className="rounded-full bg-imp/10 px-2.5 py-1 text-[12.5px] text-imp" onClick={() => push({ kind: 'task', id: t.id })}>⏰ {t.title}</button>)}
          {s.next.slice(0, 3).map((x) => (
            <button key={x.id} className="rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px] text-ink-2" disabled={x.kind !== 'task'} onClick={() => x.kind === 'task' && push({ kind: 'task', id: x.id })}>
              {x.kind === 'event' ? '📅' : '→'} {x.title}
            </button>
          ))}
          {s.waiting.slice(0, 2).map((t) => <button key={t.id} className="rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px] text-ink-2" onClick={() => push({ kind: 'task', id: t.id })}>⏳ {t.title}</button>)}
        </div>
      )}
    </section>
  )
}
