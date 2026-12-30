/** Petites briques communes à la page projet (V0.53). */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { Task } from '../../db/types'
import { IconCheck, IconChevron } from '../../ui/icons'
import type { PageData } from '../../domain/projectPage'
import type { Screen } from '../../app/nav'

/** Ce que les blocs savent faire ; la page les branche, l'aperçu les laisse inertes. */
export interface PageActions {
  push: (s: Screen) => void
  complete: (t: Task) => void
  open: (t: Task) => void
  snooze: (t: Task) => void
  place: (t: Task, at: Date) => void
  settled: (t: Task) => void
  nudge: (t: Task) => void
  focus: (t: Task) => void
  readPdf: (id: string, title: string) => void
  settings: () => void
  writeHere: () => void
  jarvis: (prefill?: string) => void
  start: () => void
}
export interface PartProps { d: PageData; now: Date; act: PageActions }

export const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`card px-4 ${className}`}>{children}</div>

export function Btn({ kind = 'main', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'soft' }) {
  return <button type="button" {...p} className={`flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-[14px] px-3 text-[15px] font-semibold active:opacity-70 ${className}`} style={kind === 'main' ? { background: 'var(--pj)', color: 'var(--pj-ink)' } : { background: 'var(--c-bg-3)' }} />
}

export const HeroTitle = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3"><h2 className="text-[19px] leading-tight font-bold tracking-tight">{children}</h2>{right && <span className="num pj-sub shrink-0 text-[14px]">{right}</span>}</div>
)

export function Block({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="mb-2.5 flex min-h-[28px] items-center justify-between gap-3 px-1"><h2 className="text-[19px] leading-tight font-bold tracking-tight">{title}</h2>{right}</div>
      {children}
    </section>
  )
}
export const BlockLink = (p: ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...p} className="tap -my-2 px-1 text-[14px] font-semibold" style={{ color: 'var(--pj)' }} />

export const Bar = ({ value, label }: { value: number; label: string }) => (
  <div role="img" aria-label={label} className="h-2 overflow-hidden rounded-full bg-bg-3"><div className="h-full" style={{ width: `${Math.round(value * 100)}%`, background: 'var(--pj)' }} /></div>
)

/** Une tâche : la pastille la termine, le texte ouvre sa fiche. */
export function TaskRow({ t, sub, right, strong, act }: { t: Task; sub?: string; right?: ReactNode; strong?: boolean; act: PageActions }) {
  const done = t.status === 'done'
  return (
    <div className="flex items-center border-b border-line last:border-0">
      <button type="button" aria-label={done ? `${t.title}, faite` : `Terminer : ${t.title}`} disabled={done} onClick={() => act.complete(t)} className="-ml-2 flex h-11 w-10 shrink-0 items-center justify-center">
        <span className="flex h-6 w-6 items-center justify-center rounded-full border-2" style={{ borderColor: done ? 'var(--pj)' : strong ? 'var(--c-lv3)' : '#b4b4bb', background: done ? 'var(--pj)' : undefined, color: 'var(--pj-ink)' }}>{done && <IconCheck width={14} height={14} strokeWidth={3} />}</span>
      </button>
      <button type="button" onClick={() => act.open(t)} className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-2.5 pl-1 text-left active:opacity-60">
        <span className="min-w-0 flex-1">
          <span className={`block wrap-anywhere text-[15px] leading-snug font-semibold ${done ? 'pj-sub line-through' : ''}`}>{t.title}</span>
          {sub && <span className="pj-sub block text-[13px]">{sub}</span>}
        </span>
        {right}
      </button>
    </div>
  )
}

export function Row({ icon, title, sub, onClick, right }: { icon?: ReactNode; title: string; sub?: string; onClick?: () => void; right?: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-[52px] w-full items-center gap-3 border-b border-line py-2.5 text-left last:border-0 active:opacity-60">
      {icon && <span className="shrink-0" style={{ color: 'var(--pj)' }}>{icon}</span>}
      <span className="min-w-0 flex-1"><span className="block wrap-anywhere text-[15px] leading-snug font-semibold">{title}</span>{sub && <span className="pj-sub block wrap-anywhere text-[13px]">{sub}</span>}</span>
      {right ?? <IconChevron width={16} height={16} className="shrink-0 text-ink-3" />}
    </button>
  )
}
