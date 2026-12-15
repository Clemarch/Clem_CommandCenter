import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

export type Tab = 'cockpit' | 'lists' | 'notes' | 'suivi'
export type Screen =
  | { kind: 'inbox' }
  | { kind: 'list'; id: string }
  | { kind: 'note'; id?: string; projectId?: string }
  | { kind: 'task'; id: string }
  | { kind: 'settings' }
  | { kind: 'archive' }
  | { kind: 'search'; q?: string }
  | { kind: 'project'; id: string }
  | { kind: 'tags' }
  | { kind: 'tasks' }
  | { kind: 'network'; focus?: string }
  | { kind: 'review' }
  | { kind: 'mail' }

interface NavApi {
  tab: Tab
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
  if (go === 'jarvis') setTimeout(() => void import('../features/jarvis/JarvisChat').then((m) => m.openJarvis({ keyboard: true })), 300)
  return []
}

export function NavProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>('cockpit')
  // V0.35 : lien direct « ?go=note » (raccourci, icône dédiée, raccourci Android) : l'app s'ouvre sur une note neuve
  const [stack, setStack] = useState<Screen[]>(() => deepLink())
  const [captureOpen, setCaptureOpen] = useState(false)
  const setTab = useCallback((t: Tab) => { setStack([]); setTabState(t); window.scrollTo(0, 0) }, [])
  const push = useCallback((s: Screen) => { setStack((st) => [...st, s]); window.scrollTo(0, 0) }, [])
  const pop = useCallback(() => setStack((st) => st.slice(0, -1)), [])
  return <Ctx.Provider value={{ tab, setTab, stack, push, pop, captureOpen, setCaptureOpen }}>{children}</Ctx.Provider>
}
