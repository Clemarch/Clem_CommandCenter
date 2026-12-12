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

export function NavProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>('cockpit')
  const [stack, setStack] = useState<Screen[]>([])
  const [captureOpen, setCaptureOpen] = useState(false)
  const setTab = useCallback((t: Tab) => { setStack([]); setTabState(t); window.scrollTo(0, 0) }, [])
  const push = useCallback((s: Screen) => { setStack((st) => [...st, s]); window.scrollTo(0, 0) }, [])
  const pop = useCallback(() => setStack((st) => st.slice(0, -1)), [])
  return <Ctx.Provider value={{ tab, setTab, stack, push, pop, captureOpen, setCaptureOpen }}>{children}</Ctx.Provider>
}
