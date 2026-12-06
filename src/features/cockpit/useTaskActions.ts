import { useState } from 'react'
import type { Task } from '../../db/types'
import { completeTask, snoozeTask, toggleTaskFlag } from '../../domain/actions'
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
      const r = await completeTask(t.id)
      toast.show(r.nextId ? 'Fait · prochaine occurrence planifiée' : 'Fait', { undo: r.undo })
    },
    snooze: async (k: SnoozeKind) => {
      if (!snoozing) return
      const t = snoozing
      setSnoozing(null)
      const r = await snoozeTask(t.id, k)
      if (r.drifted) toast.show('Reportée · elle part à la dérive, sans pression', { undo: r.undo })
      else if (r.askSplit) toast.show('5e report : la découper en plus petit ?', { action: { label: 'Ouvrir', run: () => push({ kind: 'task', id: t.id }) } })
      else toast.show('Reportée', { undo: r.undo })
    },
    flag: (t: Task, f: 'important' | 'urgent') => toggleTaskFlag(t.id, f),
    open: (t: Task) => push({ kind: 'task', id: t.id }),
  }
}
