import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format, differenceInCalendarDays } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import { compareTasks, sectionOf, type Section } from '../../domain/rules/matrix'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { TaskCard } from './TaskCard'
import { SnoozeSheet } from './SnoozeSheet'
import { useTaskActions } from './useTaskActions'

const SECTIONS: Array<{ key: Section; label: string; collapsible?: boolean }> = [
  { key: 'now', label: 'Maintenant' },
  { key: 'today', label: "Aujourd'hui" },
  { key: 'threads', label: 'Fils à relancer' },
  { key: 'soon', label: 'Bientôt' },
  { key: 'planned', label: 'Prévu plus tard', collapsible: true },
  { key: 'threadsIdle', label: 'Fils continus' },
  { key: 'drift', label: 'À la dérive', collapsible: true },
]

export function CockpitView() {
  const now = useNow()
  const { pop } = useNav()
  return (
    <>
      <Header kicker={format(now, 'EEEE d MMMM', { locale: fr })} title="Toutes les tâches" onBack={pop} />
      <div className="px-4"><TaskSections now={now} /></div>
    </>
  )
}

/** Toutes les tâches, par section (Maintenant, Aujourd'hui, Bientôt…), avec un filtre par projet. Aussi dans l'onglet « Tâches » du Cockpit. */
export function TaskSections({ now }: { now: Date }) {
  const { push } = useNav()
  const a = useTaskActions()
  const tasks = useLiveQuery(() => db.tasks.where('status').anyOf('active', 'drift').filter((t) => !t.deletedAt).toArray(), [], [] as Task[])
  const projects = useLiveQuery(async () => new Map((await db.projects.toArray()).filter((p) => !p.deletedAt).map((p) => [p.id, `${p.emoji ? p.emoji + ' ' : ''}${p.name}`])), [], new Map<string, string>())
  const lastBackup = useLiveQuery(async () => ({ at: (await db.meta.get('lastBackupAt'))?.value as string | undefined, since: (await db.meta.get('installedAt'))?.value as string | undefined }), [])
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [filter, setFilter] = useState<string | null>(null)
  const [q, setQ] = useState('')

  const nq = q.trim().toLowerCase()
  const shown = tasks.filter((t) => (!filter || (filter === 'none' ? !t.projectId : t.projectId === filter)) && (!nq || t.title.toLowerCase().includes(nq) || t.tags.some((g) => g.includes(nq))))
  const grouped = new Map<Section, Task[]>()
  for (const t of shown) {
    const s = sectionOf(t, now)
    grouped.set(s, [...(grouped.get(s) ?? []), t])
  }
  for (const list of grouped.values()) list.sort(compareTasks)
  const usedProjects = [...new Set(tasks.map((t) => t.projectId).filter(Boolean) as string[])].filter((id) => projects.has(id))

  const ref = lastBackup?.at ?? lastBackup?.since
  const needBackup = ref && tasks.length > 0 && differenceInCalendarDays(now, new Date(ref)) >= 14

  return (
    <>
        {needBackup && (
          <button onClick={() => push({ kind: 'settings' })} className="card mb-3 w-full px-4 py-3 text-left text-[13.5px] text-ink-2">
            Pense à une sauvegarde (rien n’est copié sur iCloud automatiquement) →
          </button>
        )}
        {tasks.length > 6 && (
          <>
            <input className="field mt-1" placeholder={`Filtrer ${tasks.length} tâches (mot, #tag)…`} value={q} onChange={(e) => setQ(e.target.value)} />
            {usedProjects.length > 0 && (
              <div className="-mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4 pb-1">
                {[['', 'Tout'], ...usedProjects.map((id) => [id, projects.get(id)!]), ['none', 'Sans projet']].map(([id, label]) => (
                  <button key={id || 'all'} onClick={() => setFilter(id || null)} className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] ${(filter ?? '') === id ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-2'}`}>{label}</button>
                ))}
              </div>
            )}
          </>
        )}
        {tasks.length === 0 && <Empty>Aucune tâche active. Capture avec le bouton ＋ ou la barre Jarvis.</Empty>}
        {tasks.length > 0 && shown.length === 0 && <Empty>Aucune tâche ne correspond.</Empty>}

        {SECTIONS.map(({ key, label, collapsible }) => {
          const list = grouped.get(key) ?? []
          if (list.length === 0) return null
          const isOpen = !collapsible || open[key] || Boolean(nq)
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

        <div className="mt-10 px-1 text-[12px] text-ink-3">
          <button className="tap -ml-1 px-1" onClick={() => push({ kind: 'archive' })}>Archives & fantômes</button>
        </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={a.snooze} />
    </>
  )
}
