import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import { reopenTask } from '../../domain/actions'
import { doneAt, recentDone } from '../../domain/rules/done'
import { relDay } from '../../lib/format'
import { useNav } from '../../app/nav'
import { IconCheck } from '../../ui/icons'
import { Button, Empty, SectionTitle } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

/** Une tâche faite : la coche la remet à faire, le titre ouvre sa fiche. `now` : dire aussi le jour, pas seulement l'heure. */
export function DoneRow({ task, projectName, now }: { task: Task; projectName?: string; now?: Date }) {
  const { push } = useNav()
  const toast = useToast()
  const at = doneAt(task)
  const reopen = async () => toast.show(`De nouveau à faire : ${task.title}`, { undo: await reopenTask(task.id) })
  return (
    <div className="flex items-stretch">
      <button aria-label={`Remettre à faire : ${task.title}`} onClick={() => void reopen()} className="tap flex w-12 shrink-0 items-start justify-center pt-[13px]">
        <span className="flex h-[24px] w-[24px] items-center justify-center rounded-full bg-ok text-white"><IconCheck width={15} height={15} strokeWidth={3} /></span>
      </button>
      <button className="min-w-0 flex-1 py-3 pr-4 text-left active:opacity-70" onClick={() => push({ kind: 'task', id: task.id })}>
        <span className="block wrap-anywhere text-[16px] leading-snug text-ink-2 line-through decoration-ink-3">{task.title}</span>
        <span className="num mt-0.5 block wrap-anywhere text-[13px] text-ink-3">{[now ? relDay(at, now) : format(new Date(at), 'HH:mm'), projectName].filter(Boolean).join(' · ')}</span>
      </button>
    </div>
  )
}

/** En bas de l'onglet Tâches : ce qui a été validé depuis 48 h, replié, et la porte vers tout l'historique. */
export function DoneSection({ now, projects, keep }: { now: Date; projects: Map<string, string>; keep: (t: Task) => boolean }) {
  const { push } = useNav()
  const [open, setOpen] = useState(false)
  const done = useLiveQuery(() => db.tasks.where('status').equals('done').filter((t) => !t.deletedAt).toArray(), [], [] as Task[])
  if (!done.length) return null
  const list = recentDone(done, now).filter(keep)
  return (
    <section aria-label="Faites depuis 48 h">
      <SectionTitle count={list.length} right={<button className="tap -my-3 text-[15px] text-accent" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Masquer' : 'Afficher'}</button>}>Faites depuis 48 h</SectionTitle>
      {open && (
        <>
          {list.length ? <div className="card divide-y divide-line">{list.map((t) => <DoneRow key={t.id} task={t} now={now} projectName={t.projectId ? projects.get(t.projectId) : undefined} />)}</div> : <Empty>Rien ces deux derniers jours.</Empty>}
          <Button variant="ghost" className="mt-1 w-full" onClick={() => push({ kind: 'done' })}>Tout l’historique</Button>
        </>
      )}
    </section>
  )
}
