import { useRef, useState } from 'react'
import { format, formatDistanceToNowStrict } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Level, Task } from '../../db/types'
import { LevelChip } from '../../ui/primitives'
import { IconCheck, IconClock, IconRepeat, IconThread, IconPlus } from '../../ui/icons'
import { relDay } from '../../lib/format'
import { quietUntil, sectionOf, threadDays } from '../../domain/rules/matrix'
import { describeRecurrence } from '../../domain/rules/recurrence'

export function contextLine(t: Task, now: Date): string | undefined {
  if (t.kind === 'thread') {
    if (sectionOf(t, now) === 'threads') return `En retard · ${threadDays(t, now)} j sans séance`
    if (t.dueAt && new Date(t.dueAt) > now) return `Revient ${relDay(t.dueAt, now)}`
    return t.lastSessionAt ? `Dernière séance ${formatDistanceToNowStrict(new Date(t.lastSessionAt), { locale: fr, addSuffix: true })}` : 'Pas encore de séance'
  }
  if (t.dueAt && new Date(t.dueAt) > now && t.dueAt !== t.hardDeadline) {
    // V0.69 : un report ne cache plus la date limite
    const limit = t.hardDeadline ? ` · ${new Date(t.hardDeadline) < now ? 'limite passée' : 'limite'} ${relDay(t.hardDeadline, now)}` : ''
    return `Revient ${relDay(t.dueAt, now)}${limit}`
  }
  if (t.hardDeadline) {
    const quiet = quietUntil(t, now)
    return `${new Date(t.hardDeadline) < now ? 'Limite passée' : 'Limite'} ${relDay(t.hardDeadline, now)}${quiet ? ` · remonte le ${format(quiet, 'd MMM', { locale: fr })}` : ''}`
  }
  if (t.windowStart && new Date(t.windowStart) > now) return `Fenêtre dès ${relDay(t.windowStart, now)}`
  if (t.windowEnd) return `Fenêtre jusqu’à ${relDay(t.windowEnd, now)}`
  if (t.recurrence) return describeRecurrence(t.recurrence)
  return undefined
}

const THRESHOLD = 84

export interface TaskCardProps {
  task: Task
  now: Date
  projectName?: string
  onOpen: () => void
  onComplete: () => void
  onSnooze: () => void
  onLevel: (axis: 'importance' | 'urgency', l: Level) => void
}

export function TaskCard({ task, now, projectName, onOpen, onComplete, onSnooze, onLevel }: TaskCardProps) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; locked?: 'h' | 'v' } | null>(null)
  const moved = useRef(false)
  const isThread = task.kind === 'thread'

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

  const ctx = [projectName, contextLine(task, now)].filter(Boolean).join(' · ')
  const progress = Math.min(1, Math.abs(dx) / THRESHOLD)
  return (
    <div className="relative overflow-hidden rounded-[var(--radius-card)]">
      {dx !== 0 && (
        <div className="absolute inset-0 flex items-center justify-between px-5 font-semibold text-white" style={{ background: dx > 0 ? `color-mix(in srgb, var(--c-ok) ${40 + progress * 60}%, transparent)` : `color-mix(in srgb, var(--c-imp) ${40 + progress * 60}%, transparent)` }}>
          <span className="flex items-center gap-2">{dx > 0 && <><IconCheck /> {isThread ? 'Séance' : 'Fait'}</>}</span>
          <span className="flex items-center gap-2">{dx < 0 && <>Reporter <IconClock /></>}</span>
        </div>
      )}
      <div
        className="card relative flex items-stretch"
        style={{ transform: `translateX(${dx}px)`, transition: start.current ? 'none' : 'transform 200ms cubic-bezier(0.2, 0.9, 0.3, 1)' }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <button aria-label={isThread ? 'Noter une séance' : 'Marquer comme fait'} onClick={onComplete} className="tap flex w-12 shrink-0 items-start justify-center pt-[15px]">
          {isThread
            ? <span className="flex h-[24px] w-[24px] items-center justify-center rounded-full bg-accent/12 text-accent"><IconPlus width={16} height={16} strokeWidth={2.6} /></span>
            : <span className="block h-[24px] w-[24px] rounded-full border-[1.8px] border-ink-3/70" />}
        </button>
        <div className="min-w-0 flex-1 py-3 pr-1" onClick={() => !moved.current && onOpen()}>
          <div className="flex items-start gap-1.5 text-[17px] leading-snug font-semibold tracking-tight break-words">
            {isThread && <IconThread width={18} height={18} className="mt-[3px] shrink-0 text-accent" aria-label="Fil continu" />}
            <span>{task.title}</span>
          </div>
          {ctx && <div className={`mt-0.5 block wrap-anywhere text-[13.5px] ${isThread && sectionOf(task, now) === 'threads' ? 'text-[color:var(--c-lv3)]' : 'text-ink-3'}`}>{ctx}</div>}
          {!isThread && (
            <div className="mt-2 flex items-center gap-2">
              <LevelChip axis="importance" level={task.importance} onChange={(l) => onLevel('importance', l)} />
              <LevelChip axis="urgency" level={task.urgency} auto={task.urgencySource === 'rule'} onChange={(l) => onLevel('urgency', l)} />
              {task.recurrence && <IconRepeat width={15} height={15} className="text-ink-3" aria-label="Récurrente" />}
              {task.snoozeCount >= 2 && <span className="num text-[12px] text-ink-3" title="Reports">×{task.snoozeCount}</span>}
              {task.waitingOn && <span className="max-w-[9rem] wrap-anywhere text-[12px] text-ink-3" title="En attente de quelqu’un">⏳ {task.waitingOn.who}</span>}
              {(task.blockedBy?.length ?? 0) > 0 && <span className="text-[12px] text-ink-3" title="Attend une autre tâche">⏳ attend</span>}
              {task.parentId && <span className="num text-[12px] text-ink-3" title="Étape d’une tâche découpée">étape {task.step ?? ''}</span>}
            </div>
          )}
        </div>
        <button aria-label="Reporter" onClick={onSnooze} className="tap flex w-12 shrink-0 items-start justify-center pt-3.5 text-ink-3">
          <IconClock />
        </button>
      </div>
    </div>
  )
}
