import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { SNOOZE_LABEL, snoozeTarget, type SnoozeKind } from '../../domain/rules/snooze'
import { limitWarning } from '../../domain/rules/limit'
import { relDay } from '../../lib/format'
import type { Task } from '../../db/types'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'

export function SnoozeSheet({ task, onClose, onPick }: { task: Task | null; onClose: () => void; onPick: (k: SnoozeKind) => void }) {
  const now = new Date()
  const laterDays = useLiveQuery(async () => (await db.meta.get('laterDays'))?.value as number | undefined, [])
  const kinds: SnoozeKind[] = ['+1h', 'tomorrow', 'later']
  const over = task ? kinds.filter((k) => limitWarning(task, snoozeTarget(k, now, laterDays), now)) : []
  return (
    <Sheet open={!!task} onClose={onClose} title="Reporter, sans culpabilité">
      {task && <p className="mb-3 px-1 text-[15px] text-ink-2 block wrap-anywhere">{task.title}</p>}
      <div className="grid grid-cols-3 gap-2 pb-2">
        {kinds.map((k) => (
          <Button key={k} className="h-16 flex-col !gap-0.5" onClick={() => onPick(k)}>
            <span className="text-[16px] font-semibold">{SNOOZE_LABEL[k]}</span>
            <span className="text-[11.5px] text-ink-3">{relDay(snoozeTarget(k, now, laterDays).toISOString(), now)}</span>
          </Button>
        ))}
      </div>
      {task?.hardDeadline && over.length > 0 && <p className="num px-1 pb-1 text-[12.5px] text-ink-2">Date limite {relDay(task.hardDeadline, now)} : {over.map((k) => `« ${SNOOZE_LABEL[k]} »`).join(' et ')} {over.length > 1 ? 'tombent' : 'tombe'} après.</p>}
      {task && task.snoozeCount > 0 && <p className="num px-1 pb-1 text-[12px] text-ink-3">Déjà reportée {task.snoozeCount} fois. C’est normal.</p>}
    </Sheet>
  )
}
