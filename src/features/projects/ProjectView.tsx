/**
 * Page projet vivante (V0.53) : ce qui compte maintenant en haut, les blocs utiles dessous, les réglages derrière « ··· ».
 * La présentation suit le contenu (voir projectPage.ts). Elle est fixée à l'ouverture : rien ne bouge pendant la lecture.
 */
import { DOC_ACCEPT } from '../docs/accept'
import { useRef, useState } from 'react'
import { format } from 'date-fns'
import type { ProjectLook, Task } from '../../db/types'
import { useNav } from '../../app/nav'
import { useNow } from '../../app/lifecycle'
import { createList, deleteProject, updateProject, updateTask } from '../../domain/actions'
import { abroadSoon, blocksOf, emptyAdds, lookName, lookOf, type AddKind, type PageData } from '../../domain/projectPage'
import { situationOf } from '../../domain/situation'
import { afterNudge, nudgeMessage } from '../../domain/waiting'
import { Header } from '../../ui/primitives'
import { PdfViewer } from '../../ui/PdfViewer'
import { Related } from '../../ui/Related'
import { useToast } from '../../ui/Toast'
import { SnoozeSheet } from '../cockpit/SnoozeSheet'
import { useTaskActions } from '../cockpit/useTaskActions'
import { openFocus } from '../focus/Focus'
import { openJarvis } from '../jarvis/JarvisChat'
import { AddBar } from './AddBar'
import { AttachSheet, type AttachKind } from './AttachSheet'
import { BlockView } from './Blocks'
import { CoverSheet } from './CoverSheet'
import { Hero } from './Heroes'
import { LookSheet } from './LookSheet'
import { ProjectHeader } from './ProjectHeader'
import { ProjectReview } from './ProjectReview'
import { SettingsSheet } from './SettingsSheet'
import { StagesSection } from './Stages'
import { tint } from './scenes'
import { useCountryProjects, useProjectData } from './useProjectData'
import { ElsewhereBlocks } from './ElsewhereBlock'
import type { PageActions } from './parts'

const ADD_LABEL: Record<AddKind, string> = { task: 'Tâche', stage: 'Étapes', note: 'Note', list: 'Liste', doc: 'Document', date: 'Dates' }

export function ProjectView({ id }: { id: string }) {
  const { pop } = useNav()
  const d = useProjectData(id)
  if (d === undefined) return <div className="h-[250px] bg-bg-3" aria-busy="true" />
  if (!d) return <Header title="Projet introuvable" onBack={pop} />
  return <Page key={id} d={d} />
}

type Panel = 'settings' | 'look' | 'cover' | null

function Page({ d }: { d: PageData }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const now = useNow()
  const a = useTaskActions()
  const p = d.project
  const [panel, setPanel] = useState<Panel>(null)
  const [attach, setAttach] = useState<AttachKind | null>(null)
  const [stages, setStages] = useState(false)
  const [pdf, setPdf] = useState<{ id: string; title: string } | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)

  // La présentation ne change que si l'état ou les dates du projet changent, jamais parce qu'une tâche vient d'être cochée
  const key = [p.look, p.status, p.startDate, p.targetDate, d.trip?.importedAt].join('|')
  const held = useRef<{ key: string; look: ProjectLook } | null>(null)
  if (held.current?.key !== key) held.current = { key, look: lookOf(d, now) }
  const look = held.current.look
  const blocks = blocksOf(d, look, now)
  const has = useCountryProjects()
  const urgent = abroadSoon(d, now)
  const situation = situationOf(p, { tasks: d.tasks, notes: d.notes, events: d.events }, now)

  const writeHere = () => { field.current?.scrollIntoView({ block: 'center' }); field.current?.focus() }
  const nudge = async (t: Task) => {
    if (!t.waitingOn) return
    const msg = nudgeMessage({ title: t.title, waitingOn: t.waitingOn }, now)
    try {
      if (navigator.share) await navigator.share({ text: msg })
      else await navigator.clipboard.writeText(msg)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast.show('Message impossible à partager ici')
      return
    }
    toast.show(typeof navigator.share === 'function' ? 'Relance envoyée : je te la rappelle dans 3 jours' : 'Message copié : je te rappelle dans 3 jours', { undo: await updateTask(t.id, afterNudge(t, now)) })
  }
  const act: PageActions = {
    push, nudge, writeHere,
    open: a.open,
    complete: (t) => void a.complete(t),
    settled: (t) => void a.complete(t),
    snooze: a.setSnoozing,
    place: async (t, at) => { const undo = await updateTask(t.id, { dueAt: at.toISOString(), timed: true }); toast.show(`Calée à ${format(at, "H' h 'mm").replace(/ 00$/, '')}`, { undo }) },
    focus: (t) => openFocus({ taskId: t.id, title: t.title }),
    readPdf: (x, title) => setPdf({ id: x, title }),
    settings: () => setPanel('settings'),
    jarvis: (prefill) => openJarvis({ page: { type: 'project', id: p.id }, keyboard: true, ...(prefill ? { prefill } : {}) }),
    start: async () => { const before = p.status; await updateProject(p.id, { status: 'active' }); toast.show(`${p.name} est lancé`, { undo: () => updateProject(p.id, { status: before }) }) },
  }
  const elsewhere = <ElsewhereBlocks d={d} now={now} act={act} has={has} />

  const add = async (k: AddKind) => {
    if (k === 'stage') setStages(true)
    else if (k === 'note') push({ kind: 'note', projectId: p.id })
    else if (k === 'doc') file.current?.click()
    else if (k === 'date') setPanel('settings')
    else if (k === 'task') writeHere()
    else { const n = window.prompt('Nom de la liste'); if (n?.trim()) push({ kind: 'list', id: await createList(n, p.id) }) }
  }
  const addPdf = async (f?: File) => {
    if (!f) return
    try {
      const [{ importDocPdf, isImageFile }, { fileText, mimeOf }, { trackLocal }] = await Promise.all([import('../../domain/docPdf'), import('../../lib/fileText'), import('../../domain/intake')])
      const r = await trackLocal(f.name, async () => (isImageFile(f, f.name)
        ? (await import('../../domain/jarvis/docCommands')).addPdf(f, f.name, new Date(), undefined, p.id)
        : importDocPdf(new Blob([f], { type: mimeOf(f.type, f.name) }), f.name, await fileText(f, f.name).catch(() => ''), { projectId: p.id })))
      toast.show('Document ajouté au projet', { undo: r.undo })
    } catch (e) { toast.show(e instanceof Error ? e.message : 'PDF illisible') } finally { if (file.current) file.current.value = '' }
  }
  const remove = async () => { const undo = await deleteProject(p.id); pop(); toast.show('Projet supprimé · ses tâches et notes sont gardées', { undo }) }

  return (
    <div className="pj" style={tint(p, !!d.trip)}>
      <ProjectHeader d={d} look={look} now={now} onBack={pop} onMore={() => setPanel('settings')} />
      <div className="relative -mt-5 space-y-6 px-4">
        <Hero look={look} d={d} now={now} act={act} />
        {situation.ended && <ProjectReview project={p} done={situation.progress.done} total={situation.progress.total} notes={d.notes.length} suggestEnd={situation.suggestEnd} now={now} />}
        {p.description.trim() && <p className="px-1 text-[15px] leading-relaxed whitespace-pre-wrap">{p.description}</p>}
        {urgent && elsewhere}
        {blocks.map((b) => <BlockView key={b} b={b} look={look} d={d} now={now} act={act} />)}
        {!urgent && elsewhere}
        {stages && <div className="!-mt-1"><StagesSection project={p} now={now} /><button type="button" className="tap px-1 text-[14px] font-semibold" style={{ color: 'var(--pj)' }} onClick={() => setStages(false)}>Terminé</button></div>}
        <div className="space-y-3">
          <AddBar projectId={p.id} name={p.name} lists={d.lists} field={field} onMic={() => openJarvis({ page: { type: 'project', id: p.id }, listen: true })} />
          <div className="flex flex-wrap gap-2">
            {emptyAdds(d).map((k) => <button key={k} type="button" onClick={() => void add(k)} className="min-h-[44px] rounded-full border border-dashed border-ink-3 px-3.5 text-[14px] active:opacity-60">+ {ADD_LABEL[k]}</button>)}
          </div>
        </div>
        <Related type="project" id={p.id} own={new Set([...d.tasks, ...d.notes, ...d.lists, ...(d.elsewhere ?? []).flatMap((x) => [...x.tasks, ...x.notes, ...x.lists])].map((x) => x.id))} />
      </div>

      <input ref={file} type="file" accept={DOC_ACCEPT} className="hidden" aria-label="Choisir un document" onChange={(e) => void addPdf(e.target.files?.[0])} />
      {pdf && <PdfViewer attachmentId={pdf.id} title={pdf.title} onClose={() => setPdf(null)} />}
      <SettingsSheet project={p} look={p.look ? lookName(p.look) : `Automatique (${lookName(look)})`} open={panel === 'settings'} onClose={() => setPanel(null)} onLook={() => setPanel('look')} onCover={() => setPanel('cover')}
        onAttach={(k) => { setPanel(null); setAttach(k) }} onStages={() => { setPanel(null); setStages(true) }} onDelete={() => void remove()} />
      {panel === 'look' && <LookSheet d={d} now={now} shown={look} open onClose={() => setPanel(null)} />}
      <CoverSheet project={p} open={panel === 'cover'} onClose={() => setPanel(null)} />
      <AttachSheet projectId={p.id} kind={attach} onClose={() => setAttach(null)} />
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={a.snooze} />
    </div>
  )
}
