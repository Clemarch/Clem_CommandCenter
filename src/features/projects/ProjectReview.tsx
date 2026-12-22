import { addDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Project } from '../../db/types'
import { updateProject } from '../../domain/actions'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

/** Bilan d'un projet dont la date de fin est passée : ce qui a été fait, ce qui reste, et la suite d'un geste. */
export function ProjectReview({ project, done, total, notes, suggestEnd, now }: { project: Project; done: number; total: number; notes: number; suggestEnd?: string; now: Date }) {
  const toast = useToast()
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
    <div className="card p-4" aria-label="Bilan du projet">
      <p className="text-[19px] leading-tight font-bold tracking-tight">Bilan</p>
      <p className="num mt-1 text-[15px]">{done} tâche{done > 1 ? 's' : ''} faite{done > 1 ? 's' : ''} sur {total}{left ? `, ${left} ouverte${left > 1 ? 's' : ''}` : ', tout est fait'} · {notes} note{notes > 1 ? 's' : ''}</p>
      <div className="mt-3 flex gap-2">
        <Button variant="primary" className="flex-1 !py-2 text-[14px]" onClick={() => void close()}>Clore le projet</Button>
        <Button variant="tinted" className="flex-1 !py-2 text-[14px]" onClick={() => void extend()}>Repousser au {format(later, 'd MMM', { locale: fr })}</Button>
      </div>
    </div>
  )
}
