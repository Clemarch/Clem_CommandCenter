import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note } from '../../db/types'
import { Header, Button, Empty } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { ago } from '../../lib/format'
import { normalizePhrase } from '../../lib/text'
import { firstLine, plainText } from '../../lib/markdown'
import { noteWeights } from '../../domain/actions'
import { noteRanking } from '../../domain/network'

type SortMode = 'useful' | 'recent' | 'az'

export function NotesView() {
  const { push } = useNav()
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortMode>(() => (localStorage.getItem('notesSort') as SortMode | null) ?? 'useful')
  const pick = (m: SortMode) => { setSort(m); localStorage.setItem('notesSort', m) }
  const notes = useLiveQuery(async () => (await db.notes.filter((n) => !n.deletedAt).toArray()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [], [] as Note[])
  const linkCounts = useLiveQuery(async () => {
    const m = new Map<string, number>()
    for (const l of await db.noteLinks.toArray()) m.set(l.fromId, (m.get(l.fromId) ?? 0) + 1)
    return m
  }, [], new Map<string, number>())
  const weights = useLiveQuery(() => noteWeights(), [notes], new Map<string, number>())
  // Réseau pondéré : ce qui sert les tâches vivantes d'abord, puis fraîcheur, usage et liens
  const rank = useLiveQuery(() => noteRanking(), [notes], new Map<string, { score: number; forTask?: string }>())
  const toReread = useMemo(() => notes.filter((n) => (weights.get(n.id) ?? 0) >= 0.3).sort((a, b) => (weights.get(b.id) ?? 0) - (weights.get(a.id) ?? 0)).slice(0, 3), [notes, weights])
  const shown = useMemo(() => {
    const nq = normalizePhrase(q)
    const list = nq ? notes.filter((n) => normalizePhrase(`${n.title} ${n.body}`).includes(nq)) : [...notes]
    const label = (n: Note) => n.title || firstLine(n.body) || ''
    if (sort === 'az') list.sort((a, b) => label(a).localeCompare(label(b), 'fr'))
    else if (sort === 'useful') list.sort((a, b) => (rank.get(b.id)?.score ?? weights.get(b.id) ?? 0) - (rank.get(a.id)?.score ?? weights.get(a.id) ?? 0))
    return list
  }, [notes, q, sort, rank, weights])
  return (
    <>
      <Header title="Notes" kicker="Reliées automatiquement" right={<Button variant="ghost" onClick={() => push({ kind: 'note' })}>＋ Note</Button>} />
      <div className="px-4">
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
          <input type="search" className="field !pl-9" placeholder="Rechercher" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="segmented mt-2" role="radiogroup" aria-label="Trier les notes">
          {([['useful', 'Utiles maintenant'], ['recent', 'Récentes'], ['az', 'A–Z']] as Array<[SortMode, string]>).map(([m, l]) => (
            <button key={m} type="button" aria-pressed={sort === m} onClick={() => pick(m)}>{l}</button>
          ))}
        </div>
        {!q && sort === 'recent' && notes.length > 5 && toReread.length > 0 && (
          <div className="mt-3">
            <div className="kicker mb-1.5 px-1">À relire · utiles en ce moment</div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {toReread.map((n) => (
                <button key={n.id} onClick={() => push({ kind: 'note', id: n.id })} className="card w-44 shrink-0 px-3 py-2.5 text-left">
                  <div className="truncate text-[14.5px] font-semibold">{n.title || firstLine(n.body) || 'Sans titre'}</div>
                  <div className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{plainText(n.body)}</div>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="mt-3 space-y-2">
          {shown.length === 0 && <Empty>{q ? 'Aucun résultat.' : 'Pas encore de note. Capture une idée, puis « Note » dans l’Inbox.'}</Empty>}
          {shown.map((n) => (
            <button key={n.id} onClick={() => push({ kind: 'note', id: n.id })} className="card block w-full px-4 py-3 text-left active:opacity-70">
              <div className="truncate text-[16px] font-semibold">{n.title || firstLine(n.body) || 'Sans titre'}</div>
              <div className="mt-0.5 line-clamp-2 text-[13.5px] text-ink-2">{plainText(n.body)}</div>
              <div className="num mt-1 truncate text-[12px] text-ink-3">{sort === 'useful' && rank.get(n.id)?.forTask ? <span className="text-accent">Pour : {rank.get(n.id)!.forTask} · </span> : null}{ago(n.updatedAt)}{(linkCounts.get(n.id) ?? 0) > 0 && ` · ${linkCounts.get(n.id)} liens`}</div>
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
