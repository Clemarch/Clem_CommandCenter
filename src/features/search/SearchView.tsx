import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav, type Screen } from '../../app/nav'
import { normalizePhrase } from '../../lib/text'
import { firstLine } from '../../lib/markdown'
import { tagKey } from '../../domain/rules/tags'

interface Hit { key: string; label: string; sub?: string; screen: Screen }

const STATUS: Record<string, string> = { active: 'active', drift: 'à la dérive', ghost: 'fantôme', done: 'faite' }

export function SearchView({ initial }: { initial?: string }) {
  const { pop, push } = useNav()
  const [q, setQ] = useState(initial ?? '')
  const data = useLiveQuery(async () => {
    const [tasks, items, lists, notes, projects] = await Promise.all([db.tasks.toArray(), db.listItems.toArray(), db.lists.toArray(), db.notes.toArray(), db.projects.toArray()])
    const aliases = ((await db.meta.get('tagAliases'))?.value ?? {}) as Record<string, string>
    return { aliases, tasks: tasks.filter((t) => !t.deletedAt), items: items.filter((i) => !i.deletedAt), lists: new Map(lists.map((l) => [l.id, l])), notes: notes.filter((n) => !n.deletedAt), projects: projects.filter((p) => !p.deletedAt) }
  }, [])
  const groups = useMemo(() => {
    if (!data) return null
    // « #santé » : recherche par tag exact
    const rawTag = q.trim().startsWith('#') ? tagKey(q.trim()) : undefined
    const tagQuery = rawTag && data.aliases[rawTag] ? tagKey(data.aliases[rawTag]) : rawTag
    const nq = normalizePhrase(q)
    if (!tagQuery && nq.length < 2) return null
    const hasTag = (tags?: string[]) => Boolean(tagQuery && tags?.some((t) => tagKey(t) === tagQuery))
    const textMatch = (...s: Array<string | undefined>) => normalizePhrase(s.filter(Boolean).join(' ')).includes(nq)
    const match = (...s: Array<string | undefined>) => (tagQuery ? false : textMatch(...s))
    const projects: Hit[] = tagQuery ? [] : data.projects.filter((p) => match(p.name, p.description)).map((p) => ({ key: p.id, label: `${p.emoji ? p.emoji + ' ' : ''}${p.name}`, sub: 'projet', screen: { kind: 'project', id: p.id } }))
    const tasks: Hit[] = data.tasks.filter((t) => hasTag(t.tags) || match(t.title, t.details))
      .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30).map((t) => ({ key: t.id, label: t.title, sub: STATUS[t.status], screen: { kind: 'task', id: t.id } }))
    const items: Hit[] = data.items.filter((i) => match(i.text, i.url)).slice(0, 30)
      .map((i) => ({ key: i.id, label: i.text, sub: `${data.lists.get(i.listId)?.name ?? 'Liste'}${i.done ? ' · coché' : ''}`, screen: { kind: 'list', id: i.listId } }))
    const notes: Hit[] = data.notes.filter((n) => hasTag(n.tags) || match(n.title, n.body)).slice(0, 30)
      .map((n) => ({ key: n.id, label: n.title || firstLine(n.body).slice(0, 60), screen: { kind: 'note', id: n.id } }))
    return { projects, tasks, items, notes }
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
          <input autoFocus type="search" className="field !pl-9" placeholder="Tâches, projets, listes, notes, #tag…" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
        </label>
        {groups && !groups.projects.length && !groups.tasks.length && !groups.items.length && !groups.notes.length && <Empty>Rien trouvé.</Empty>}
        {groups && [block('Projets', groups.projects), block('Tâches', groups.tasks), block('Listes', groups.items), block('Notes', groups.notes)]}
        {!groups && <p className="px-1 pt-3 text-[13px] text-ink-3">Astuce : tape « #santé » pour voir tout ce qui porte ce tag.</p>}
      </div>
    </>
  )
}
