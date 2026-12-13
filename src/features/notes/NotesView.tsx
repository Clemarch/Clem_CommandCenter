/**
 * Notes (V0.31) : aussi direct que l'app Notes, mieux rangé.
 * - Le bouton ✎ (en bas à droite, toujours là) ouvre une note prête à écrire, clavier ouvert.
 * - Épinglées en tête, puis par date ; filtres « À classer », par projet, par tag.
 * - « À classer » : le projet est suggéré d'après le texte, rangé d'un geste.
 */
import { ABOVE_NAV } from '../../lib/chrome'
import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note } from '../../db/types'
import { Header, Button, Empty } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { ago } from '../../lib/format'
import { normalizePhrase } from '../../lib/text'
import { plainText } from '../../lib/markdown'
import { noteWeights, setNoteMeta } from '../../domain/actions'
import { noteRanking } from '../../domain/network'
import { groupNotes, isUnsorted, noteTitle, suggestProject } from '../../domain/notes/organize'
import { useToast } from '../../ui/Toast'

type Filter = { kind: 'all' } | { kind: 'unsorted' } | { kind: 'useful' } | { kind: 'project'; id: string } | { kind: 'tag'; tag: string }

export function NotesView() {
  const { push } = useNav()
  const toast = useToast()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>({ kind: 'all' })
  const notes = useLiveQuery(() => db.notes.filter((n) => !n.deletedAt).toArray(), [], [] as Note[])
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const weights = useLiveQuery(() => noteWeights(), [notes], new Map<string, number>())
  // Réseau pondéré : ce qui sert les tâches vivantes d'abord, puis fraîcheur, usage et liens
  const rank = useLiveQuery(() => noteRanking(), [notes], new Map<string, { score: number; forTask?: string }>())

  const projectsWithNotes = useMemo(() => projects.filter((p) => notes.some((n) => n.projectId === p.id)), [projects, notes])
  const topTags = useMemo(() => {
    const c = new Map<string, number>()
    for (const n of notes) for (const t of n.tags) c.set(t, (c.get(t) ?? 0) + 1)
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t)
  }, [notes])
  const unsorted = useMemo(() => notes.filter(isUnsorted), [notes])

  const shown = useMemo(() => {
    const nq = normalizePhrase(q)
    let list = nq ? notes.filter((n) => nq.split(' ').every((w) => normalizePhrase(`${n.title} ${n.body} ${n.tags.join(' ')}`).includes(w))) : notes
    if (filter.kind === 'unsorted') list = list.filter(isUnsorted)
    else if (filter.kind === 'project') list = list.filter((n) => n.projectId === filter.id)
    else if (filter.kind === 'tag') list = list.filter((n) => n.tags.includes(filter.tag))
    return list
  }, [notes, q, filter])
  const sections = useMemo(() => {
    if (filter.kind !== 'useful') return groupNotes(shown)
    const useful = [...shown].sort((a, b) => (rank.get(b.id)?.score ?? weights.get(b.id) ?? 0) - (rank.get(a.id)?.score ?? weights.get(a.id) ?? 0)).slice(0, 30)
    return [{ title: 'Utiles maintenant', notes: useful }]
  }, [shown, filter, rank, weights])

  const file = async (n: Note, projectId: string, name: string) => {
    await setNoteMeta(n.id, { projectId })
    toast.show(`Rangée dans ${name}`, { undo: () => setNoteMeta(n.id, { projectId: null }) })
  }
  const chip = (active: boolean, label: string, onClick: () => void, key?: string) => (
    <button key={key ?? label} className={`shrink-0 rounded-full px-3 py-1.5 text-[13.5px] ${active ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`} onClick={onClick}>{label}</button>
  )

  return (
    <>
      <Header title="Notes" kicker={`${notes.length} note${notes.length > 1 ? 's' : ''}${unsorted.length ? ` · ${unsorted.length} à classer` : ''}`} />
      <div className="px-4 pb-28">
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
          <input type="search" className="field !pl-9" placeholder="Rechercher dans les notes" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
          {chip(filter.kind === 'all', 'Toutes', () => setFilter({ kind: 'all' }))}
          {unsorted.length > 0 && chip(filter.kind === 'unsorted', `À classer ${unsorted.length}`, () => setFilter({ kind: 'unsorted' }))}
          {chip(filter.kind === 'useful', 'Utiles maintenant', () => setFilter({ kind: 'useful' }))}
          {projectsWithNotes.map((p) => chip(filter.kind === 'project' && filter.id === p.id, `${p.emoji ? p.emoji + ' ' : ''}${p.name}`, () => setFilter({ kind: 'project', id: p.id }), p.id))}
          {topTags.map((t) => chip(filter.kind === 'tag' && filter.tag === t, `#${t}`, () => setFilter({ kind: 'tag', tag: t }), `#${t}`))}
        </div>

        {shown.length === 0 && <Empty>{q ? 'Aucune note ne correspond.' : filter.kind === 'unsorted' ? 'Tout est classé.' : 'Pas encore de note. Touche ✎ pour écrire.'}</Empty>}
        {sections.map((s) => (
          <section key={s.title} className="mt-4">
            <div className="kicker mb-1.5 px-1">{s.title === 'Épinglées' ? '📌 ' : ''}{s.title}</div>
            <div className="card divide-y divide-line">
              {s.notes.map((n) => {
                const suggestion = filter.kind === 'unsorted' ? suggestProject(n, projects) : undefined
                return (
                  <div key={n.id} className="px-4 py-3">
                    <button onClick={() => push({ kind: 'note', id: n.id })} className="block w-full text-left active:opacity-70">
                      <div className="truncate text-[16px] font-semibold">{noteTitle(n)}</div>
                      <div className="mt-0.5 truncate text-[13.5px] text-ink-2"><span className="num text-ink-3">{ago(n.updatedAt)}</span> {plainText(n.body).replace(noteTitle(n), '').trim().slice(0, 120) || 'Pas de texte'}</div>
                      {filter.kind === 'useful' && rank.get(n.id)?.forTask && <div className="mt-0.5 truncate text-[12px] text-accent">Pour : {rank.get(n.id)!.forTask}</div>}
                    </button>
                    {suggestion && (
                      <Button variant="tinted" className="mt-2 !px-3 !py-1.5 text-[13px]" onClick={() => file(n, suggestion.id, suggestion.name)}>Ranger dans {suggestion.emoji ? `${suggestion.emoji} ` : ''}{suggestion.name}</Button>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
      <button
        aria-label="Nouvelle note"
        onClick={() => push({ kind: 'note' })}
        // À gauche : la droite est au bouton Jarvis (ils se chevauchaient)
        className="vv-fix fixed left-3 z-30 flex h-[52px] w-[52px] items-center justify-center rounded-full bg-accent text-[22px] text-accent-ink shadow-lg shadow-accent/30 active:scale-95"
        style={{ bottom: ABOVE_NAV }}
      >✎</button>
    </>
  )
}
