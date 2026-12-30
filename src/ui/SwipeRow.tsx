import { useRef, useState, type ReactNode } from 'react'
import { IconCheck, IconClock } from './icons'
import { haptic } from '../lib/haptic'

const THRESHOLD = 84

/**
 * Ligne qu'on balaie (V0.19), comme dans Rappels : vers la droite = fait, vers la gauche = reporter.
 * Un toucher qui part du bord gauche est laissé au geste « retour ».
 */
export function SwipeRow({ children, onDone, onSnooze, doneLabel = 'Fait', className = '' }: {
  children: ReactNode; onDone: () => void; onSnooze: () => void; doneLabel?: string; className?: string
}) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; locked?: 'h' | 'v' } | null>(null)
  const moved = useRef(false)
  const progress = Math.min(1, Math.abs(dx) / THRESHOLD)
  return (
    <div className={`relative overflow-hidden ${className}`}>
      {dx !== 0 && (
        <div className="absolute inset-0 flex items-center justify-between px-5 font-semibold text-white" style={{ background: dx > 0 ? `color-mix(in srgb, var(--c-ok) ${40 + progress * 60}%, transparent)` : `color-mix(in srgb, var(--c-imp) ${40 + progress * 60}%, transparent)` }}>
          <span className="flex items-center gap-2">{dx > 0 && <><IconCheck /> {doneLabel}</>}</span>
          <span className="flex items-center gap-2">{dx < 0 && <>Reporter <IconClock /></>}</span>
        </div>
      )}
      <div
        className="relative"
        style={{ transform: `translateX(${dx}px)`, transition: start.current ? 'none' : 'transform 200ms cubic-bezier(0.2, 0.9, 0.3, 1)', touchAction: 'pan-y', background: dx ? 'var(--c-bg-0)' : undefined }}
        onTouchStart={(e) => {
          const t = e.touches[0]
          start.current = t.clientX < 24 ? null : { x: t.clientX, y: t.clientY }
          moved.current = false
        }}
        onTouchMove={(e) => {
          const s = start.current
          if (!s) return
          const ddx = e.touches[0].clientX - s.x
          const ddy = e.touches[0].clientY - s.y
          if (!s.locked && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) s.locked = Math.abs(ddx) > Math.abs(ddy) ? 'h' : 'v'
          if (s.locked === 'h') { moved.current = true; setDx(Math.max(-140, Math.min(140, ddx))) }
        }}
        onTouchEnd={() => {
          if (dx > THRESHOLD) { haptic(10); onDone() }
          else if (dx < -THRESHOLD) { haptic(10); onSnooze() }
          setDx(0)
          start.current = null
        }}
        onClickCapture={(e) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); moved.current = false } }}
      >
        {children}
      </div>
    </div>
  )
}
