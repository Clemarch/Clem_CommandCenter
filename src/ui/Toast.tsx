import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'

interface ToastData { id: number; top?: boolean; message: string; undo?: () => Promise<void> | void; action?: { label: string; run: () => void }; choices?: Array<{ label: string; run: () => void }> }
interface ToastApi { show: (message: string, opts?: { undo?: ToastData['undo']; action?: ToastData['action']; choices?: ToastData['choices'] }) => void }

const Ctx = createContext<ToastApi>({ show: () => {} })
export const useToast = () => useContext(Ctx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const show = useCallback<ToastApi['show']>((message, opts) => {
    window.clearTimeout(timer.current)
    const id = Date.now()
    // Une feuille ouverte (discussion Jarvis…) : le bandeau passe en haut pour ne pas cacher le champ
    setToast({ id, message, top: typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"]')), ...opts })
    // Le temps de lire : plus le message est long, plus il reste (et un Annuler laisse le temps de réagir)
    const read = opts?.choices?.length ? 15000 : Math.min(9000, Math.max(opts?.undo || opts?.action ? 5500 : 2500, message.length * 60))
    timer.current = window.setTimeout(() => setToast((t) => (t?.id === id ? null : t)), read)
  }, [])
  return (
    <Ctx.Provider value={{ show }}>
      {children}
      {toast && (
        <div className="toast fixed inset-x-3 z-50 anim-fade" style={toast.top ? { top: 'calc(var(--sat, 0px) + 10px)' } : { bottom: 'calc(var(--nav-h) + var(--sab) + 22px)' }} role="status">
          <div className="glass flex items-center gap-3 rounded-2xl px-4 py-3" style={{ background: 'var(--c-bg-2)' }}>
            <span className="flex-1 text-[15px] text-ink-1">{toast.message}</span>
            {toast.action && (
              <button className="tap -my-2 px-2 font-semibold text-accent" onClick={() => { toast.action!.run(); setToast(null) }}>{toast.action.label}</button>
            )}
            {toast.undo && (
              <button className="tap -my-2 px-2 font-semibold text-accent" onClick={async () => { await toast.undo!(); setToast(null) }}>Annuler</button>
            )}
          </div>
          {/* Jarvis hésite entre deux lectures : un bouton par lecture (V0.19) */}
          {toast.choices && (
            <div className="mt-1.5 flex flex-col gap-1.5">
              {toast.choices.map((c, i) => (
                <button key={i} className="glass rounded-xl px-4 py-2.5 text-left text-[14.5px] font-semibold text-accent" style={{ background: 'var(--c-bg-2)' }} onClick={() => { c.run(); setToast(null) }}>{c.label}</button>
              ))}
              <button className="px-4 py-1 text-left text-[13px] text-ink-3" onClick={() => setToast(null)}>Ni l’un ni l’autre</button>
            </div>
          )}
        </div>
      )}
    </Ctx.Provider>
  )
}
