import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { IconCockpit, IconList, IconNote, IconPlus, IconTrack } from '../ui/icons'
import { useNav, type Tab } from './nav'

const ITEMS: Array<{ tab: Tab; label: string; Icon: typeof IconCockpit }> = [
  { tab: 'cockpit', label: 'Cockpit', Icon: IconCockpit },
  { tab: 'lists', label: 'Listes', Icon: IconList },
  { tab: 'notes', label: 'Notes', Icon: IconNote },
  { tab: 'suivi', label: 'Suivi', Icon: IconTrack },
]

export function BottomNav() {
  const { tab, setTab, stack, setCaptureOpen } = useNav()
  const inboxCount = useLiveQuery(() => db.inbox.where('status').equals('new').count(), [], 0)
  const btn = (i: (typeof ITEMS)[number]) => {
    const active = tab === i.tab && stack.length === 0
    return (
      <button key={i.tab} onClick={() => setTab(i.tab)} className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 ${active ? 'text-ink-1' : 'text-ink-3'}`} aria-current={active ? 'page' : undefined}>
        <i.Icon />
        <span className="text-[10.5px] font-medium tracking-wide">{i.label}</span>
        {i.tab === 'cockpit' && inboxCount > 0 && (
          <span className="num absolute top-1.5 left-1/2 ml-2 min-w-[18px] rounded-full bg-accent px-1 text-center text-[11px] font-bold text-accent-ink">{inboxCount}</span>
        )}
      </button>
    )
  }
  return (
    <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-bg-1/95 backdrop-blur" style={{ paddingBottom: 'var(--sab)' }}>
      <div className="flex h-[var(--nav-h)] items-stretch">
        {btn(ITEMS[0])}
        {btn(ITEMS[1])}
        <div className="flex flex-1 items-center justify-center">
          <button onClick={() => setCaptureOpen(true)} aria-label="Capturer" className="flex h-13 w-13 items-center justify-center rounded-2xl bg-accent text-accent-ink shadow-lg shadow-black/40 active:scale-95">
            <IconPlus width={28} height={28} strokeWidth={2.2} />
          </button>
        </div>
        {btn(ITEMS[2])}
        {btn(ITEMS[3])}
      </div>
    </nav>
  )
}
