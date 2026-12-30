import { useEffect, type ReactNode } from 'react'

export function Sheet({ open, onClose, children, title }: { open: boolean; onClose: () => void; children: ReactNode; title?: string }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 anim-fade" style={{ background: 'var(--backdrop)' }} onClick={onClose} />
      <div className="sheet-panel absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-t-[28px] anim-sheet" style={{ background: 'var(--c-bg-0)', boxShadow: '0 -8px 30px rgba(0,0,0,0.12)', paddingBottom: 'calc(var(--sab) + 16px)' }} role="dialog" aria-label={title}>
        <div className="mx-auto mt-2 mb-1 h-[5px] w-9 rounded-full bg-ink-3/40" />
        {title && <div className="px-5 pt-2 pb-2 text-[17px] font-semibold">{title}</div>}
        <div className="px-4 pt-1">{children}</div>
      </div>
    </div>
  )
}
