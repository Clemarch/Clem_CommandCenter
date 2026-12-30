import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Empty, Button } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { reviveTask } from '../../domain/actions'
import { ago } from '../../lib/format'
import type { Task } from '../../db/types'

/** Les tâches archivées en douceur. Les tâches faites ont leur page (DoneView, V0.97). */
export function ArchiveView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const ghosts = useLiveQuery(() => db.tasks.where('status').equals('ghost').filter((t) => !t.deletedAt).toArray(), [], [] as Task[])
  return (
    <>
      <Header title="Tâches fantômes" kicker="Rien n’est perdu" onBack={pop} />
      <div className="space-y-2 px-4">
        {ghosts.length ? ghosts.map((t) => (
          <div key={t.id} className="card flex items-center gap-3 px-4 py-3">
            <button className="min-w-0 flex-1 text-left" onClick={() => push({ kind: 'task', id: t.id })}>
              <div className="wrap-anywhere text-[15px]">{t.title}</div>
              <div className="text-[12px] text-ink-3">archivée {ago(t.updatedAt)}</div>
            </button>
            <Button onClick={async () => toast.show('De nouveau à faire', { undo: await reviveTask(t.id) })}>Réactiver</Button>
          </div>
        )) : <Empty>Aucune tâche fantôme.</Empty>}
      </div>
    </>
  )
}
