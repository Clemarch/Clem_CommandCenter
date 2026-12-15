/**
 * Notes (V0.31) : aussi direct que l'app Notes, mieux rangé.
 * - Le bouton ✎ (en bas à droite, toujours là) ouvre une note prête à écrire, clavier ouvert.
 * - Épinglées en tête, puis par date ; filtres « À classer », par projet, par tag.
 * - « À classer » : le projet est suggéré d'après le texte, rangé d'un geste.
 * - V0.35 : « Par projet » range tout par projet, chaque projet a sa couleur (pastille, bord, en-tête).
 * - V0.36 : la recherche lit aussi le texte des PDF joints aux notes.
 */
import { ABOVE_NAV } from '../../lib/chrome'
import { useDeferredValue, useMemo, useState } from 'react'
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
import { groupNotes, isUnsorted, noteTitle } from '../../domain/notes/organize'
import { guessProject } from '../../domain/projectGuess'
import type { Project } from '../../db/types'

/** V0.35 : une couleur stable par projet (même projet, même couleur partout). */
const PALETTE = ['#ff9500', '#34c759', '#007aff', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00', '#a2845e', '#30b0c7', '#5856d6']
export function projectColor(id: string): string {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}
import { useToast } from '../../ui/Toast'

type Filter = { kind: 'all' } | { kind: 'unsorted' } | { kind: 'useful' } | { kind: 'project'; id: string } | { kind: 'tag'; tag: string }

export function NotesView() {
  const { push } = useNav()
  const toast = useToast()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>({ kind: 'all' })
  const [byProject, setByProject] = useState(() => localStorage.getItem('notes:by') === 'project')
  const toggleBy = (v: boolean) => { setByProject(v); localStorage.setItem('notes:by', v ? 'project' : 'date') }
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

  // V0.36 : texte des PDF joints, lu seulement pendant une recherche (jamais les fichiers eux-mêmes)
  const searching = q.trim().length > 1
  const pdfText = useLiveQuery(async () => {
    if (!searching) return new Map<string, string>()
    const ids = notes.flatMap((n) => n.attachmentIds)
    if (!ids.length) return new Map<string, string>()
    const docs = await db.attachments.where('id').anyOf(ids).toArray()
    return new Map(docs.filter((d) => d.text).map((d) => [d.id, d.text!]))
  }, [searching, notes], new Map<string, string>())

  // V0.41 : listes longues fluides. Le texte de recherche de chaque note est préparé une fois (pas à chaque lettre),
  // et la saisie reste prioritaire : le filtrage suit juste après (useDeferredValue)
  const dq = useDeferredValue(q)
  const filtering = dq.trim().length > 0
  const hays = useMemo(() => (filtering ? new Map(notes.map((n) => [n.id, normalizePhrase(`${n.title} ${n.body} ${n.tags.join(' ')} ${n.attachmentIds.map((id) => pdfText.get(id) ?? '').join(' ')}`)])) : null), [filtering, notes, pdfText])
  const shown = useMemo(() => {
    const nq = normalizePhrase(dq)
    let list = nq && hays ? notes.filter((n) => { const h = hays.get(n.id) ?? ''; return nq.split(' ').every((w) => h.includes(w)) }) : notes
    if (filter.kind === 'unsorted') list = list.filter(isUnsorted)
    else if (filter.kind === 'project') list = list.filter((n) => n.projectId === filter.id)
    else if (filter.kind === 'tag') list = list.filter((n) => n.tags.includes(filter.tag))
    return list
  }, [notes, dq, filter, hays])
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const sections = useMemo((): Array<{ title: string; notes: Note[]; project?: Project }> => {
    if (byProject && filter.kind !== 'useful' && filter.kind !== 'project') {
      const sorted = [...shown].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
      const out = projects.filter((p) => sorted.some((n) => n.projectId === p.id)).map((p) => ({ title: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`, notes: sorted.filter((n) => n.projectId === p.id), project: p }))
      const loose = sorted.filter((n) => !n.projectId || !projectById.has(n.projectId))
      return loose.length ? [...out, { title: 'Sans projet', notes: loose }] : out
    }
    if (filter.kind !== 'useful') return groupNotes(shown)
    const useful = [...shown].sort((a, b) => (rank.get(b.id)?.score ?? weights.get(b.id) ?? 0) - (rank.get(a.id)?.score ?? weights.get(a.id) ?? 0)).slice(0, 30)
    return [{ title: 'Utiles maintenant', notes: useful }]
  }, [shown, filter, rank, weights, byProject, projects, projectById])
  // Suggestions de projet pour les notes sans projet (vocabulaire de chaque projet, sans IA)
  const guessData = useLiveQuery(async () => {
    const [tasks, lists, listItems] = await Promise.all([db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray()])
    return { tasks, lists, listItems }
  }, [], null)
  const guessFor = (n: Note) => (guessData ? guessProject(`${n.title} ${n.body.slice(0, 4000)}`, { projects, notes, ...guessData })?.project : undefined)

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
        <div className="mt-2 flex gap-1 rounded-xl bg-bg-3 p-1 text-[13.5px]" role="tablist" aria-label="Ranger les notes">
          <button role="tab" aria-selected={!byProject} className={`flex-1 rounded-lg py-1.5 ${!byProject ? 'bg-bg-1 font-semibold shadow-sm' : 'text-ink-2'}`} onClick={() => toggleBy(false)}>Par date</button>
          <button role="tab" aria-selected={byProject} className={`flex-1 rounded-lg py-1.5 ${byProject ? 'bg-bg-1 font-semibold shadow-sm' : 'text-ink-2'}`} onClick={() => toggleBy(true)}>Par projet</button>
        </div>
        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
          {chip(filter.kind === 'all', 'Toutes', () => setFilter({ kind: 'all' }))}
          {unsorted.length > 0 && chip(filter.kind === 'unsorted', `À classer ${unsorted.length}`, () => setFilter({ kind: 'unsorted' }))}
          {chip(filter.kind === 'useful', 'Utiles maintenant', () => setFilter({ kind: 'useful' }))}
          {projectsWithNotes.map((p) => (
            <button key={p.id} className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13.5px] ${filter.kind === 'project' && filter.id === p.id ? 'text-white' : 'bg-bg-3 text-ink-2'}`}
              style={filter.kind === 'project' && filter.id === p.id ? { background: projectColor(p.id) } : undefined} onClick={() => setFilter(filter.kind === 'project' && filter.id === p.id ? { kind: 'all' } : { kind: 'project', id: p.id })}>
              <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: filter.kind === 'project' && filter.id === p.id ? '#fff' : projectColor(p.id) }} />{p.emoji ? `${p.emoji} ` : ''}{p.name}
            </button>
          ))}
          {topTags.map((t) => chip(filter.kind === 'tag' && filter.tag === t, `#${t}`, () => setFilter({ kind: 'tag', tag: t }), `#${t}`))}
        </div>

        {shown.length === 0 && <Empty>{q ? 'Aucune note ne correspond.' : filter.kind === 'unsorted' ? 'Tout est classé.' : 'Pas encore de note. Touche ✎ pour écrire.'}</Empty>}
        {sections.map((s) => (
          <section key={s.title} className="cv-auto mt-4">
            {s.project ? (
              <button className="mb-1.5 flex w-full items-center gap-2 px-1 text-left" onClick={() => setFilter({ kind: 'project', id: s.project!.id })}>
                <span aria-hidden className="h-3 w-3 rounded-full" style={{ background: projectColor(s.project.id) }} />
                <span className="text-[15px] font-semibold" style={{ color: projectColor(s.project.id) }}>{s.title}</span>
                <span className="text-[13px] text-ink-3">{s.notes.length}</span>
              </button>
            ) : <div className="kicker mb-1.5 px-1">{s.title === 'Épinglées' ? '📌 ' : ''}{s.title}</div>}
            <div className="card divide-y divide-line overflow-hidden">
              {s.notes.map((n) => {
                const suggestion = filter.kind === 'unsorted' || (byProject && !n.projectId) ? guessFor(n) : undefined
                const proj = n.projectId ? projectById.get(n.projectId) : undefined
                return (
                  <div key={n.id} className="px-4 py-3" style={proj ? { boxShadow: `inset 4px 0 0 ${projectColor(proj.id)}` } : undefined}>
                    <button onClick={() => push({ kind: 'note', id: n.id })} className="block w-full text-left active:opacity-70">
                      <div className="truncate text-[16px] font-semibold">{n.pinned && !s.title.startsWith('Épinglées') ? '📌 ' : ''}{noteTitle(n)}</div>
                      {proj && !s.project && <div className="mt-0.5 text-[12px] font-semibold" style={{ color: projectColor(proj.id) }}>{proj.emoji ? `${proj.emoji} ` : ''}{proj.name}</div>}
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
