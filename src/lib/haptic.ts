/**
 * V0.41 : retour haptique, comme une app native.
 * - Android : navigator.vibrate.
 * - iPhone : Safari n'a pas d'API, mais basculer un interrupteur natif (`<input type="checkbox" switch>`, iOS 18)
 *   fait jouer le Taptic Engine. On en garde un, invisible, hors de l'accessibilité.
 * iOS ne le joue que pendant un geste (toucher relâché, clic) ; ailleurs, sans effet. Pendant une saisie, rien
 * (le champ ne doit pas perdre le clavier).
 */
let toggle: HTMLLabelElement | null = null

export function haptic(ms = 10): void {
  if (typeof navigator === 'undefined' || typeof document === 'undefined') return
  if (typeof navigator.vibrate === 'function') { navigator.vibrate(ms); return }
  const el = document.activeElement
  if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
  if (!toggle?.isConnected) {
    toggle = document.createElement('label')
    toggle.setAttribute('aria-hidden', 'true')
    toggle.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('switch', '')
    input.tabIndex = -1
    toggle.append(input)
    // Ce clic interne ne doit fermer aucun menu ni toucher la page
    toggle.addEventListener('click', (e) => e.stopPropagation())
    document.body.append(toggle)
  }
  toggle.click()
}
