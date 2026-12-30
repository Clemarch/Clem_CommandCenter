import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { ABOVE_FLOATING } from '../lib/chrome'
import { haptic } from '../lib/haptic'
import { splitMessage, toneOf, type Tone } from './message'

interface ToastData { id: number; top?: boolean; message: string; tone?: Tone; undo?: () => Promise<void> | void; action?: { label: string; run: () => void }; choices?: Array<{ label: string; run: () => void }> }
/** `later` (V0.42) : une annonce de fond qui attend qu'un bandeau avec Annuler ou un choix ait disparu, au lieu de le remplacer. */
type ToastOpts = { /** V0.63 : ✓ ou !, déduit du message s'il manque */ tone?: Tone; undo?: ToastData['undo']; action?: ToastData['action']; choices?: ToastData['choices']; later?: boolean }
interface ToastApi { show: (message: string, opts?: ToastOpts) => void; /** V0.63 : un message est affiché (le bandeau de proposition lui laisse la place) */ visible: boolean }

/** V0.81 : 5 s au plus (9 avant) ; un choix à faire reste 8 s. Un doigt posé dessus, ou un message déplié, l'arrête. */
const readTime = (message: string, opts?: ToastOpts) => (opts?.choices?.length ? 8000 : Math.min(5000, Math.max(opts?.undo || opts?.action ? 4000 : 2500, message.length * 45)))
/** Distance (px) à partir de laquelle le bandeau s'en va. */
const FLICK = 48

const Ctx = createContext<ToastApi>({ show: () => {}, visible: false })
export const useToast = () => useContext(Ctx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const timer = useRef<number | undefined>(undefined)
  // V0.42 : le bandeau affiché (pour qu'une annonce de fond n'écrase pas un Annuler) et les annonces en attente
  const current = useRef<ToastData | null>(null)
  const waiting = useRef<Array<[string, ToastOpts | undefined]>>([])
  const resume = useRef<() => void>(() => {})
  const close = useCallback(() => {
    window.clearTimeout(timer.current)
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
    const read = readTime(message, opts)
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
    resume.current = () => { window.clearTimeout(timer.current); expire(read) }
    expire(read)
  }, [close])
  const hold = useCallback((on: boolean) => { if (on) window.clearTimeout(timer.current); else resume.current() }, [])
  const showRef = useRef(show)
  showRef.current = show
  return (
    <Ctx.Provider value={{ show, visible: Boolean(toast) }}>
      {children}
      {toast && (
        <div className={`toast fixed inset-x-3 z-50 anim-fade ${toast.top ? '' : 'vv-fix'}`} style={toast.top ? { top: 'calc(var(--sat, 0px) + 10px)' } : { bottom: ABOVE_FLOATING }} role="status">
          <Bubble key={toast.id} toast={toast} close={close} hold={hold} />
          {/* Jarvis hésite entre deux lectures : un bouton par lecture (V0.19) */}
          {toast.choices && (
            <div className="mt-1.5 flex flex-col gap-1.5">
              {toast.choices.map((c, i) => (
                <button key={i} className="glass rounded-xl px-4 py-2.5 text-left text-[14.5px] font-semibold text-accent" style={{ background: 'var(--c-toast)' }} onClick={() => { c.run(); close() }}>{c.label}</button>
              ))}
              <button className="px-4 py-1 text-left text-[13px] text-ink-3" onClick={close}>Ni l’un ni l’autre</button>
            </div>
          )}
        </div>
      )}
    </Ctx.Provider>
  )
}

/**
 * V0.63 : un seul modèle : ce qui s'est passé, sur quoi, et un bouton. Avec « Annuler » et un écran à ouvrir,
 * le texte ouvre l'écran ; sinon, toucher un long message le déplie.
 */
function Bubble({ toast, close, hold }: { toast: ToastData; close: () => void; hold: (on: boolean) => void }) {
  const [full, setFull] = useState(false)
  // V0.81 : on le chasse du doigt, vers la gauche, la droite, ou le bord de l'écran le plus proche
  const [move, setMove] = useState<{ x: number; y: number } | null>(null)
  const from = useRef<{ x: number; y: number; id: number; axis?: 'x' | 'y' } | null>(null)
  const dragged = useRef(false)
  const out = toast.top ? -1 : 1
  const release = (gone: boolean) => {
    from.current = null
    setMove(null)
    if (gone) { haptic(10); close() } else if (!full) hold(false)
  }
  const { title, detail } = splitMessage(toast.message)
  const tone = toast.choices?.length ? undefined : toast.tone ?? toneOf(toast.message, Boolean(toast.undo))
  const opens = toast.undo ? toast.action : undefined
  const run = () => { toast.action!.run(); close() }
  return (
    <div
      className="glass flex items-center gap-3 rounded-[20px] px-3.5 py-3 select-none"
      style={{
        background: 'var(--c-toast)', touchAction: full ? 'pan-y' : 'none',
        ...(move ? { transform: `translate(${move.x}px, ${move.y}px)`, opacity: Math.max(0.25, 1 - Math.max(Math.abs(move.x), Math.abs(move.y)) / 220) } : { transition: 'transform 180ms ease-out, opacity 180ms ease-out' }),
      }}
      onPointerDown={(e) => { dragged.current = false; from.current = { x: e.clientX, y: e.clientY, id: e.pointerId }; hold(true) }}
      onPointerMove={(e) => {
        const s = from.current
        if (!s || s.id !== e.pointerId) return
        const dx = e.clientX - s.x
        const dy = e.clientY - s.y
        if (!s.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
          s.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
          dragged.current = true
          // Le doigt peut sortir du bandeau : il le suit quand même
          e.currentTarget.setPointerCapture?.(e.pointerId)
        }
        if (s.axis === 'x') setMove({ x: dx, y: 0 })
        else if (s.axis === 'y' && !full) setMove({ x: 0, y: dy * out > 0 ? dy : dy / 5 })
      }}
      onPointerUp={(e) => {
        const s = from.current
        if (!s || s.id !== e.pointerId) return
        release(s.axis === 'x' ? Math.abs(e.clientX - s.x) > FLICK : s.axis === 'y' && !full && (e.clientY - s.y) * out > FLICK)
      }}
      onPointerCancel={() => { if (from.current) release(false) }}
      onClickCapture={(e) => { if (dragged.current) { dragged.current = false; e.stopPropagation(); e.preventDefault() } }}
    >
      {tone && (
        <span aria-hidden className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[15px] font-bold ${tone === 'ok' ? 'bg-ok/20 text-ok' : 'bg-[color:var(--c-lv2)]/20 text-[color:var(--c-lv2)]'}`}>{tone === 'ok' ? '✓' : '!'}</span>
      )}
      <button type="button" className="min-w-0 flex-1 text-left [overflow-wrap:anywhere]" aria-label={opens ? `${title}${detail ? ` : ${detail}` : ''}. ${opens.label}` : undefined} onClick={opens ? run : () => { hold(!full); setFull(!full) }}>
        <span className={`block text-[15px] leading-snug text-ink-1 ${detail ? 'font-semibold' : ''} ${full ? 'max-h-[40dvh] overflow-y-auto' : 'line-clamp-6'}`}>{title}{opens && !detail && <span className="text-ink-3"> ›</span>}</span>
        {detail && <span className={`mt-0.5 block text-[13.5px] leading-snug text-ink-2 ${full ? 'max-h-[40dvh] overflow-y-auto whitespace-pre-line' : 'line-clamp-6'}`}>{detail}{opens && <span className="text-ink-3"> ›</span>}</span>}
      </button>
      {toast.undo
        ? <button className="tap -my-2 shrink-0 px-2 font-semibold text-accent" onClick={async () => { await toast.undo!(); close() }}>Annuler</button>
        : toast.action && <button className="tap -my-2 shrink-0 px-2 font-semibold text-accent" onClick={run}>{toast.action.label}</button>}
    </div>
  )
}
