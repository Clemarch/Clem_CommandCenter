import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import { doneByDay, filterDone } from '../../domain/rules/done'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { Button, Empty, Header, SectionTitle } from '../../ui/primitives'
import { DoneRow } from './DoneRow'

const PAGE = 100

/** V0.97 : toutes les tâches faites, par jour. Rien n'est jamais effacé. */
export function DoneView() {
  const now = useNow()
  const { pop } = useNav()
  const [q, setQ] = useState('')
  const [project, setProject] = useState<string | null>(null)
  const [max, setMax] = useState(PAGE)
  const done = useLiveQuery(() => db.tasks.where('status').equals('done').filter((t) => !t.deletedAt).toArray(), [])
  const projects = useLiveQuery(async () => new Map((await db.projects.orderBy('order').toArray()).filter((p) => !p.deletedAt).map((p) => [p.id, `${p.emoji ? p.emoji + ' ' : ''}${p.name}`])), [], new Map<string, string>())
  const all: Task[] = done ?? []
  const used = [...projects].filter(([id]) => all.some((t) => t.projectId === id))
  const found = filterDone(all, q, project)
  let room = max
  const days = doneByDay(found, now).flatMap((d) => {
    const tasks = d.tasks.slice(0, room)
    room -= tasks.length
    return tasks.length ? [{ ...d, count: d.tasks.length, tasks }] : []
  })
  return (
    <>
      <Header title="Tâches faites" kicker={done && `${all.length} tâche${all.length > 1 ? 's' : ''}`} onBack={pop} />
      <div className="px-4">
        {all.length > 0 && <input type="search" aria-label="Chercher dans les tâches faites" className="field" placeholder="Chercher (mot, tag)…" value={q} onChange={(e) => { setQ(e.target.value); setMax(PAGE) }} />}
        {used.length > 0 && (
          <div className="-mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4 pb-1">
            {[['', 'Tout'], ...used, ['none', 'Sans projet']].map(([id, label]) => (
              <button key={id || 'all'} aria-pressed={(project ?? '') === id} onClick={() => { setProject(id || null); setMax(PAGE) }} className={`min-h-[36px] shrink-0 rounded-full px-3 text-[13.5px] ${(project ?? '') === id ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-2'}`}>{label}</button>
            ))}
          </div>
        )}
        {done && !all.length && <Empty>Aucune tâche faite pour l’instant.</Empty>}
        {all.length > 0 && !found.length && <Empty>Aucune tâche faite ne correspond.</Empty>}
        {days.map((d) => (
          <section key={d.key} aria-label={d.label}>
            <SectionTitle count={d.count}>{d.label}</SectionTitle>
            <div className="card divide-y divide-line">{d.tasks.map((t) => <DoneRow key={t.id} task={t} projectName={t.projectId ? projects.get(t.projectId) : undefined} />)}</div>
          </section>
        ))}
        {found.length > max && <Button className="mt-4 w-full" onClick={() => setMax(max + PAGE)}>Voir plus ({found.length - max})</Button>}
      </div>
    </>
  )
}
