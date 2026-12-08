import { useEffect, useState } from 'react'
import { useNav } from './nav'
import { Sheet } from '../ui/Sheet'
import { IconBack, IconMic } from '../ui/icons'
import { JarvisBar, useJarvisToast } from '../features/jarvis/JarvisBar'
import { findSiteForTask } from '../domain/jarvis/site'

/** Vrai quand la page a défilé au-delà de `px` (le bouton Retour de l'en-tête n'est plus visible). */
function useScrolled(px = 90) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const f = () => setOn(window.scrollY > px)
    f()
    window.addEventListener('scroll', f, { passive: true })
    return () => window.removeEventListener('scroll', f)
  }, [px])
  return on
}

/** Vrai pendant la saisie (clavier ouvert) : on range les boutons flottants pour ne pas gêner. */
function useTyping() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
    const inn = (e: FocusEvent) => { if (isField(e.target)) setOn(true) }
    const out = () => setTimeout(() => setOn(isField(document.activeElement)), 0)
    document.addEventListener('focusin', inn)
    document.addEventListener('focusout', out)
    return () => { document.removeEventListener('focusin', inn); document.removeEventListener('focusout', out) }
  }, [])
  return on
}

const ABOVE_NAV = 'calc(var(--nav-h) + var(--sab) + 18px)'

/**
 * Boutons flottants (V0.15), sur toutes les pages, à portée de pouce au-dessus de la barre d'onglets :
 * - à droite, Jarvis : une tâche, une commande ou une question, tapée ou dictée, d'où qu'on soit ;
 * - à gauche, Retour, dès qu'on a défilé dans une page ouverte par-dessus (tâche, note, projet…).
 */
export function FloatingButtons() {
  const { stack, pop, tab } = useNav()
  const scrolled = useScrolled()
  const typing = useTyping()
  const [open, setOpen] = useState(false)
  const top = stack[stack.length - 1]
  const taskId = top?.kind === 'task' ? top.id : undefined
  const page = top && (top.kind === 'task' || top.kind === 'project' || (top.kind === 'note' && top.id)) ? { type: top.kind, id: (top as { id: string }).id } as const : undefined
  const toast = useJarvisToast()
  // La page d'accueil a déjà la barre Jarvis en haut : le bouton n'apparaît qu'une fois qu'on a défilé
  const showJarvis = !typing && (stack.length > 0 || tab !== 'cockpit' || scrolled)
  const showBack = !typing && stack.length > 0 && scrolled
  return (
    <>
      {showBack && (
        <button onClick={pop} aria-label="Retour" className="glass anim-fade fixed left-3 z-30 flex h-11 items-center gap-0.5 rounded-full pr-4 pl-2 text-[15px] font-semibold text-accent shadow-lg" style={{ bottom: ABOVE_NAV, background: 'var(--c-bg-2)' }}>
          <IconBack width={22} height={22} />Retour
        </button>
      )}
      {showJarvis && (
        <button onClick={() => setOpen(true)} aria-label="Parler à Jarvis" className="anim-fade fixed right-3 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-ink shadow-lg shadow-accent/30 active:scale-95" style={{ bottom: ABOVE_NAV }}>
          <IconMic width={22} height={22} />
        </button>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="Jarvis">
        <div className="pb-2">
          {open && <JarvisBar autoFocus taskId={taskId} page={page} onDone={() => setOpen(false)} />}
          {taskId && (
            <button className="mt-2 w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent" onClick={() => { setOpen(false); void findSiteForTask(taskId).then(toast) }}>🔎 Trouver le site pour faire cette tâche</button>
          )}
          <p className="mt-2 px-1 text-[12.5px] text-ink-3">{page ? 'La pastille indique ce dont tu parles : « supprime », « c’est fait », « reporte à lundi », « urgent », « ajoute aux détails : … ». Retire-la pour une demande sans rapport. ' : ''}Une tâche (« appeler le garage demain 9h »), une commande (« reporte les impôts à lundi », « autorise Instagram 5 min ») ou une question (« j’ai quoi demain ? »).</p>
        </div>
      </Sheet>
    </>
  )
}
