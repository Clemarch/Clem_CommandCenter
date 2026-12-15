/**
 * V0.32 : une ligne qu'on balaye (comme dans Mail) pour décider sans ouvrir le message.
 * Au-delà de 35 % de la largeur (ou d'un geste vif), l'action part ; sinon la ligne revient.
 * Un défilement vertical n'est jamais pris pour un balayage.
 * V0.34 : le fond coloré est `pointer-events-none` et passe sous le contenu ; avant, il recouvrait
 * la ligne et avalait tous les appuis (les e-mails ne s'ouvraient plus et le balayage ne partait pas).
 */
import { useRef, useState, type ReactNode } from 'react'
import { haptic } from '../../lib/haptic'

const THRESHOLD = 0.35

export function SwipeRow({ children, left, right, onLeft, onRight, disabled }: {
  children: ReactNode
  /** Libellé de l'action quand on balaye vers la gauche (← ) */
  left?: string
  right?: string
  onLeft?: () => void
  onRight?: () => void
  disabled?: boolean
}) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; t: number; w: number; lock?: 'h' | 'v' } | null>(null)
  if (disabled || (!left && !right)) return <>{children}</>

  const end = () => {
    const s = start.current
    start.current = null
    if (!s || s.lock !== 'h') { setDx(0); return }
    const fast = Math.abs(dx) / Math.max(1, Date.now() - s.t) > 0.6 && Math.abs(dx) > 40
    const far = Math.abs(dx) > s.w * THRESHOLD
    if ((far || fast) && dx < 0 && left) { haptic(10); setDx(-s.w); setTimeout(() => { setDx(0); onLeft?.() }, 160) }
    else if ((far || fast) && dx > 0 && right) { haptic(10); setDx(s.w); setTimeout(() => { setDx(0); onRight?.() }, 160) }
    else setDx(0)
  }

  return (
    <div className="relative">
      <div aria-hidden className={`pointer-events-none absolute inset-0 flex items-center px-4 text-[14px] font-semibold text-white ${dx < 0 ? 'justify-end bg-ok' : 'justify-start bg-accent'}`} style={{ opacity: dx ? 1 : 0 }}>
        {dx < 0 ? left : right}
      </div>
      <div
        className="relative bg-bg-0"
        style={{ touchAction: 'pan-y', transform: dx ? `translateX(${dx}px)` : undefined, transition: start.current ? 'none' : 'transform 160ms ease-out' }}
        onTouchStart={(e) => { const t = e.touches[0]; start.current = { x: t.clientX, y: t.clientY, t: Date.now(), w: e.currentTarget.offsetWidth || 320 } }}
        onTouchMove={(e) => {
          const s = start.current
          if (!s) return
          const t = e.touches[0]
          const x = t.clientX - s.x, y = t.clientY - s.y
          if (!s.lock && Math.abs(x) + Math.abs(y) > 8) s.lock = Math.abs(x) > Math.abs(y) * 1.3 ? 'h' : 'v'
          if (s.lock !== 'h') return
          setDx(x < 0 ? (left ? x : 0) : (right ? x : 0))
        }}
        onTouchEnd={end}
        onTouchCancel={() => { start.current = null; setDx(0) }}
      >
        {children}
      </div>
    </div>
  )
}
