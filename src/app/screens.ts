/**
 * V0.40 : démarrage instantané. Les écrans hors accueil sont des morceaux à part, chargés à l'ouverture ;
 * une fois l'app au repos, ils sont tous préchargés, pour que la navigation reste immédiate (et hors ligne,
 * le service worker les a déjà en cache).
 */
import { lazy, type ComponentType } from 'react'

const loaders: Array<() => Promise<unknown>> = []

/** Comme React.lazy, en retenant le chargeur pour le préchargement. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- même contrainte que React.lazy
export function lazyScreen<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  loaders.push(load)
  return lazy(() => load().catch((e: unknown) => {
    // V0.40.1 : un écran d'une ancienne version n'existe plus sur le serveur (mise à jour entre-temps) :
    // on recharge une fois pour prendre la version en ligne, plutôt que d'afficher une erreur
    if (!sessionStorage.getItem('cockpit.chunkReload')) { sessionStorage.setItem('cockpit.chunkReload', '1'); location.reload() }
    throw e
  }))
}

/** Quand le navigateur n'a plus rien à faire (Safari n'a requestIdleCallback que depuis peu : sinon un délai). */
export function whenIdle(run: () => void, timeout = 4000): void {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout })
  else window.setTimeout(run, 1500)
}

let started = false
/** Précharge tous les écrans quand le navigateur n'a plus rien à faire (une seule fois). */
export function prefetchScreens(): void {
  if (started) return
  started = true
  whenIdle(() => { for (const l of loaders) void l().catch(() => {}) })
}
