import { useEffect, useState, useSyncExternalStore } from 'react'
import { busyStore } from '../lib/busy'
import { useNav } from './nav'
import { IconBack, IconMic, IconSpark } from '../ui/icons'
import { openJarvis } from '../features/jarvis/JarvisChat'
import { ABOVE_NAV, useFloatingHidden } from '../lib/chrome'
import { haptic } from '../lib/haptic'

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

/**
 * Vrai pendant la saisie, clavier vraiment ouvert : on range les boutons flottants pour ne pas gêner.
 * V0.35 : sur iPhone, un champ garde souvent le focus une fois le clavier fermé (on a fait défiler, touché à côté) :
 * le bouton Jarvis restait caché tant que la note ou la recherche était ouverte. On regarde donc aussi la hauteur
 * visible (`visualViewport`) : clavier fermé = boutons de retour, même si le champ a encore le focus.
 */
function useTyping() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
    const vv = window.visualViewport
    const keyboard = () => !vv || window.innerHeight - vv.height * vv.scale > 120
    const update = () => setOn(isField(document.activeElement) && keyboard())
    // Le clavier monte après le focus : on relit l'état une fois l'animation passée
    const later = () => { update(); setTimeout(update, 350) }
    document.addEventListener('focusin', later)
    document.addEventListener('focusout', later)
    vv?.addEventListener('resize', update)
    return () => { document.removeEventListener('focusin', later); document.removeEventListener('focusout', later); vv?.removeEventListener('resize', update) }
  }, [])
  return on
}

/**
 * Boutons flottants (V0.15), sur toutes les pages, à portée de pouce au-dessus de la barre d'onglets :
 * - à droite, Jarvis : une tâche, une commande ou une question, tapée ou dictée, d'où qu'on soit ;
 * - V0.45 : juste à sa gauche, le crayon : une nouvelle note, d'où qu'on soit (avant : sur l'onglet Notes seulement) ;
 * - à gauche, Retour, dès qu'on a défilé dans une page ouverte par-dessus (tâche, note, projet…).
 */
export function FloatingButtons() {
  const { stack, pop, push } = useNav()
  const scrolled = useScrolled()
  // Les deux hooks sont toujours appelés (un « || » sauterait le second pendant la saisie : écran cassé)
  const typingNow = useTyping()
  const barShown = useFloatingHidden()
  const typing = typingNow || barShown
  const top = stack[stack.length - 1]
  const page = top && (top.kind === 'task' || top.kind === 'project' || (top.kind === 'note' && top.id)) ? { type: top.kind, id: (top as { id: string }).id } as const : undefined
  // V0.39 : l'accueil n'a plus sa barre Jarvis : le bouton est partout, tout le temps (sauf pendant la saisie)
  const showJarvis = !typing
  const showBack = !typing && stack.length > 0 && scrolled
  const showNote = top?.kind !== 'note'
  return (
    <>
      {showBack && (
        <button onClick={pop} aria-label="Retour" className="glass anim-fade vv-fix fixed left-3 z-30 flex h-11 items-center gap-0.5 rounded-full pr-4 pl-2 text-[15px] font-semibold text-accent shadow-lg" style={{ bottom: ABOVE_NAV, background: 'var(--c-bg-2)' }}>
          <IconBack width={22} height={22} />Retour
        </button>
      )}
      {showJarvis && (
        <div className="anim-fade vv-fix fixed right-3 z-30 flex items-center gap-2" style={{ bottom: ABOVE_NAV }}>
        {/* V0.45 : le crayon « Nouvelle note » sur toutes les pages (sauf dans une note), juste à gauche de Jarvis */}
        {showNote && (
          <button aria-label="Nouvelle note" onClick={() => { haptic(8); push({ kind: 'note' }) }}
            className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full bg-accent text-[22px] text-accent-ink shadow-lg shadow-accent/30 active:scale-95">✎</button>
        )}
        {/* V0.23 : deux boutons bien distincts, au choix. « Jarvis » ouvre le clavier ; le micro dicte tout de suite */}
        <div className="flex h-[52px] items-stretch overflow-hidden rounded-full bg-accent text-accent-ink shadow-lg shadow-accent/30">
          <button onClick={() => openJarvis({ page, keyboard: true })} aria-label="Écrire à Jarvis" className="flex items-center gap-1.5 pr-3 pl-4 text-[15px] font-semibold active:bg-black/10">
            <IconSpark width={20} height={20} />Jarvis
          </button>
          <span className="my-3 w-px bg-white/35" aria-hidden="true" />
          <button onClick={() => openJarvis({ page, listen: true })} aria-label="Parler à Jarvis" className="flex w-[54px] items-center justify-center active:bg-black/10">
            <IconMic width={22} height={22} />
          </button>
        </div>
        </div>
      )}
    </>
  )
}

/**
 * Retour par glissement depuis le bord gauche (V0.18) : une app installée sur l'écran d'accueil n'a pas
 * le geste de Safari. On le refait : glisse depuis le bord gauche vers la droite pour revenir en arrière.
 */
export function EdgeSwipeBack() {
  const { stack, pop } = useNav()
  const [dx, setDx] = useState(0)
  useEffect(() => {
    if (!stack.length) return
    let start: { x: number; y: number } | null = null
    let cur = 0
    const ts = (e: TouchEvent) => {
      const t = e.touches[0]
      start = t.clientX <= 22 && e.touches.length === 1 && !document.querySelector('[role="dialog"]') ? { x: t.clientX, y: t.clientY } : null
      cur = 0
    }
    const tm = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      const ddx = t.clientX - start.x
      if (Math.abs(t.clientY - start.y) > 50 && ddx < 30) { start = null; setDx(0); return }
      cur = Math.max(0, ddx)
      setDx(cur)
    }
    const te = () => {
      if (start && cur > 80) { haptic(10); pop() }
      start = null
      cur = 0
      setDx(0)
    }
    document.addEventListener('touchstart', ts, { passive: true })
    document.addEventListener('touchmove', tm, { passive: true })
    document.addEventListener('touchend', te)
    document.addEventListener('touchcancel', te)
    return () => {
      document.removeEventListener('touchstart', ts)
      document.removeEventListener('touchmove', tm)
      document.removeEventListener('touchend', te)
      document.removeEventListener('touchcancel', te)
    }
  }, [stack.length, pop])
  if (dx < 8) return null
  const ready = dx > 80
  return (
    <div className="pointer-events-none fixed top-1/2 z-50 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full shadow-lg" style={{ left: Math.min(dx, 110) - 44, background: ready ? 'var(--c-accent)' : 'var(--c-bg-2)', color: ready ? 'var(--c-accent-ink)' : 'var(--c-accent)' }}>
      <IconBack width={22} height={22} />
    </div>
  )
}

/**
 * Pastille « Jarvis travaille » (V0.21), en haut de l'écran, tant qu'un traitement tourne
 * (commande, IA, rangement des entrées du raccourci, contrôles). Touche-la pour ouvrir la conversation.
 */
export function JarvisWorking() {
  const jobs = useSyncExternalStore(busyStore.subscribe, busyStore.get)
  const [shown, setShown] = useState(false)
  // Pas de clignotement pour un traitement instantané : la pastille n'apparaît qu'après 350 ms
  useEffect(() => {
    if (!jobs.length) { setShown(false); return }
    const t = window.setTimeout(() => setShown(true), 350)
    return () => window.clearTimeout(t)
  }, [jobs.length])
  if (!shown || !jobs.length) return null
  return (
    <button onClick={() => openJarvis()} aria-live="polite" className="anim-fade fixed left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1.5 text-[12.5px] font-semibold text-accent shadow-lg" style={{ top: 'calc(var(--sat, 0px) + 6px)', background: 'var(--c-bg-2)', WebkitBackdropFilter: 'blur(12px)', backdropFilter: 'blur(12px)' }}>
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {jobs[jobs.length - 1].label}
    </button>
  )
}
