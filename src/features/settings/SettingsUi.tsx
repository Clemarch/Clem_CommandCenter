/** V0.62 : briques communes des Réglages : une ligne qui ouvre une page, un interrupteur, une page. */
import type { ReactNode } from 'react'
import { Header } from '../../ui/primitives'
import { IconChevron } from '../../ui/icons'
import { useNav } from '../../app/nav'

/** Une ligne du sommaire : ce que c'est, l'état actuel, et la page qui le règle. */
export function LinkRow({ label, value, warn, onClick }: { label: string; value?: string; warn?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-[48px] w-full items-center gap-2 px-4 text-left active:opacity-60">
      <span className="shrink-0 text-[15.5px]">{label}</span>
      <span className={`num min-w-0 flex-1 wrap-anywhere text-right text-[14px] ${warn ? 'text-imp' : 'text-ink-3'}`}>{value}</span>
      <IconChevron width={16} height={16} className="shrink-0 text-ink-3" />
    </button>
  )
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-[40px] items-center justify-between gap-3">
      <span className="min-w-0"><span className="block text-[15px]">{label}</span>{hint && <span className="block text-[12.5px] text-ink-3">{hint}</span>}</span>
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

/** Choix parmi quelques valeurs, avec une ligne qui dit ce que fait la valeur choisie. */
export function Choice<T extends string | number>({ label, options, value, onChange, hint }: { label: string; options: ReadonlyArray<readonly [T, string]>; value: T; onChange: (v: T) => void; hint?: string }) {
  return (
    <div>
      <div className="mb-1.5 text-[15px]">{label}</div>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}
      </div>
      {hint && <p className="mt-1.5 text-[12.5px] text-ink-3">{hint}</p>}
    </div>
  )
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`card space-y-3 p-4 ${className}`}>{children}</div>
}

export function SettingsPageFrame({ title, children }: { title: string; children: ReactNode }) {
  const { pop } = useNav()
  return (
    <>
      <Header title={title} kicker="Réglages" onBack={pop} />
      <div className="space-y-3 px-4">{children}</div>
    </>
  )
}
