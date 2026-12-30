/**
 * V0.31.2 : une page qui affiche sa propre barre d'actions en bas (sélection d'e-mails…) range les boutons
 * flottants (Jarvis, Retour) le temps qu'elle est là : plus rien ne se chevauche au-dessus de la barre d'onglets.
 */
import { useEffect, useSyncExternalStore } from 'react'

let bars = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export const floatingHidden = () => bars > 0
export const useFloatingHidden = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, floatingHidden, floatingHidden)

/** Tant que `on` est vrai, les boutons flottants sont rangés. */
export function useBottomBar(on: boolean): void {
  useEffect(() => {
    if (!on) return
    bars++; emit()
    return () => { bars--; emit() }
  }, [on])
}

/** Hauteur où poser une barre ou un bouton juste au-dessus de la barre d'onglets. */
export const ABOVE_NAV = 'calc(var(--nav-h) + var(--sab) + 18px)'
/** V0.63 : au-dessus des boutons Jarvis et crayon (52 px), pour les bandeaux : ils ne les recouvrent plus. */
export const ABOVE_FLOATING = 'calc(var(--nav-h) + var(--sab) + 80px)'
