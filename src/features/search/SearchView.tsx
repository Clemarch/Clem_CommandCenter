import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav, type Screen } from '../../app/nav'
import { normalizePhrase } from '../../lib/text'

interface Hit { key: string; label: string; sub?: string; screen: Screen }

const STATUS: Record<string, string> = { active: 'active', drift: 'à la dérive', ghost: 'fantôme', done: 'faite' }

export function SearchView() {
  const { pop, push } = useNav()
  const [q, setQ] = useState('')
  const data = useLiveQuery(async () => {
    const [tasks, items, lists, notes] = await Promise.all([db.tasks.toArray(), db.listItems.toArray(), db.lists.toArray(), db.notes.toArray()])
    return { tasks: tasks.filter((t) => !t.deletedAt), items: items.filter((i) => !i.deletedAt), lists: new Map(lists.map((l) => [l.id, l])), notes: notes.filter((n) => !n.deletedAt) }
  }, [])
  const groups = useMemo(() => {
    const nq = normalizePhrase(q)
    if (!data || nq.length < 2) return null
    const match = (...s: Array<string | undefined>) => normalizePhrase(s.filter(Boolean).join(' ')).includes(nq)
    const tasks: Hit[] = data.tasks.filter((t) => match(t.title, t.details))
      .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30).map((t) => ({ key: t.id, label: t.title, sub: STATUS[t.status], screen: { kind: 'task', id: t.id } }))
    const items: Hit[] = data.items.filter((i) => match(i.text, i.url)).slice(0, 30)
      .map((i) => ({ key: i.id, label: i.text, sub: `${data.lists.get(i.listId)?.name ?? 'Liste'}${i.done ? ' · coché' : ''}`, screen: { kind: 'list', id: i.listId } }))
    const notes: Hit[] = data.notes.filter((n) => match(n.title, n.body)).slice(0, 30)
      .map((n) => ({ key: n.id, label: n.title || n.body.slice(0, 60), screen: { kind: 'note', id: n.id } }))
    return { tasks, items, notes }
  }, [data, q])

  const block = (title: string, hits: Hit[]) => hits.length > 0 && (
    <section key={title}>
      <SectionTitle count={hits.length}>{title}</SectionTitle>
      <div className="card divide-y divide-line">
        {hits.map((h) => (
          <button key={h.key} onClick={() => push(h.screen)} className="block w-full px-4 py-3 text-left active:opacity-70">
            <div className="truncate text-[15.5px]">{h.label}</div>
            {h.sub && <div className="text-[12px] text-ink-3">{h.sub}</div>}
          </button>
        ))}
      </div>
    </section>
  )

  return (
    <>
      <Header title="Rechercher" onBack={pop} />
      <div className="px-4">
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
          <input autoFocus type="search" className="field !pl-9" placeholder="Tâches, listes, notes…" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
        </label>
        {groups && !groups.tasks.length && !groups.items.length && !groups.notes.length && <Empty>Rien trouvé.</Empty>}
        {groups && [block('Tâches', groups.tasks), block('Listes', groups.items), block('Notes', groups.notes)]}
      </div>
    </>
  )
}
