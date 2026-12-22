/** Petites pièces communes aux documents (V0.52) : vignette, badge. */
import { docType } from '../../domain/docRead'
import type { DocEntry } from '../../domain/docs'

/** Une page miniature, avec la couleur du type en tête. */
export function DocThumb({ type, size = 44 }: { type: DocEntry['type']; size?: number }) {
  return (
    <span aria-hidden className="block shrink-0 rounded-md border border-line bg-white p-[5px] shadow-sm" style={{ width: size, height: Math.round(size * 1.3) }}>
      <span className="block h-[5px] w-2/3 rounded-sm" style={{ background: docType(type).color }} />
      {[100, 100, 60, 100, 80].map((w, i) => <span key={i} className="mt-[4px] block h-[2.5px] rounded-sm bg-[#d1d1d6]" style={{ width: `${w}%` }} />)}
    </span>
  )
}

const TONE = { soon: 'var(--c-lv2)', late: 'var(--c-lv3)', ok: 'var(--c-lv1)', info: 'var(--c-accent)' } as const
export function DocBadge({ badge }: { badge?: DocEntry['badge'] }) {
  if (!badge) return null
  const c = TONE[badge.tone]
  return <span className="num shrink-0 rounded-lg px-2 py-0.5 text-[12.5px] font-semibold" style={{ background: `color-mix(in srgb, ${c} 16%, transparent)`, color: `color-mix(in srgb, ${c} 72%, var(--c-ink-1))` }}>{badge.text}</span>
}
