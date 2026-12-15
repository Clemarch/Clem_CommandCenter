/**
 * V0.33 : « Où ça en est » en tête d'un projet : avancement, retard, suite (tâches et rendez-vous liés),
 * attente, documents. Calculé à l'ouverture à partir de ce que le Cockpit sait déjà : sans IA, toujours à jour.
 * V0.36 : la fin passée, le bilan du projet (fait, reste, notes) et deux gestes : clore, ou repousser la fin.
 */
import { addDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { updateProject } from '../../domain/actions'
import { useToast } from '../../ui/Toast'
import { Button } from '../../ui/primitives'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note, Project, Task } from '../../db/types'
import { useNav } from '../../app/nav'
import { describeSituation, situationOf, type SituationEvent } from '../../domain/situation'
import type { CalDraft } from '../../domain/calendar'

export function SituationCard({ project, tasks, notes, now }: { project: Project; tasks: Task[]; notes: Note[]; now: Date }) {
  const { push } = useNav()
  const toast = useToast()
  const events = useLiveQuery(async () => {
    const [cal, out] = await Promise.all([db.meta.get('calendar'), db.meta.get('calOut')])
    const ios = ((cal?.value as { events?: SituationEvent[] } | undefined)?.events ?? [])
    const mine = ((out?.value as CalDraft[] | undefined) ?? []).filter((d) => d.status !== 'remove')
    return [...ios, ...mine] as SituationEvent[]
  }, [], [] as SituationEvent[])
  const s = situationOf(project, { tasks, notes, events }, now)
  // Un projet vide n'a rien à raconter, sauf sa fin passée (V0.36 : le bilan propose de le clore)
  if (!tasks.length && !notes.length && !s.ended) return null
  return (
    <section className="card p-4" aria-label="Où ça en est">
      <div className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Où ça en est</div>
      <p className="mt-1 text-[15px] leading-snug">{describeSituation(project, s, now)}</p>
      {s.ended && <ProjectReview project={project} done={s.progress.done} total={s.progress.total} notes={notes.length} suggestEnd={s.suggestEnd} now={now} toast={toast} />}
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

/** Bilan d'un projet dont la date de fin est passée : ce qui a été fait, ce qui reste, et la suite d'un geste. */
function ProjectReview({ project, done, total, notes, suggestEnd, now, toast }: { project: Project; done: number; total: number; notes: number; suggestEnd?: string; now: Date; toast: ReturnType<typeof useToast> }) {
  const left = total - done
  const later = suggestEnd ? new Date(suggestEnd) : addDays(now, 7)
  later.setHours(0, 0, 0, 0)
  const close = async () => {
    const before = project.status
    await updateProject(project.id, { status: 'done' })
    toast.show(`${project.name} clos${left ? ` · ${left} tâche${left > 1 ? 's' : ''} restée${left > 1 ? 's' : ''} ouverte${left > 1 ? 's' : ''}` : ''}`, { undo: () => updateProject(project.id, { status: before }) })
  }
  const extend = async () => {
    const before = project.targetDate
    await updateProject(project.id, { targetDate: later.toISOString() })
    toast.show(`Fin repoussée au ${format(later, 'd MMMM', { locale: fr })}`, { undo: () => updateProject(project.id, { targetDate: before }) })
  }
  return (
    <div className="mt-2 rounded-xl bg-bg-3 p-3" aria-label="Bilan du projet">
      <p className="text-[13px] font-semibold text-ink-2">Bilan</p>
      <p className="num mt-0.5 text-[14px]">{done} tâche{done > 1 ? 's' : ''} faite{done > 1 ? 's' : ''} sur {total}{left ? `, ${left} ouverte${left > 1 ? 's' : ''}` : ', tout est fait'} · {notes} note{notes > 1 ? 's' : ''}</p>
      <div className="mt-2 flex gap-2">
        <Button variant="primary" className="flex-1 !py-2 text-[14px]" onClick={() => void close()}>Clore le projet</Button>
        <Button variant="tinted" className="flex-1 !py-2 text-[14px]" onClick={() => void extend()}>Repousser au {format(later, 'd MMM', { locale: fr })}</Button>
      </div>
    </div>
  )
}
