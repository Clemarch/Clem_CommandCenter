/**
 * Partie visible de l'écran (V0.24). Sur iPhone, après la fermeture du clavier, Safari garde parfois une
 * fenêtre de mise en page plus courte : les éléments fixés en bas (barre d'onglets, boutons Jarvis et Retour)
 * se retrouvent au milieu de l'écran. On mesure l'écart avec la partie réellement visible et on le corrige
 * (variable --vv-fix), et on donne aux panneaux plein écran la hauteur visible (--vvh, --vvtop).
 */
export function trackViewport(): () => void {
  if (typeof window === 'undefined' || !window.visualViewport) return () => {}
  const vv = window.visualViewport
  const root = document.documentElement.style
  const isField = (t: Element | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  let raf = 0
  const apply = () => {
    raf = 0
    const typing = isField(document.activeElement)
    const keyboard = window.innerHeight - vv.height > 120 || (typing && vv.height < screen.height * 0.75)
    root.setProperty('--vvh', `${Math.round(vv.height)}px`)
    root.setProperty('--vvtop', `${Math.round(vv.offsetTop)}px`)
    if (keyboard) root.setProperty('--sab-kb', '0px'); else root.removeProperty('--sab-kb')
    // Écart entre le bas visible et le bas de la fenêtre de mise en page, hors saisie
    const gap = Math.round(vv.offsetTop + vv.height - window.innerHeight)
    root.setProperty('--vv-fix', !typing && Math.abs(gap) > 2 ? `${gap}px` : '0px')
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(apply) }
  // Clavier refermé : iOS ne remet pas toujours la page en place, on l'y pousse
  const out = () => setTimeout(() => { if (!isField(document.activeElement)) { window.scrollTo(window.scrollX, window.scrollY); later() } }, 80)
  vv.addEventListener('resize', later)
  vv.addEventListener('scroll', later)
  window.addEventListener('resize', later)
  document.addEventListener('focusin', later)
  document.addEventListener('focusout', out)
  apply()
  return () => {
    vv.removeEventListener('resize', later); vv.removeEventListener('scroll', later); window.removeEventListener('resize', later)
    document.removeEventListener('focusin', later); document.removeEventListener('focusout', out)
  }
}
