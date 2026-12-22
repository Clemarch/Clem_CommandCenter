import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { IconCockpit, IconFolder, IconNote, IconPlus, IconTrack } from '../ui/icons'
import { useNav, type Tab } from './nav'

const ITEMS: Array<{ tab: Tab; label: string; Icon: typeof IconCockpit }> = [
  { tab: 'cockpit', label: 'Cockpit', Icon: IconCockpit },
  { tab: 'lists', label: 'Projets', Icon: IconFolder },
  { tab: 'notes', label: 'Notes', Icon: IconNote },
  { tab: 'suivi', label: 'Suivi', Icon: IconTrack },
]

/** Barre d'onglets flottante en verre, à portée de pouce. */
export function BottomNav() {
  const { tab, setTab, stack, setCaptureOpen } = useNav()
  const inboxCount = useLiveQuery(() => db.inbox.where('status').equals('new').count(), [], 0)
  const btn = (i: (typeof ITEMS)[number]) => {
    const active = tab === i.tab && stack.length === 0
    return (
      <button key={i.tab} onClick={() => setTab(i.tab)} className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 transition-colors ${active ? 'text-accent' : 'text-ink-3'}`} aria-current={active ? 'page' : undefined}>
        <i.Icon strokeWidth={active ? 2.2 : 1.8} />
        <span className="text-[10.5px] font-semibold">{i.label}</span>
        {i.tab === 'cockpit' && inboxCount > 0 && (
          <span className="num absolute top-1 left-1/2 ml-2 min-w-[18px] rounded-full bg-[#ff3b30] px-1 text-center text-[11px] font-bold text-white">{inboxCount}</span>
        )}
      </button>
    )
  }
  return (
    <nav className="bottom-nav vv-fix fixed inset-x-3 z-30" style={{ bottom: 'calc(var(--sab) + 8px)' }}>
      <div className="glass flex h-[var(--nav-h)] items-stretch rounded-[28px] px-1" style={{ background: 'var(--c-bg-2)' }}>
        {btn(ITEMS[0])}
        {btn(ITEMS[1])}
        <div className="flex flex-1 items-center justify-center">
          <button onClick={() => setCaptureOpen(true)} aria-label="Capturer" className="flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-ink shadow-lg shadow-accent/30 active:scale-95">
            <IconPlus width={26} height={26} strokeWidth={2.4} />
          </button>
        </div>
        {btn(ITEMS[2])}
        {btn(ITEMS[3])}
      </div>
    </nav>
  )
}
