import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format, differenceInCalendarDays } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import { compareTasks, sectionOf, type Section } from '../../domain/rules/matrix'
import { createTask } from '../../domain/actions'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { IconGear, IconInbox, IconChevron, IconSearch } from '../../ui/icons'
import { TaskCard } from './TaskCard'
import { SnoozeSheet } from './SnoozeSheet'
import { useTaskActions } from './useTaskActions'
import { versionLabel, isStandalone } from '../../lib/version'

const SECTIONS: Array<{ key: Section; label: string; collapsible?: boolean }> = [
  { key: 'now', label: 'Maintenant' },
  { key: 'today', label: "Aujourd'hui" },
  { key: 'threads', label: 'Fils à relancer' },
  { key: 'soon', label: 'Bientôt' },
  { key: 'planned', label: 'Prévu plus tard', collapsible: true },
  { key: 'threadsIdle', label: 'Fils continus', collapsible: true },
  { key: 'drift', label: 'À la dérive', collapsible: true },
]

export function CockpitView() {
  const now = useNow()
  const { push } = useNav()
  const a = useTaskActions()
  const tasks = useLiveQuery(() => db.tasks.where('status').anyOf('active', 'drift').filter((t) => !t.deletedAt).toArray(), [], [] as Task[])
  const projects = useLiveQuery(async () => new Map((await db.projects.toArray()).filter((p) => !p.deletedAt).map((p) => [p.id, `${p.emoji ? p.emoji + ' ' : ''}${p.name}`])), [], new Map<string, string>())
  const inboxCount = useLiveQuery(() => db.inbox.where('status').equals('new').count(), [], 0)
  const lastBackup = useLiveQuery(async () => ({ at: (await db.meta.get('lastBackupAt'))?.value as string | undefined, since: (await db.meta.get('installedAt'))?.value as string | undefined }), [])
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [quick, setQuick] = useState('')

  const grouped = new Map<Section, Task[]>()
  for (const t of tasks) {
    const s = sectionOf(t, now)
    grouped.set(s, [...(grouped.get(s) ?? []), t])
  }
  for (const list of grouped.values()) list.sort(compareTasks)

  const ref = lastBackup?.at ?? lastBackup?.since
  const needBackup = ref && tasks.length > 0 && differenceInCalendarDays(now, new Date(ref)) >= 14

  const addQuick = async () => {
    if (!quick.trim()) return
    await createTask({ title: quick })
    setQuick('')
  }

  return (
    <>
      <Header
        kicker={format(now, 'EEEE d MMMM', { locale: fr })}
        title="Cockpit"
        right={<>
          <button className="tap flex items-center justify-center text-ink-2" aria-label="Rechercher" onClick={() => push({ kind: 'search' })}><IconSearch /></button>
          <button className="tap flex items-center justify-center text-ink-2" aria-label="Réglages" onClick={() => push({ kind: 'settings' })}><IconGear /></button>
        </>}
      />
      <div className="px-4">
        {!isStandalone() && (
          <button onClick={() => push({ kind: 'settings' })} className="card mb-3 w-full px-4 py-3 text-left text-[14px]">
            <span className="font-semibold text-accent">Installe le Cockpit</span>
            <span className="text-ink-2"> : Partager › Sur l’écran d’accueil, puis ouvre-le depuis l’icône. Ici, dans Safari, les données ne sont pas celles de l’app.</span>
          </button>
        )}
        {inboxCount > 0 && (
          <button onClick={() => push({ kind: 'inbox' })} className="card mb-3 flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
            <IconInbox className="text-accent" />
            <span className="flex-1 text-[15px]"><span className="num font-semibold">{inboxCount}</span> à trier dans l’Inbox</span>
            <IconChevron className="text-ink-3" />
          </button>
        )}
        {needBackup && (
          <button onClick={() => push({ kind: 'settings' })} className="card mb-3 w-full px-4 py-3 text-left text-[13.5px] text-ink-2">
            Pense à une sauvegarde (rien n’est copié sur iCloud automatiquement) →
          </button>
        )}
        <form onSubmit={(e) => { e.preventDefault(); addQuick() }} className="mt-1">
          <input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Nouvelle tâche…" className="field" enterKeyHint="done" />
        </form>

        {tasks.length === 0 && <Empty>Aucune tâche active. Capture avec le bouton ＋.</Empty>}

        {SECTIONS.map(({ key, label, collapsible }) => {
          const list = grouped.get(key) ?? []
          if (list.length === 0) return null
          const isOpen = !collapsible || open[key]
          return (
            <section key={key}>
              <SectionTitle count={list.length} right={collapsible ? <button className="tap -my-3 text-[15px] text-accent" onClick={() => setOpen((o) => ({ ...o, [key]: !o[key] }))}>{isOpen ? 'Masquer' : 'Afficher'}</button> : undefined}>{label}</SectionTitle>
              {isOpen && (
                <div className="space-y-2">
                  {list.map((t) => (
                    <TaskCard key={t.id} task={t} now={now} projectName={t.projectId ? projects.get(t.projectId) : undefined} onOpen={() => a.open(t)} onComplete={() => a.complete(t)} onSnooze={() => a.setSnoozing(t)} onLevel={(ax, l) => a.level(t, ax, l)} />
                  ))}
                </div>
              )}
            </section>
          )
        })}

        <div className="mt-10 flex items-center justify-between px-1 text-[12px] text-ink-3">
          <button className="tap -ml-1 px-1" onClick={() => push({ kind: 'archive' })}>Archives & fantômes</button>
          <span className="num">{versionLabel()}</span>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={a.snooze} />
    </>
  )
}
