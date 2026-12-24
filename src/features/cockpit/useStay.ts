import { useCallback, useEffect, useRef, useState } from 'react'
import type { Task } from '../../db/types'

type Levels = Pick<Task, 'importance' | 'importanceSource' | 'urgency' | 'urgencySource'>
/** Le temps de toucher plusieurs fois une pastille, ou celles d'une autre tâche. */
const SETTLE_MS = 4000

/**
 * Régler l'importance ou l'urgence change la place d'une tâche dans la liste : elle partait sous le doigt à chaque toucher.
 * Tant que les réglages continuent, `place` rend la tâche avec ses niveaux de départ, pour la ranger au même endroit ;
 * après 4 s sans toucher, elle rejoint sa vraie place et `onSettle` reçoit l'ancienne version, pour dire où elle est allée.
 */
export function useStay(onSettle?: (before: Array<{ id: string; levels: Levels }>) => void) {
  const [held, setHeld] = useState<ReadonlyMap<string, Levels>>(new Map())
  const ref = useRef(held)
  const timer = useRef<number | undefined>(undefined)
  const settle = useRef(onSettle)
  settle.current = onSettle
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const update = (next: ReadonlyMap<string, Levels>) => { ref.current = next; setHeld(next) }

  const hold = useCallback((t: Task) => {
    const { importance, importanceSource, urgency, urgencySource } = t
    if (!ref.current.has(t.id)) update(new Map(ref.current).set(t.id, { importance, importanceSource, urgency, urgencySource }))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const before = [...ref.current].map(([id, levels]) => ({ id, levels }))
      update(new Map())
      settle.current?.(before)
    }, SETTLE_MS)
  }, [])
  const place = (t: Task): Task => (held.has(t.id) ? { ...t, ...held.get(t.id)! } : t)
  return { hold, place }
}
