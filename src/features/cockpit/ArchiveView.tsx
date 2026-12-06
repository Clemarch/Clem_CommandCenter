import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, SectionTitle, Empty, Button } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { reviveTask } from '../../domain/actions'
import { ago } from '../../lib/format'
import type { Task } from '../../db/types'

export function ArchiveView() {
  const { pop, push } = useNav()
  const ghosts = useLiveQuery(() => db.tasks.where('status').equals('ghost').filter((t) => !t.deletedAt).toArray(), [], [] as Task[])
  const done = useLiveQuery(async () => (await db.tasks.where('status').equals('done').filter((t) => !t.deletedAt).toArray()).sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '')).slice(0, 50), [], [] as Task[])
  const row = (t: Task, revive: boolean) => (
    <div key={t.id} className="card flex items-center gap-3 px-4 py-3">
      <button className="min-w-0 flex-1 text-left" onClick={() => push({ kind: 'task', id: t.id })}>
        <div className="truncate text-[15px]">{t.title}</div>
        <div className="text-[12px] text-ink-3">{revive ? `archivée ${ago(t.updatedAt)}` : `faite ${ago(t.completedAt ?? t.updatedAt)}`}</div>
      </button>
      {revive && <Button onClick={() => reviveTask(t.id)}>Réactiver</Button>}
    </div>
  )
  return (
    <>
      <Header title="Archives" kicker="Rien n’est perdu" onBack={pop} />
      <div className="px-4">
        <SectionTitle count={ghosts.length}>Fantômes</SectionTitle>
        <div className="space-y-2">{ghosts.length ? ghosts.map((t) => row(t, true)) : <Empty>Aucun fantôme.</Empty>}</div>
        <SectionTitle count={done.length}>Faites récemment</SectionTitle>
        <div className="space-y-2">{done.length ? done.map((t) => row(t, false)) : <Empty>Rien encore.</Empty>}</div>
      </div>
    </>
  )
}
