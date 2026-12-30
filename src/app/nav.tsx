import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'

export type Tab = 'cockpit' | 'lists' | 'notes' | 'suivi'
/** V0.62 : les pages derrière le sommaire des Réglages. */
export type SettingsPage = 'jarvis' | 'memoire' | 'journee' | 'calendrier' | 'notifications' | 'donnees' | 'guides' | 'etat' | 'instagram'
export type Screen =
  | { kind: 'inbox' }
  /** V1.00 : `item` ouvre aussitôt la fiche de cet élément. */
  | { kind: 'list'; id: string; item?: string }
  | { kind: 'note'; id?: string; projectId?: string }
  | { kind: 'task'; id: string }
  | { kind: 'settings'; page?: SettingsPage }
  | { kind: 'archive' }
  /** V0.97 : toutes les tâches faites, par jour. */
  | { kind: 'done' }
  | { kind: 'search'; q?: string }
  | { kind: 'project'; id: string }
  | { kind: 'tags' }
  | { kind: 'tasks' }
  | { kind: 'network'; focus?: string }
  | { kind: 'review' }
  | { kind: 'mail' }
  /** V0.59 : ce que Jarvis fait, a fait, et ce qui attend ta décision. */
  | { kind: 'jarvis'; missions?: boolean }
  /** V0.52 : la fiche d'un document (id de la pièce jointe). V0.72 : `page` ouvre le PDF à cette page. */
  | { kind: 'doc'; id: string; page?: number }

/** V0.41 : sens du dernier changement d'écran, pour l'animer comme iOS (ouvrir, revenir, changer d'onglet). */
export type Motion = 'push' | 'pop' | 'tab'

interface NavApi {
  tab: Tab
  motion: Motion
  setTab: (t: Tab) => void
  stack: Screen[]
  push: (s: Screen) => void
  pop: () => void
  captureOpen: boolean
  setCaptureOpen: (v: boolean) => void
}

const Ctx = createContext<NavApi | null>(null)
export const useNav = () => {
  const c = useContext(Ctx)
  if (!c) throw new Error('NavProvider manquant')
  return c
}

/** `?go=note` ouvre une note neuve, `?go=jarvis` la conversation, `?go=project&id=…` un projet (V0.36, notifications) ; les paramètres sont retirés de l'adresse. */
function deepLink(): Screen[] {
  if (typeof window === 'undefined') return []
  const url = new URL(window.location.href)
  const go = url.searchParams.get('go')
  if (!go) return []
  const id = url.searchParams.get('id')
  url.searchParams.delete('go')
  url.searchParams.delete('id')
  window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  if (go === 'note') return [{ kind: 'note' }]
  if (go === 'project' && id) return [{ kind: 'project', id }]
  // V0.79 : une notification du travail app fermée ouvre la page Jarvis
  if (go === 'activity') return [{ kind: 'jarvis' }]
  // V0.80 : « Mission terminée » ouvre son résultat
  if (go === 'mission') return [{ kind: 'jarvis', missions: true }]
  if (go === 'jarvis') setTimeout(() => void import('../features/jarvis/JarvisChat').then((m) => m.openJarvis({ keyboard: true })), 300)
  return []
}

export function NavProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>('cockpit')
  // V0.35 : lien direct « ?go=note » (raccourci, icône dédiée, raccourci Android) : l'app s'ouvre sur une note neuve
  const [stack, setStack] = useState<Screen[]>(() => deepLink())
  const [captureOpen, setCaptureOpen] = useState(false)
  const [motion, setMotion] = useState<Motion>('tab')
  // V0.41 : au retour, l'écran précédent reprend là où on l'avait laissé (comme une app native)
  const scrolls = useRef<number[]>([])
  const setTab = useCallback((t: Tab) => { scrolls.current = []; setMotion('tab'); setStack([]); setTabState(t); window.scrollTo(0, 0) }, [])
  const push = useCallback((s: Screen) => { scrolls.current.push(window.scrollY); setMotion('push'); setStack((st) => [...st, s]); window.scrollTo(0, 0) }, [])
  const pop = useCallback(() => {
    const y = scrolls.current.pop() ?? 0
    setMotion('pop')
    setStack((st) => st.slice(0, -1))
    restoreScroll(y)
  }, [])
  return <Ctx.Provider value={{ tab, motion, setTab, stack, push, pop, captureOpen, setCaptureOpen }}>{children}</Ctx.Provider>
}

/** L'écran revenu charge ses données en quelques instants : on réessaie tant que la page n'est pas assez haute. */
function restoreScroll(y: number): void {
  if (typeof window === 'undefined') return
  if (!y) { window.scrollTo(0, 0); return }
  for (const ms of [0, 80, 250, 600]) window.setTimeout(() => { if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y) }, ms)
}
