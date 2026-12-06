import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { SNOOZE_LABEL, snoozeTarget, type SnoozeKind } from '../../domain/rules/snooze'
import { relDay } from '../../lib/format'
import type { Task } from '../../db/types'

export function SnoozeSheet({ task, onClose, onPick }: { task: Task | null; onClose: () => void; onPick: (k: SnoozeKind) => void }) {
  const now = new Date()
  return (
    <Sheet open={!!task} onClose={onClose} title="Reporter, sans culpabilité">
      {task && <p className="mb-3 px-1 text-[15px] text-ink-2 line-clamp-2">{task.title}</p>}
      <div className="grid grid-cols-3 gap-2 pb-2">
        {(['+1h', 'tomorrow', 'later'] as SnoozeKind[]).map((k) => (
          <Button key={k} className="h-16 flex-col !gap-0.5" onClick={() => onPick(k)}>
            <span className="text-[16px] font-semibold">{SNOOZE_LABEL[k]}</span>
            <span className="text-[11.5px] text-ink-3">{relDay(snoozeTarget(k, now).toISOString(), now)}</span>
          </Button>
        ))}
      </div>
      {task && task.snoozeCount > 0 && <p className="num px-1 pb-1 text-[12px] text-ink-3">Déjà reportée {task.snoozeCount} fois. C’est normal.</p>}
    </Sheet>
  )
}
