import { useState } from 'react'
import type { Level, Task } from '../../db/types'
import { completeTask, logThreadSession, setTaskLevel, snoozeTask } from '../../domain/actions'
import type { SnoozeKind } from '../../domain/rules/snooze'
import { useToast } from '../../ui/Toast'
import { useNav } from '../../app/nav'

export function useTaskActions() {
  const toast = useToast()
  const { push } = useNav()
  const [snoozing, setSnoozing] = useState<Task | null>(null)
  return {
    snoozing,
    setSnoozing,
    complete: async (t: Task) => {
      if (t.kind === 'thread') {
        toast.show('Séance notée · le fil repart', { undo: await logThreadSession(t.id) })
        return
      }
      const r = await completeTask(t.id)
      toast.show(r.nextId ? 'Fait · prochaine occurrence planifiée' : 'Fait', { undo: r.undo })
    },
    snooze: async (k: SnoozeKind) => {
      if (!snoozing) return
      const t = snoozing
      setSnoozing(null)
      const r = await snoozeTask(t.id, k)
      if (r.warning) toast.show(`Reportée ${r.warning}`, { undo: r.undo })
      else if (r.drifted) toast.show('Reportée · elle part à la dérive, sans pression', { undo: r.undo })
      else if (r.askSplit) toast.show('5e report : la découper en plus petit ?', { action: { label: 'Ouvrir', run: () => push({ kind: 'task', id: t.id }) } })
      else toast.show('Reportée', { undo: r.undo })
    },
    level: (t: Task, axis: 'importance' | 'urgency', l: Level) => setTaskLevel(t.id, axis, l),
    open: (t: Task) => push({ kind: 'task', id: t.id }),
  }
}
