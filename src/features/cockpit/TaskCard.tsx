import { useRef, useState } from 'react'
import type { Task } from '../../db/types'
import { FlagChip } from '../../ui/primitives'
import { IconCheck, IconClock, IconRepeat } from '../../ui/icons'
import { relDay } from '../../lib/format'
import { describeRecurrence } from '../../domain/rules/recurrence'

export function contextLine(t: Task, now: Date): string | undefined {
  if (t.dueAt && new Date(t.dueAt) > now) return `Revient ${relDay(t.dueAt, now)}`
  if (t.hardDeadline) return `${new Date(t.hardDeadline) < now ? 'Échéance passée' : 'Échéance'} ${relDay(t.hardDeadline, now)}`
  if (t.windowStart && new Date(t.windowStart) > now) return `Fenêtre dès ${relDay(t.windowStart, now)}`
  if (t.windowEnd) return `Fenêtre jusqu’à ${relDay(t.windowEnd, now)}`
  if (t.recurrence) return describeRecurrence(t.recurrence)
  return undefined
}

const THRESHOLD = 84

export function TaskCard({ task, now, onOpen, onComplete, onSnooze, onFlag }: {
  task: Task
  now: Date
  onOpen: () => void
  onComplete: () => void
  onSnooze: () => void
  onFlag: (f: 'important' | 'urgent') => void
}) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; locked?: 'h' | 'v' } | null>(null)
  const moved = useRef(false)

  const onTouchStart = (e: React.TouchEvent) => {
    start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    moved.current = false
  }
  const onTouchMove = (e: React.TouchEvent) => {
    const s = start.current
    if (!s) return
    const ddx = e.touches[0].clientX - s.x
    const ddy = e.touches[0].clientY - s.y
    if (!s.locked && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) s.locked = Math.abs(ddx) > Math.abs(ddy) ? 'h' : 'v'
    if (s.locked === 'h') { moved.current = true; setDx(Math.max(-140, Math.min(140, ddx))) }
  }
  const onTouchEnd = () => {
    if (dx > THRESHOLD) onComplete()
    else if (dx < -THRESHOLD) onSnooze()
    setDx(0)
    start.current = null
  }

  const ctx = contextLine(task, now)
  const progress = Math.min(1, Math.abs(dx) / THRESHOLD)
  return (
    <div className="relative overflow-hidden rounded-[var(--radius-card)]">
      {dx !== 0 && (
        <div className="absolute inset-0 flex items-center justify-between px-5" style={{ background: dx > 0 ? `rgba(127,181,138,${0.15 + progress * 0.35})` : `rgba(224,164,88,${0.15 + progress * 0.35})` }}>
          <span className="flex items-center gap-2 text-ok">{dx > 0 && <><IconCheck /> Fait</>}</span>
          <span className="flex items-center gap-2 text-accent">{dx < 0 && <>Reporter <IconClock /></>}</span>
        </div>
      )}
      <div
        className="card relative flex items-stretch"
        style={{ transform: `translateX(${dx}px)`, transition: start.current ? 'none' : 'transform 160ms ease-out' }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <button aria-label="Marquer comme fait" onClick={onComplete} className="tap flex w-12 shrink-0 items-start justify-center pt-4">
          <span className="block h-[22px] w-[22px] rounded-full border-2 border-ink-3" />
        </button>
        <div className="min-w-0 flex-1 py-3 pr-1" onClick={() => !moved.current && onOpen()}>
          <div className="text-[16.5px] leading-snug font-medium break-words">{task.title}</div>
          {ctx && <div className="mt-0.5 truncate text-[13px] text-ink-2">{ctx}</div>}
          <div className="mt-2 flex items-center gap-2">
            <FlagChip small kind="imp" on={task.important} onClick={() => onFlag('important')} />
            <FlagChip small kind="urg" on={task.urgent} onClick={() => onFlag('urgent')} />
            {task.recurrence && <IconRepeat width={15} height={15} className="text-ink-3" aria-label="Récurrente" />}
            {task.snoozeCount >= 2 && <span className="num text-[12px] text-ink-3" title="Reports">×{task.snoozeCount}</span>}
          </div>
        </div>
        <button aria-label="Reporter" onClick={onSnooze} className="tap flex w-12 shrink-0 items-start justify-center pt-3.5 text-ink-3">
          <IconClock />
        </button>
      </div>
    </div>
  )
}
