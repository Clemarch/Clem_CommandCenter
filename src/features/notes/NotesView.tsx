/**
 * Notes (V0.31) : aussi direct que l'app Notes, mieux rangé.
 * - Le bouton ✎ (en bas à droite, toujours là) ouvre une note prête à écrire, clavier ouvert.
 * - Épinglées en tête, puis par date ; filtres « À classer », par projet, par tag.
 * - « À classer » : le projet est suggéré d'après le texte, rangé d'un geste.
 * - V0.35 : « Par projet » range tout par projet, chaque projet a sa couleur (pastille, bord, en-tête).
 * - V0.36 : la recherche lit aussi le texte des PDF joints aux notes.
 */
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note } from '../../db/types'
import { Header, Button, Empty, MoreHint } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { ago } from '../../lib/format'
import { normalizePhrase } from '../../lib/text'
import { noteWeights, setNoteMeta } from '../../domain/actions'
import { noteRanking } from '../../domain/network'
import { groupNotes, isUnsorted, noteHasMore, noteTitle } from '../../domain/notes/organize'
import { projectChoices } from '../../domain/projectGuess'
import { ProjectChoices } from '../../ui/ProjectChoices'
import { tidyMailNotes } from '../../domain/docFiling'
import { getCards, isJustDoc, readMissing } from '../../domain/docs'
import { DocumentsView } from '../docs/DocumentsView'
import { projectColor } from '../projectColor'
import { createNotebook, fileQuietNotes, notebookSuggestions } from '../../domain/notes/notebook'
import type { Project } from '../../db/types'

import { useToast } from '../../ui/Toast'
import { RereadInvite } from './RereadInvite'

export { projectColor }

type Filter = { kind: 'all' } | { kind: 'unsorted' } | { kind: 'useful' } | { kind: 'project'; id: string } | { kind: 'tag'; tag: string }

/** V0.52 : l'onglet Notes a deux faces, Notes et Documents (tous les PDF, avec leur fiche). */
export function NotesView() {
  const [docs, setDocs] = useState(() => localStorage.getItem('notes:tab') === 'docs')
  const [asked, setAsked] = useState('')
  const show = (v: boolean) => { setDocs(v); localStorage.setItem('notes:tab', v ? 'docs' : 'notes') }
  // Les PDF arrivés avant la V0.52 reçoivent leur fiche ici, une fois
  useEffect(() => { void tidyMailNotes().catch(() => {}).then(() => readMissing()).catch(() => {}) }, [])
  const tabs = (
    <div className="segmented mb-2" role="tablist" aria-label="Notes ou documents">
      <button role="tab" type="button" aria-selected={!docs} aria-pressed={!docs} onClick={() => { setAsked(''); show(false) }}>Notes</button>
      <button role="tab" type="button" aria-selected={docs} aria-pressed={docs} onClick={() => show(true)}>Documents</button>
    </div>
  )
  return docs ? <DocumentsView tabs={tabs} initial={asked} /> : <NotesList tabs={tabs} onDocs={(q) => { setAsked(q); show(true) }} />
}

function NotesList({ tabs, onDocs }: { tabs: ReactNode; onDocs: (q: string) => void }) {
  const { push } = useNav()
  const toast = useToast()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>({ kind: 'all' })
  const [byProject, setByProject] = useState(() => localStorage.getItem('notes:by') === 'project')
  const toggleBy = (v: boolean) => { setByProject(v); localStorage.setItem('notes:by', v ? 'project' : 'date') }
  // V0.52 : une note vide qui ne fait que porter un PDF est un document : elle vit dans l'autre onglet
  const cards = useLiveQuery(async () => new Set(Object.keys(await getCards())), [], new Set<string>())
  const everyNote = useLiveQuery(() => db.notes.filter((n) => !n.deletedAt).toArray(), [], [] as Note[])
  const notes = useMemo(() => everyNote.filter((n) => !isJustDoc(n, cards)), [everyNote, cards])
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
    const ids = everyNote.flatMap((n) => n.attachmentIds)
    if (!ids.length) return new Map<string, string>()
    const docs = await db.attachments.where('id').anyOf(ids).toArray()
    return new Map(docs.filter((d) => d.text).map((d) => [d.id, d.text!]))
  }, [searching, everyNote], new Map<string, string>())

  // V0.41 : listes longues fluides. Le texte de recherche de chaque note est préparé une fois (pas à chaque lettre),
  // et la saisie reste prioritaire : le filtrage suit juste après (useDeferredValue)
  const dq = useDeferredValue(q)
  const filtering = dq.trim().length > 0
  const hays = useMemo(() => (filtering ? new Map(everyNote.map((n) => [n.id, normalizePhrase(`${n.title} ${n.body} ${n.tags.join(' ')} ${n.attachmentIds.map((id) => pdfText.get(id) ?? '').join(' ')}`)])) : null), [filtering, everyNote, pdfText])
  const foundDocs = useMemo(() => { const w = normalizePhrase(dq).split(' ').filter(Boolean); return hays && w.length ? everyNote.filter((n) => isJustDoc(n, cards) && w.every((x) => hays.get(n.id)?.includes(x))).length : 0 }, [dq, hays, everyNote, cards])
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
  // V0.60 : les projets possibles (3 au plus), pas un seul imposé
  const guessFor = (n: Note) => (guessData ? projectChoices(`${n.title} ${n.body.slice(0, 4000)}`, { projects, notes, ...guessData }).choices.map((g) => g.project) : [])

  // V0.57 : notes de Reels restées brutes (« Jarvis dessin --- [Reel Instagram : … ») remises au propre, avec Annuler
  useEffect(() => {
    void (async () => {
      const [{ repairSharedNotes }, { aiEndpoint }] = await Promise.all([import('../../domain/notes/recap'), import('../../domain/jarvis/run')])
      const r = await repairSharedNotes(await aiEndpoint())
      if (r.repaired.length) toast.show(`${r.repaired.length} note${r.repaired.length > 1 ? 's' : ''} de Reel remise${r.repaired.length > 1 ? 's' : ''} au propre`, { undo: r.undo })
    })().catch(() => {})
  }, [])
  // V0.48 : carnets de projet. Les notes au calme (non touchées depuis 10 min) d'un projet qui a un carnet y entrent
  useEffect(() => {
    void fileQuietNotes().then((r) => {
      if (!r.filed.length) return
      const books = [...new Set(r.filed.map((f) => f.project.name))]
      toast.show(`${r.filed.length} note${r.filed.length > 1 ? 's' : ''} ajoutée${r.filed.length > 1 ? 's' : ''} au carnet ${books.join(', ')}`, { undo: r.undo })
    }).catch(() => {})
  }, [])
  const [later, setLater] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('notes:bookLater') ?? '[]') as string[] } catch { return [] } })
  const bookIdeas = useLiveQuery(() => notebookSuggestions(), [notes], [])
  const idea = bookIdeas.find((x) => !later.includes(x.project.id))
  const makeBook = async (projectId: string) => {
    const r = await createNotebook(projectId)
    toast.show(r.message, { undo: r.undo, action: { label: 'Ouvrir', run: () => push({ kind: 'note', id: r.id }) } })
  }
  const notNow = (projectId: string) => { const next = [...later, projectId]; setLater(next); localStorage.setItem('notes:bookLater', JSON.stringify(next)) }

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
        {tabs}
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

        {idea && !q && (filter.kind === 'all' || (filter.kind === 'project' && filter.id === idea.project.id)) && (
          <div className="card mt-3 p-3" aria-label="Carnet de projet proposé">
            <p className="text-[14.5px]"><b>📓 {idea.project.emoji ? `${idea.project.emoji} ` : ''}{idea.project.name}</b> : {idea.count} notes séparées</p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">Réunies en un carnet rangé par rubrique (où manger, à voir, pratique…). Les prochaines notes du projet y entreront toutes seules, avec Annuler. Sans IA.</p>
            <div className="mt-2 flex gap-2">
              <Button variant="primary" className="flex-1 !py-2 text-[14px]" onClick={() => void makeBook(idea.project.id)}>Réunir en carnet</Button>
              <Button variant="ghost" className="!py-2 text-[14px]" onClick={() => notNow(idea.project.id)}>Plus tard</Button>
            </div>
          </div>
        )}
        {!q && filter.kind === 'all' && <RereadInvite />}
        {foundDocs > 0 && <Button variant="tinted" className="mt-3 w-full" onClick={() => onDocs(q)}>{foundDocs} document{foundDocs > 1 ? 's' : ''} correspond{foundDocs > 1 ? 'ent' : ''} : voir</Button>}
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
                const suggestion = filter.kind === 'unsorted' || (byProject && !n.projectId) ? guessFor(n) : []
                const proj = n.projectId ? projectById.get(n.projectId) : undefined
                return (
                  <div key={n.id} className="px-4 py-3" style={proj ? { boxShadow: `inset 4px 0 0 ${projectColor(proj.id)}` } : undefined}>
                    <button onClick={() => push({ kind: 'note', id: n.id })} className="block w-full text-left active:opacity-70">
                      <div className="flex items-center gap-1.5"><span className="min-w-0 wrap-anywhere text-[16px] font-semibold">{n.pinned && !s.title.startsWith('Épinglées') ? '📌 ' : ''}{noteTitle(n)}</span>{noteHasMore(n) && <MoreHint />}</div>
                      {proj && !s.project && <div className="mt-0.5 text-[12px] font-semibold" style={{ color: projectColor(proj.id) }}>{proj.emoji ? `${proj.emoji} ` : ''}{proj.name}</div>}
                      <div className="num mt-0.5 text-[12.5px] text-ink-3">{ago(n.updatedAt)}</div>
                      {filter.kind === 'useful' && rank.get(n.id)?.forTask && <div className="mt-0.5 wrap-anywhere text-[12px] text-accent">Pour : {rank.get(n.id)!.forTask}</div>}
                    </button>
                    {!!suggestion?.length && (
                      <div className="mt-2">
                        <p className="mb-1 text-[12px] text-ink-3">Ranger dans :</p>
                        <ProjectChoices choices={suggestion} projects={projects} suggestedName={noteTitle(n).split(/\s+/).slice(0, 3).join(' ')} onPick={(pid, name) => void file(n, pid, name)} />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
      {/* V0.45 : le crayon « Nouvelle note » est désormais sur toutes les pages (boutons flottants) */}
    </>
  )
}
