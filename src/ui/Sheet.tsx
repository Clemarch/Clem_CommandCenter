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
      <div className="absolute inset-0 bg-black/55 anim-fade" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-t-2xl border-t border-line bg-bg-2 anim-sheet" style={{ paddingBottom: 'calc(var(--sab) + 16px)' }} role="dialog" aria-label={title}>
        <div className="mx-auto mt-2 mb-1 h-1 w-10 rounded-full bg-line" />
        {title && <div className="kicker px-5 pt-2 pb-1">{title}</div>}
        <div className="px-4 pt-1">{children}</div>
      </div>
    </div>
  )
}
