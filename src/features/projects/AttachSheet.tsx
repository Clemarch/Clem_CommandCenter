import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Sheet } from '../../ui/Sheet'
import { setListProject, setNoteMeta, setTaskProject } from '../../domain/actions'
import { firstLine } from '../../lib/markdown'
import { stripAccents } from '../../lib/text'

export type AttachKind = 'task' | 'note' | 'list'
const TITLES: Record<AttachKind, string> = { task: 'Rattacher une tâche ou un fil', note: 'Rattacher une note', list: 'Rattacher une liste' }

/** Choisir des éléments existants à ranger dans le projet. Ceux d'un autre projet sont signalés (ils changent de projet). */
export function AttachSheet({ projectId, kind, onClose }: { projectId: string; kind: AttachKind | null; onClose: () => void }) {
  const [q, setQ] = useState('')
  const rows = useLiveQuery(async () => {
    if (!kind) return []
    const projects = new Map((await db.projects.toArray()).map((p) => [p.id, p]))
    const items: Array<{ id: string; label: string; projectId?: string; sub?: string }> =
      kind === 'task' ? (await db.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift') && t.projectId !== projectId).toArray())
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((t) => ({ id: t.id, label: t.title, projectId: t.projectId, sub: t.kind === 'thread' ? 'Fil continu' : undefined }))
      : kind === 'note' ? (await db.notes.filter((n) => !n.deletedAt && n.projectId !== projectId).toArray())
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((n) => ({ id: n.id, label: n.title || firstLine(n.body) || 'Sans titre', projectId: n.projectId }))
      : (await db.lists.filter((l) => !l.deletedAt && l.projectId !== projectId).toArray()).map((l) => ({ id: l.id, label: l.name, projectId: l.projectId }))
    return items.map((i) => ({ ...i, other: i.projectId ? projects.get(i.projectId)?.name : undefined }))
  }, [kind, projectId], [])
  const key = stripAccents(q.toLowerCase())
  const shown = rows.filter((r) => !key || stripAccents(r.label.toLowerCase()).includes(key)).slice(0, 50)
  const attach = (id: string) => kind === 'task' ? setTaskProject(id, projectId) : kind === 'note' ? setNoteMeta(id, { projectId }) : setListProject(id, projectId)

  return (
    <Sheet open={!!kind} onClose={() => { setQ(''); onClose() }} title={kind ? TITLES[kind] : ''}>
      <input className="field" placeholder="Filtrer…" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="mt-2 max-h-[55dvh] divide-y divide-line overflow-y-auto pb-2">
        {shown.length === 0 && <li className="py-3 text-[14px] text-ink-3">Rien à rattacher.</li>}
        {shown.map((r) => (
          <li key={r.id}>
            <button className="flex w-full items-center gap-3 py-3 text-left active:opacity-60" onClick={() => attach(r.id)}>
              <span className="min-w-0 flex-1">
                <span className="block wrap-anywhere text-[15.5px]">{r.label}</span>
                {(r.sub || r.other) && <span className="block text-[12.5px] text-ink-3">{[r.sub, r.other && `dans « ${r.other} »`].filter(Boolean).join(' · ')}</span>}
              </span>
              <span className="text-[14px] font-semibold text-accent">Ajouter</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
