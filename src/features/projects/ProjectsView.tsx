import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Project } from '../../db/types'
import { Header, Button, SectionTitle, Empty } from '../../ui/primitives'
import { IconChevron } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { createList, createProject } from '../../domain/actions'
import { useAttachmentUrl } from '../../ui/Attachment'

function ProjectThumb({ p }: { p: Project }) {
  const { url } = useAttachmentUrl(p.coverAttachmentId)
  if (url) return <img src={url} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
  return <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-bg-3 text-[22px]">{p.emoji ?? '◆'}</span>
}

const d = (iso: string) => format(new Date(iso), 'd MMM yy', { locale: fr })
export function projectDates(p: Project): string {
  if (p.startDate && p.targetDate) return `${d(p.startDate)} → ${d(p.targetDate)}`
  if (p.startDate) return `dès le ${d(p.startDate)}`
  if (p.targetDate) return `fin ${d(p.targetDate)}`
  return ''
}

export const STATUS_LABEL: Record<Project['status'], string> = { idea: 'Idée', active: 'En cours', paused: 'En pause', done: 'Terminé' }

/** Onglet « Projets » : les projets en haut, puis les listes. */
export function ProjectsView() {
  const { push } = useNav()
  const projects = useLiveQuery(async () => {
    const ps = (await db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray())
    return Promise.all(ps.map(async (p) => {
      const tasks = await db.tasks.where('projectId').equals(p.id).filter((t) => !t.deletedAt && t.kind === 'task').toArray()
      return { ...p, total: tasks.length, done: tasks.filter((t) => t.status === 'done').length }
    }))
  }, [], [])
  const lists = useLiveQuery(async () => {
    const ls = await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()
    return Promise.all(ls.map(async (l) => ({ ...l, open: await db.listItems.where('listId').equals(l.id).filter((i) => !i.done && !i.deletedAt).count() })))
  }, [], [])
  const [adding, setAdding] = useState<'project' | 'list' | null>(null)
  const [name, setName] = useState('')
  const [showDone, setShowDone] = useState(false)

  const submit = async () => {
    if (!name.trim()) return
    const kind = adding
    setName(''); setAdding(null)
    if (kind === 'project') push({ kind: 'project', id: await createProject({ name }) })
    else push({ kind: 'list', id: await createList(name) })
  }
  const live = projects.filter((p) => p.status !== 'done')
  const done = projects.filter((p) => p.status === 'done')

  const addForm = (kind: 'project' | 'list') => adding === kind ? (
    <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <input autoFocus className="field" placeholder={kind === 'project' ? 'Ex. Voyage Thaïlande' : 'Nom de la liste'} value={name} onChange={(e) => setName(e.target.value)} />
      <Button variant="primary" type="submit">Créer</Button>
    </form>
  ) : null

  return (
    <>
      <Header title="Projets" kicker="Et tes listes" />
      <div className="px-4">
        <SectionTitle count={live.length} right={<Button variant="ghost" className="-my-3 !px-2" onClick={() => { setAdding('project'); setName('') }}>＋ Projet</Button>}>Projets</SectionTitle>
        {addForm('project')}
        <div className="mt-2 space-y-2">
          {live.length === 0 && !adding && <Empty>Un projet regroupe tâches, notes et listes autour d’un sujet (un voyage, un déménagement…).</Empty>}
          {live.map((p) => (
            <button key={p.id} onClick={() => push({ kind: 'project', id: p.id })} className="card flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
              <ProjectThumb p={p} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[17px] font-semibold tracking-tight">{p.name}</span>
                <span className="num block text-[13px] text-ink-3">{STATUS_LABEL[p.status]}{projectDates(p) && ` · ${projectDates(p)}`}{p.total > 0 && ` · ${p.done}/${p.total} tâches`}</span>
                {p.total > 0 && <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-bg-3"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} /></span>}
              </span>
              <IconChevron className="text-ink-3" />
            </button>
          ))}
          {done.length > 0 && <button className="px-1 text-[14px] text-accent" onClick={() => setShowDone((v) => !v)}>{showDone ? 'Masquer' : 'Voir'} les projets terminés ({done.length})</button>}
          {showDone && done.map((p) => (
            <button key={p.id} onClick={() => push({ kind: 'project', id: p.id })} className="card flex w-full items-center gap-3 px-4 py-3 text-left opacity-70">
              <span className="text-[18px]">{p.emoji ?? '◆'}</span><span className="flex-1 truncate">{p.name}</span><IconChevron className="text-ink-3" />
            </button>
          ))}
        </div>

        <SectionTitle count={lists.length} right={<Button variant="ghost" className="-my-3 !px-2" onClick={() => { setAdding('list'); setName('') }}>＋ Liste</Button>}>Listes</SectionTitle>
        {addForm('list')}
        <div className="card mt-2 divide-y divide-line overflow-hidden">
          {lists.map((l) => (
            <button key={l.id} onClick={() => push({ kind: 'list', id: l.id })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:bg-bg-3">
              <span className="flex-1 text-[17px]">{l.name}</span>
              <span className="num text-[15px] text-ink-3">{l.open}</span>
              <IconChevron className="text-ink-3" />
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
