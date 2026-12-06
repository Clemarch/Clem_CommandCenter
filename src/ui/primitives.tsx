import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { IconBack } from './icons'

type Variant = 'primary' | 'ghost' | 'soft'

export function Button({ variant = 'soft', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  const v = variant === 'primary'
    ? 'bg-accent text-accent-ink font-semibold'
    : variant === 'ghost' ? 'text-ink-2' : 'bg-bg-3 text-ink-1 border border-line'
  return <button className={`tap inline-flex items-center justify-center gap-2 rounded-xl px-4 text-[15px] active:opacity-70 disabled:opacity-40 ${v} ${className}`} {...p} />
}

/** Pastille-toggle 1 tap (Imp. / Urg.). */
export function FlagChip({ on, kind, onClick, small }: { on: boolean; kind: 'imp' | 'urg'; onClick?: () => void; small?: boolean }) {
  const label = kind === 'imp' ? 'Imp.' : 'Urg.'
  const color = kind === 'imp' ? 'var(--color-imp)' : 'var(--color-urg)'
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={kind === 'imp' ? 'Important' : 'Urgent'}
      onClick={(e) => { e.stopPropagation(); onClick?.() }}
      className={`${small ? 'h-7 px-2 text-[12px]' : 'h-9 px-3 text-[13px]'} relative rounded-full border font-semibold tracking-wide transition-colors`}
      style={on ? { background: color, borderColor: color, color: '#14171a' } : { borderColor: 'var(--color-line)', color: 'var(--color-ink-3)' }}
    >
      {/* zone de tap élargie */}
      <span className="absolute -inset-2" />
      {label}
    </button>
  )
}

export function Header({ title, kicker, onBack, right }: { title: string; kicker?: string; onBack?: () => void; right?: ReactNode }) {
  return (
    <header className="safe-top px-4 pb-3">
      <div className="flex h-11 items-center justify-between">
        {onBack ? (
          <button onClick={onBack} className="tap -ml-3 flex items-center text-ink-2" aria-label="Retour"><IconBack /><span className="text-[15px]">Retour</span></button>
        ) : <span />}
        <div className="flex items-center gap-1">{right}</div>
      </div>
      {kicker && <div className="kicker mt-1">{kicker}</div>}
      {title && <h1 className="title-xl mt-1">{title}</h1>}
    </header>
  )
}

export function SectionTitle({ children, count, right }: { children: ReactNode; count?: number; right?: ReactNode }) {
  return (
    <div className="mt-6 mb-2 flex items-baseline justify-between px-1">
      <h2 className="kicker">{children}{count !== undefined && <span className="num ml-2 text-ink-3">{count}</span>}</h2>
      {right}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-1 py-3 text-[15px] text-ink-3">{children}</p>
}
