import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { IconBack, IconDetails } from './icons'
import type { Level } from '../db/types'
import { IMPORTANCE_LABELS, URGENCY_LABELS, nextLevel } from '../domain/rules/matrix'

type Variant = 'primary' | 'ghost' | 'soft' | 'tinted'

export function Button({ variant = 'soft', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  const v = variant === 'primary'
    ? 'bg-accent text-accent-ink font-semibold shadow-sm'
    : variant === 'ghost' ? 'text-accent'
    : variant === 'tinted' ? 'bg-accent/12 text-accent font-semibold'
    : 'bg-bg-3 text-ink-1'
  return <button className={`tap inline-flex items-center justify-center gap-2 rounded-xl px-4 text-[15px] transition active:scale-[0.97] active:opacity-80 disabled:opacity-40 ${v} ${className}`} {...p} />
}

const AXIS = {
  importance: { short: 'Imp', color: 'var(--c-imp)', labels: IMPORTANCE_LABELS, name: 'Importance' },
  urgency: { short: 'Urg', color: 'var(--c-urg)', labels: URGENCY_LABELS, name: 'Urgence' },
} as const

/** Couleur d'un niveau, la même pour l'importance et l'urgence : gris, vert, orange, rouge. */
export const LEVEL_COLORS = ['var(--c-ink-3)', 'var(--c-lv1)', 'var(--c-lv2)', 'var(--c-lv3)'] as const
export const levelColor = (l: Level) => LEVEL_COLORS[l]

/** Pastille de niveau : 3 points (0 à 3), couleur selon le niveau. Un tap fait monter d'un cran (3 → 0). */
export function LevelChip({ axis, level, onChange, auto }: { axis: 'importance' | 'urgency'; level: Level; onChange?: (l: Level) => void; auto?: boolean }) {
  const a = AXIS[axis]
  return (
    <button
      type="button"
      aria-label={`${a.name} : ${a.labels[level]}${auto ? ' (calculée)' : ''}. Toucher pour changer.`}
      onClick={(e) => { e.stopPropagation(); onChange?.(nextLevel(level)) }}
      className="relative inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold"
      style={{ background: level ? `color-mix(in srgb, ${levelColor(level)} 15%, transparent)` : 'var(--c-bg-3)', color: level ? levelColor(level) : 'var(--c-ink-3)' }}
    >
      <span className="absolute -inset-1.5" />
      {a.short}
      <span className="flex gap-[3px]">
        {[1, 2, 3].map((i) => (
          <span key={i} className="h-[6px] w-[6px] rounded-full" style={{ background: i <= level ? levelColor(level) : 'color-mix(in srgb, currentColor 25%, transparent)' }} />
        ))}
      </span>
    </button>
  )
}

/** Réglage complet d'un niveau (éditeur) : contrôle segmenté 0–3. */
export function LevelPicker({ axis, level, onChange }: { axis: 'importance' | 'urgency'; level: Level; onChange: (l: Level) => void }) {
  const a = AXIS[axis]
  return (
    <div className="segmented" role="radiogroup" aria-label={a.name}>
      {a.labels.map((label, i) => (
        <button key={label} type="button" aria-pressed={level === i} onClick={() => onChange(i as Level)} style={level === i && i > 0 ? { color: levelColor(i as Level) } : undefined}>{label}</button>
      ))}
    </div>
  )
}

export function Header({ title, kicker, onBack, right }: { title: string; kicker?: string; onBack?: () => void; right?: ReactNode }) {
  return (
    <header className="safe-top px-5 pb-3">
      <div className="flex h-11 items-center justify-between">
        {onBack ? (
          <button onClick={onBack} className="tap -ml-3 flex items-center text-accent" aria-label="Retour"><IconBack /><span className="text-[17px] max-[359px]:hidden">Retour</span></button>
        ) : <span />}
        <div className="flex items-center gap-1">{right}</div>
      </div>
      {kicker && <div className="kicker mt-1">{kicker}</div>}
      {title && <h1 className="title-xl mt-0.5">{title}</h1>}
    </header>
  )
}

export function SectionTitle({ children, count, right }: { children: ReactNode; count?: number; right?: ReactNode }) {
  return (
    <div className="mt-7 mb-2 flex items-baseline justify-between px-1">
      <h2 className="text-[20px] font-bold tracking-tight">{children}{count !== undefined && <span className="num ml-2 text-[15px] font-medium text-ink-3">{count}</span>}</h2>
      {right}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-1 py-3 text-[15px] text-ink-3">{children}</p>
}

export function TagChips({ tags, onTag }: { tags: string[]; onTag?: (t: string) => void }) {
  if (!tags.length) return null
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <button key={t} type="button" onClick={(e) => { e.stopPropagation(); onTag?.(t) }} className="rounded-full bg-bg-3 px-2 py-0.5 text-[12px] text-ink-2">#{t}</button>
      ))}
    </span>
  )
}

/** Section repliable (réglages, guides) : un titre, une ligne d'aide, le contenu caché par défaut. */
export function Fold({ title, hint, children, open }: { title: string; hint?: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="card group" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{title}</span>
          {hint && <span className="block text-[12.5px] text-ink-3">{hint}</span>}
        </span>
        <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>›</span>
      </summary>
      <div className="space-y-3 border-t border-line px-4 py-3">{children}</div>
    </details>
  )
}

/** Petit titre de groupe, bien lisible (réglages, pages denses). */
export function GroupTitle({ children }: { children: ReactNode }) {
  return <h2 className="kicker mt-5 mb-1.5 px-1">{children}</h2>
}


/** V0.48.1 : remplace les aperçus de contenu dans les listes : une toute petite icône dit « touche pour voir le reste ». */
export function MoreHint({ className = '' }: { className?: string }) {
  return <IconDetails width={13} height={13} strokeWidth={2.2} role="img" aria-label="Plus d’infos à l’intérieur" className={`inline-block shrink-0 align-[-1px] text-ink-3 ${className}`} />
}
