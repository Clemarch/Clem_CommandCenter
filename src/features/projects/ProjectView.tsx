import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Note, Project, Task } from '../../db/types'
import { Header, Button, SectionTitle, Empty, MoreHint } from '../../ui/primitives'
import { noteHasMore } from '../../domain/notes/organize'
import { IconChevron } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { useNow } from '../../app/lifecycle'
import { createList, createTask, deleteProject, updateProject } from '../../domain/actions'
import { compareTasks } from '../../domain/rules/matrix'
import { fromLocalInput } from '../../lib/format'
import { TaskCard } from '../cockpit/TaskCard'
import { SnoozeSheet } from '../cockpit/SnoozeSheet'
import { useTaskActions } from '../cockpit/useTaskActions'
import { Related } from '../../ui/Related'
import { STATUS_LABEL } from './ProjectsView'
import { ago } from '../../lib/format'
import { useAttachmentUrl } from '../../ui/Attachment'
import { CoverSheet } from './CoverSheet'
import { StagesSection } from './Stages'
import { AttachSheet, type AttachKind } from './AttachSheet'
import { SituationCard } from './SituationCard'
import { firstLine } from '../../lib/markdown'
import { differenceInCalendarDays, format } from 'date-fns'
import { PdfViewer } from '../../ui/PdfViewer'
import type { TripRecord } from '../../domain/tripImport'

const EMOJIS = ['🌴', '✈️', '🏠', '💼', '🎓', '💪', '🎨', '📸', '💰', '❤️', '🧰', '🌱']

export function ProjectView({ id }: { id: string }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const now = useNow()
  const a = useTaskActions()
  const project = useLiveQuery(() => db.projects.get(id), [id])
  const tasks = useLiveQuery(() => db.tasks.where('projectId').equals(id).filter((t) => !t.deletedAt).toArray(), [id], [] as Task[])
  const notes = useLiveQuery(async () => (await db.notes.where('projectId').equals(id).filter((n) => !n.deletedAt).toArray()).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)), [id], [] as Note[])
  const lists = useLiveQuery(() => db.lists.where('projectId').equals(id).filter((l) => !l.deletedAt).toArray(), [id], [])
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [quick, setQuick] = useState('')
  const [quickThread, setQuickThread] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [pdfOpen, setPdfOpen] = useState(false)
  // Carnet de voyage lié à ce projet : son PDF se lit ici
  const trip = useLiveQuery(async () => Object.values(((await db.meta.get('trips'))?.value ?? {}) as Record<string, TripRecord>).find((t) => t.projectId === id) ?? null, [id], null)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [attach, setAttach] = useState<AttachKind | null>(null)
  const [stageFilter, setStageFilter] = useState<string | null>(null)
  const cover = useAttachmentUrl(project?.coverAttachmentId)

  useEffect(() => {
    if (project) { setName(project.name); setDesc(project.description) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id])

  if (!project) return <Header title="Projet introuvable" onBack={pop} />

  const stageIds = new Set((project.stages ?? []).map((s) => s.id))
  const active = tasks.filter((t) => (t.status === 'active' || t.status === 'drift') && (!stageFilter || (stageFilter === 'none' ? !t.stageId || !stageIds.has(t.stageId) : t.stageId === stageFilter))).sort(compareTasks)
  const done = tasks.filter((t) => t.status === 'done' || t.status === 'ghost')
  const total = tasks.filter((t) => t.kind === 'task').length
  const doneCount = tasks.filter((t) => t.kind === 'task' && t.status === 'done').length
  const save = (patch: Partial<Project>) => updateProject(id, patch)
  const dateInput = (label: string, key: 'startDate' | 'targetDate') => (
    <label className="flex items-center justify-between gap-3">
      <span className="text-[14px] text-ink-2">{label}</span>
      <input type="date" className="field num !w-auto" value={project[key] ? format(new Date(project[key]!), 'yyyy-MM-dd') : ''} onChange={(e) => save({ [key]: e.target.value ? fromLocalInput(`${e.target.value}T09:00`) : undefined })} />
    </label>
  )
  const span = timeSpan(project, now)
  const attachLink = (kind: AttachKind, label: string) => <button className="px-1 text-[14px] text-accent" onClick={() => setAttach(kind)}>{label}</button>

  return (
    <>
      <Header title="" kicker="Projet" onBack={pop} />
      <div className="space-y-3 px-4">
        {cover.url ? (
          <div className="relative overflow-hidden rounded-[20px] border border-line">
            <img src={cover.url} alt="" className="aspect-[16/9] w-full object-cover" />
            <button onClick={() => setCoverOpen(true)} className="glass absolute top-2 right-2 rounded-full px-3 py-1 text-[13px] font-semibold">Changer</button>
            {project.coverCredit && <a href={project.coverCredit.url} target="_blank" rel="noreferrer" className="absolute right-2 bottom-2 max-w-[80%] truncate rounded-full bg-black/45 px-2 py-0.5 text-[10.5px] text-white">Photo : {project.coverCredit.label}</a>}
          </div>
        ) : (
          <button onClick={() => setCoverOpen(true)} className="flex w-full items-center justify-center gap-2 rounded-[20px] border border-dashed border-line py-4 text-[14px] text-ink-3 active:opacity-70">🖼 Ajouter une couverture</button>
        )}
        <div className="flex items-center gap-3">
          <button onClick={() => setEmojiOpen((v) => !v)} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-bg-3 text-[28px]" aria-label="Changer l’icône">{project.emoji ?? '◆'}</button>
          <input className="min-w-0 flex-1 bg-transparent text-[28px] font-bold tracking-tight outline-none" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== project.name && save({ name: name.trim() })} />
        </div>
        {emojiOpen && (
          <div className="card flex flex-wrap gap-1 p-2">
            {EMOJIS.map((e) => <button key={e} className="tap text-[24px]" onClick={() => { save({ emoji: e }); setEmojiOpen(false) }}>{e}</button>)}
            <button className="tap px-2 text-[13px] text-ink-3" onClick={() => { save({ emoji: undefined }); setEmojiOpen(false) }}>Aucune</button>
          </div>
        )}
        <div className="segmented">
          {(Object.keys(STATUS_LABEL) as Project['status'][]).map((s) => (
            <button key={s} type="button" aria-pressed={project.status === s} onClick={() => save({ status: s })}>{STATUS_LABEL[s]}</button>
          ))}
        </div>
        <div className="card space-y-3 p-4">
          {dateInput('Début', 'startDate')}
          {dateInput('Fin', 'targetDate')}
          {span && <p className="num text-[13px] text-ink-3">{span}</p>}
          <textarea className="field min-h-16 text-[15px]" placeholder="Objectif, contexte…" value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== project.description && save({ description: desc })} />
          {total > 0 && (
            <div>
              <div className="num mb-1 text-[13px] text-ink-3">{doneCount}/{total} tâches faites</div>
              <div className="h-1.5 overflow-hidden rounded-full bg-bg-3"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((doneCount / total) * 100)}%` }} /></div>
            </div>
          )}
        </div>

        <SituationCard project={project} tasks={tasks} notes={notes} now={now} />

        {trip?.pdfId && (
          <button className="card tap mt-3 flex w-full items-center gap-3 p-3 text-left" onClick={() => setPdfOpen(true)}>
            <span className="text-[22px]">📄</span>
            <span className="flex-1"><span className="block text-[15px] font-semibold">Lire le carnet</span><span className="block text-[12.5px] text-ink-3">PDF{trip.version ? ` · version ${trip.version}` : ''} · hors ligne</span></span>
            <IconChevron className="text-ink-3" />
          </button>
        )}
        {pdfOpen && trip?.pdfId && <PdfViewer attachmentId={trip.pdfId} title={trip.title} onClose={() => setPdfOpen(false)} />}

        <StagesSection project={project} now={now} />

        <SectionTitle count={active.length}>Tâches & fils</SectionTitle>
        {(project.stages?.length ?? 0) > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {[{ id: null, name: 'Toutes' }, ...(project.stages ?? []), { id: 'none', name: 'Sans étape' }].map((s) => (
              <button key={s.id ?? 'all'} onClick={() => setStageFilter(s.id)} className={`shrink-0 rounded-full px-3 py-1.5 text-[13.5px] ${stageFilter === s.id ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`}>{s.name}</button>
            ))}
          </div>
        )}
        <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!quick.trim()) return; await createTask({ title: quick, projectId: id, stageId: stageFilter && stageFilter !== 'none' ? stageFilter : undefined, kind: quickThread ? 'thread' : 'task' }); setQuick('') }}>
          <input className="field" placeholder={quickThread ? 'Nouveau fil continu…' : 'Nouvelle tâche…'} value={quick} onChange={(e) => setQuick(e.target.value)} />
          <button type="button" onClick={() => setQuickThread((v) => !v)} className={`shrink-0 rounded-xl px-3 text-[13px] font-semibold ${quickThread ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`} aria-pressed={quickThread}>Fil</button>
        </form>
        <div className="space-y-2">
          {active.length === 0 && <Empty>Aucune tâche en cours.</Empty>}
          {active.map((t) => (
            <TaskCard key={t.id} task={t} now={now} onOpen={() => a.open(t)} onComplete={() => a.complete(t)} onSnooze={() => a.setSnoozing(t)} onLevel={(ax, l) => a.level(t, ax, l)} />
          ))}
          {done.length > 0 && <button className="px-1 text-[14px] text-accent" onClick={() => setShowDone((v) => !v)}>{showDone ? 'Masquer' : 'Voir'} les tâches faites ({done.length})</button>}
          {showDone && done.map((t) => (
            <button key={t.id} onClick={() => a.open(t)} className="card block w-full px-4 py-3 text-left text-[15px] text-ink-3 line-through">{t.title}</button>
          ))}
          {attachLink('task', '＋ Rattacher une tâche existante')}
        </div>

        <SectionTitle count={notes.length} right={<Button variant="ghost" className="-my-3 !px-2" onClick={() => push({ kind: 'note', projectId: id })}>＋ Note</Button>}>Notes</SectionTitle>
        <div className="space-y-2">
          {notes.length === 0 && <Empty>Pas encore de note dans ce projet.</Empty>}
          {notes.map((n) => (
            <button key={n.id} onClick={() => push({ kind: 'note', id: n.id })} className="card block w-full px-4 py-3 text-left">
              <div className="flex items-center gap-1.5"><span className="min-w-0 truncate text-[16px] font-semibold">{n.title || firstLine(n.body) || 'Sans titre'}</span>{noteHasMore(n) && <MoreHint />}</div>
              <div className="text-[12.5px] text-ink-3">{ago(n.updatedAt)}</div>
            </button>
          ))}
          {attachLink('note', '＋ Rattacher une note existante')}
        </div>
        <Related type="project" id={id} />

        <SectionTitle count={lists.length} right={<Button variant="ghost" className="-my-3 !px-2" onClick={async () => { const n = window.prompt('Nom de la liste'); if (n?.trim()) push({ kind: 'list', id: await createList(n, id) }) }}>＋ Liste</Button>}>Listes</SectionTitle>
        <div className="space-y-2">
          {lists.map((l) => (
            <button key={l.id} onClick={() => push({ kind: 'list', id: l.id })} className="card flex w-full items-center px-4 py-3 text-left">
              <span className="flex-1 text-[16px]">{l.name}</span><IconChevron className="text-ink-3" />
            </button>
          ))}
          {attachLink('list', '＋ Rattacher une liste existante')}
        </div>

        <div className="pt-8">
          <Button variant="ghost" className="w-full !text-[#ff3b30]" onClick={async () => { const undo = await deleteProject(id); pop(); toast.show('Projet supprimé · ses tâches et notes sont gardées', { undo }) }}>Supprimer le projet</Button>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={a.snooze} />
      <CoverSheet project={project} open={coverOpen} onClose={() => setCoverOpen(false)} />
      <AttachSheet projectId={id} kind={attach} onClose={() => setAttach(null)} />
    </>
  )
}

/** « Commence dans 12 jours », « Jour 40 sur 120 », « Fini depuis 3 jours ». */
function timeSpan(p: Project, now: Date): string | undefined {
  const start = p.startDate ? new Date(p.startDate) : undefined
  const end = p.targetDate ? new Date(p.targetDate) : undefined
  if (start && now < start) { const d = differenceInCalendarDays(start, now); return d === 0 ? 'Commence aujourd’hui' : `Commence dans ${d} jour${d > 1 ? 's' : ''}` }
  if (end && now > end) { const d = differenceInCalendarDays(now, end); return d === 0 ? 'Se termine aujourd’hui' : `Date de fin passée depuis ${d} jour${d > 1 ? 's' : ''}` }
  if (start && end) return `Jour ${differenceInCalendarDays(now, start) + 1} sur ${differenceInCalendarDays(end, start) + 1}`
  if (end) { const d = differenceInCalendarDays(end, now); return d === 0 ? 'Se termine aujourd’hui' : `Encore ${d} jour${d > 1 ? 's' : ''}` }
  return undefined
}
