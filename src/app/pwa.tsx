import { createContext, useContext, useRef, type ReactNode } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

interface PwaApi { needRefresh: boolean; update: () => void; checkForUpdate: () => Promise<boolean>; offlineReady: boolean }
const Ctx = createContext<PwaApi>({ needRefresh: false, update: () => {}, checkForUpdate: async () => false, offlineReady: false })
export const usePwa = () => useContext(Ctx)

export function PwaProvider({ children }: { children: ReactNode }) {
  const regRef = useRef<ServiceWorkerRegistration | undefined>(undefined)
  const { needRefresh: [needRefresh], offlineReady: [offlineReady], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, r) {
      regRef.current = r
      // iOS : vérifier les mises à jour au retour au premier plan
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && r?.update())
    },
  })
  const checkForUpdate = async () => {
    const r = regRef.current ?? (await navigator.serviceWorker?.getRegistration())
    if (!r) return false
    await r.update()
    return Boolean(r.waiting || r.installing)
  }
  return (
    <Ctx.Provider value={{ needRefresh, offlineReady, update: () => updateServiceWorker(true), checkForUpdate }}>
      {children}
    </Ctx.Provider>
  )
}

export function UpdateBanner() {
  const { needRefresh, update } = usePwa()
  if (!needRefresh) return null
  return (
    <div className="fixed inset-x-3 z-50 anim-fade" style={{ top: 'calc(var(--sat) + 8px)' }}>
      <div className="flex items-center gap-3 rounded-xl border border-accent/40 bg-bg-3 px-4 py-2.5">
        <span className="flex-1 text-[14px]">Nouvelle version prête</span>
        <button className="tap -my-2 px-2 font-semibold text-accent" onClick={update}>Mettre à jour</button>
      </div>
    </div>
  )
}
