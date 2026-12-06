declare const __APP_VERSION__: string
declare const __APP_SHA__: string
declare const __APP_BUILT_AT__: string

export const APP_VERSION = __APP_VERSION__
export const APP_SHA = __APP_SHA__
export const APP_BUILT_AT = __APP_BUILT_AT__

export function versionLabel(): string {
  const d = new Date(APP_BUILT_AT)
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `v${APP_VERSION} · ${APP_SHA} · ${date}`
}

export const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true

/** Secours iOS : désinscrit le service worker et vide les caches, SANS toucher aux données (IndexedDB). */
export async function hardReload(): Promise<void> {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? []
    await Promise.all(regs.map((r) => r.unregister()))
    const keys = (await caches?.keys()) ?? []
    await Promise.all(keys.map((k) => caches.delete(k)))
  } finally {
    location.reload()
  }
}
