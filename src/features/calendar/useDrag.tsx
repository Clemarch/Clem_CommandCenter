import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { haptic } from '../../lib/haptic'

/**
 * Glisser-déposer au doigt (V0.18), pensé pour Safari sur iPhone :
 * - un appui long (0,3 s) attrape la tâche ; bouger avant, c'est faire défiler la page (rien n'est attrapé) ;
 * - pendant le glissé, la page ne défile plus d'elle-même, sauf près des bords (défilement automatique) ;
 * - les zones de dépôt sont des éléments marqués `data-drop-day` (jour) et, pour une grille horaire,
 *   `data-drop-start` (minutes depuis minuit en haut de la zone) et `data-drop-ppm` (pixels par minute).
 * À la souris : on attrape dès qu'on bouge de quelques pixels.
 */
export interface DropTarget { day: string; minutes?: number; kind?: string }
export interface DragItem { id: string; title: string; minutes?: number; color?: string }

const LONG_PRESS = 300
const SLOP = 9

function targetAt(x: number, y: number, grab: number): DropTarget | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-day]')
  if (!el) return null
  const day = el.dataset.dropDay!
  const kind = el.dataset.dropKind
  if (el.dataset.dropStart === undefined) return { day, kind }
  const r = el.getBoundingClientRect()
  const ppm = Number(el.dataset.dropPpm) || 1
  return { day, kind, minutes: Number(el.dataset.dropStart) + (y - grab - r.top) / ppm }
}

export function useDrag(onDrop: (item: DragItem, target: DropTarget) => void) {
  const [drag, setDrag] = useState<{ item: DragItem; x: number; y: number; target: DropTarget | null } | null>(null)
  const state = useRef<{ item: DragItem; x0: number; y0: number; timer?: number; active: boolean; grab: number; x: number; y: number; raf?: number } | null>(null)
  const swallowClick = useRef(0)
  const dropRef = useRef(onDrop)
  dropRef.current = onDrop

  const stop = useCallback(() => {
    const s = state.current
    if (s?.timer) window.clearTimeout(s.timer)
    if (s?.raf) cancelAnimationFrame(s.raf)
    state.current = null
    setDrag(null)
    document.body.style.removeProperty('-webkit-user-select')
    document.body.style.removeProperty('user-select')
  }, [])

  const move = useCallback((x: number, y: number) => {
    const s = state.current
    if (!s) return
    s.x = x; s.y = y
    setDrag({ item: s.item, x, y, target: targetAt(x, y, s.grab) })
  }, [])

  const begin = useCallback(() => {
    const s = state.current
    if (!s) return
    s.active = true
    document.body.style.setProperty('-webkit-user-select', 'none')
    document.body.style.setProperty('user-select', 'none')
    haptic(8)
    move(s.x, s.y)
    // Défilement automatique près des bords
    const tick = () => {
      const c = state.current
      if (!c?.active) return
      // Pas de défilement tant que le doigt n'a pas vraiment bougé (la barre « À caler » est collée en haut)
      if (Math.hypot(c.x - c.x0, c.y - c.y0) < 40) { c.raf = requestAnimationFrame(tick); return }
      const edge = 90
      const bottomEdge = window.innerHeight - 150
      if (c.y < edge) window.scrollBy(0, -Math.ceil((edge - c.y) / 6))
      else if (c.y > bottomEdge) window.scrollBy(0, Math.ceil((c.y - bottomEdge) / 6))
      c.raf = requestAnimationFrame(tick)
    }
    s.raf = requestAnimationFrame(tick)
  }, [move])

  const finish = useCallback(() => {
    const s = state.current
    if (s?.active) {
      swallowClick.current = Date.now()
      const t = targetAt(s.x, s.y, s.grab)
      if (t) dropRef.current(s.item, t)
    }
    stop()
  }, [stop])

  // Écouteurs globaux non passifs : seuls eux peuvent empêcher Safari de faire défiler pendant le glissé
  useEffect(() => {
    const tm = (e: TouchEvent) => {
      const s = state.current
      if (!s) return
      const t = e.touches[0]
      if (!s.active) {
        if (Math.hypot(t.clientX - s.x0, t.clientY - s.y0) > SLOP) stop()
        return
      }
      e.preventDefault()
      move(t.clientX, t.clientY)
    }
    const te = () => { if (state.current) finish() }
    const mm = (e: MouseEvent) => {
      const s = state.current
      if (!s) return
      if (!s.active && Math.hypot(e.clientX - s.x0, e.clientY - s.y0) > 5) { s.x = e.clientX; s.y = e.clientY; begin() }
      if (s.active) move(e.clientX, e.clientY)
    }
    const click = (e: MouseEvent) => { if (Date.now() - swallowClick.current < 450) { e.stopPropagation(); e.preventDefault() } }
    document.addEventListener('touchmove', tm, { passive: false })
    document.addEventListener('touchend', te)
    document.addEventListener('touchcancel', stop)
    document.addEventListener('mousemove', mm)
    document.addEventListener('mouseup', te)
    document.addEventListener('click', click, true)
    return () => {
      document.removeEventListener('touchmove', tm)
      document.removeEventListener('touchend', te)
      document.removeEventListener('touchcancel', stop)
      document.removeEventListener('mousemove', mm)
      document.removeEventListener('mouseup', te)
      document.removeEventListener('click', click, true)
    }
  }, [begin, finish, move, stop])

  /** Props à poser sur un élément qu'on peut attraper. */
  const bind = (item: DragItem) => ({
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => {
      const t = e.touches[0]
      const r = e.currentTarget.getBoundingClientRect()
      state.current = { item, x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, active: false, grab: Math.min(24, Math.max(0, t.clientY - r.top)) }
      state.current.timer = window.setTimeout(begin, LONG_PRESS)
    },
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      if (e.button !== 0) return
      const r = e.currentTarget.getBoundingClientRect()
      state.current = { item, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, active: false, grab: Math.min(24, Math.max(0, e.clientY - r.top)) }
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    style: { WebkitTouchCallout: 'none', touchAction: 'manipulation' } as React.CSSProperties,
    'data-dragging': drag?.item.id === item.id ? 'true' : undefined,
  })

  const ghost: ReactNode = drag ? (
    <div className="pointer-events-none fixed z-50 max-w-[70vw] -translate-x-1/2 -translate-y-full wrap-anywhere rounded-xl px-3 py-2 text-[14px] font-semibold text-white shadow-2xl" style={{ left: drag.x, top: drag.y - 8, background: drag.item.color ?? 'var(--c-accent)' }}>
      {drag.item.title}
      {drag.target && <span className="ml-1.5 font-normal opacity-90">· {label(drag.target)}</span>}
    </div>
  ) : null

  return { bind, ghost, drag }
}

function label(t: DropTarget): string {
  if (t.kind === 'unschedule') return 'dans la journée'
  const d = new Date(`${t.day}T00:00`)
  const day = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })
  if (t.minutes === undefined) return day
  const m = Math.max(0, Math.min(24 * 60 - 15, Math.round(t.minutes / 15) * 15))
  return `${day} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
