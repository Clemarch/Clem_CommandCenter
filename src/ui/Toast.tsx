import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'

interface ToastData { id: number; top?: boolean; message: string; undo?: () => Promise<void> | void; action?: { label: string; run: () => void }; choices?: Array<{ label: string; run: () => void }> }
/** `later` (V0.42) : une annonce de fond qui attend qu'un bandeau avec Annuler ou un choix ait disparu, au lieu de le remplacer. */
type ToastOpts = { undo?: ToastData['undo']; action?: ToastData['action']; choices?: ToastData['choices']; later?: boolean }
interface ToastApi { show: (message: string, opts?: ToastOpts) => void }

const Ctx = createContext<ToastApi>({ show: () => {} })
export const useToast = () => useContext(Ctx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const timer = useRef<number | undefined>(undefined)
  // V0.42 : le bandeau affiché (pour qu'une annonce de fond n'écrase pas un Annuler) et les annonces en attente
  const current = useRef<ToastData | null>(null)
  const waiting = useRef<Array<[string, ToastOpts | undefined]>>([])
  const close = useCallback(() => {
    current.current = null
    setToast(null)
    const next = waiting.current.shift()
    if (next) window.setTimeout(() => showRef.current(next[0], next[1]), 250)
  }, [])
  const show = useCallback<ToastApi['show']>((message, opts) => {
    const shown = current.current
    if (opts?.later && shown && (shown.undo || shown.choices?.length)) { waiting.current.push([message, opts]); return }
    window.clearTimeout(timer.current)
    const id = Date.now()
    const { later: _later, ...rest } = opts ?? {}
    // Une feuille ouverte (discussion Jarvis…) : le bandeau passe en haut pour ne pas cacher le champ
    const data = { id, message, top: typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"]')), ...rest }
    current.current = data
    setToast(data)
    // Le temps de lire : plus le message est long, plus il reste (et un Annuler laisse le temps de réagir)
    const read = opts?.choices?.length ? 15000 : Math.min(9000, Math.max(opts?.undo || opts?.action ? 5500 : 2500, message.length * 60))
    // V0.42 : un Annuler montré pendant une feuille ouverte (discussion Jarvis) s'efface avec elle, puis revient
    // en bas une fois la feuille fermée, le temps de réagir (au plus une minute après l'action)
    const dialogOpen = () => typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"]'))
    const expire = (delay: number, waiting = false) => {
      timer.current = window.setTimeout(() => {
        if (current.current?.id !== id) return
        if (opts?.undo && Date.now() - id < 60_000) {
          if (dialogOpen()) { if (!waiting) setToast(null); expire(1000, true); return }
          if (waiting) { setToast({ ...data, top: false }); expire(read); return }
        }
        close()
      }, delay)
    }
    expire(read)
  }, [close])
  const showRef = useRef(show)
  showRef.current = show
  return (
    <Ctx.Provider value={{ show }}>
      {children}
      {toast && (
        <div className="toast fixed inset-x-3 z-50 anim-fade" style={toast.top ? { top: 'calc(var(--sat, 0px) + 10px)' } : { bottom: 'calc(var(--nav-h) + var(--sab) + 22px)' }} role="status">
          <div className="glass flex items-center gap-3 rounded-2xl px-4 py-3" style={{ background: 'var(--c-bg-2)' }}>
            <span className="flex-1 text-[15px] text-ink-1">{toast.message}</span>
            {toast.action && (
              <button className="tap -my-2 px-2 font-semibold text-accent" onClick={() => { toast.action!.run(); close() }}>{toast.action.label}</button>
            )}
            {toast.undo && (
              <button className="tap -my-2 px-2 font-semibold text-accent" onClick={async () => { await toast.undo!(); close() }}>Annuler</button>
            )}
          </div>
          {/* Jarvis hésite entre deux lectures : un bouton par lecture (V0.19) */}
          {toast.choices && (
            <div className="mt-1.5 flex flex-col gap-1.5">
              {toast.choices.map((c, i) => (
                <button key={i} className="glass rounded-xl px-4 py-2.5 text-left text-[14.5px] font-semibold text-accent" style={{ background: 'var(--c-bg-2)' }} onClick={() => { c.run(); close() }}>{c.label}</button>
              ))}
              <button className="px-4 py-1 text-left text-[13px] text-ink-3" onClick={close}>Ni l’un ni l’autre</button>
            </div>
          )}
        </div>
      )}
    </Ctx.Provider>
  )
}
