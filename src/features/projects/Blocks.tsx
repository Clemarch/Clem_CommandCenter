/** Les blocs sous le haut de page (V0.53) : chacun n'apparaît que s'il a quelque chose à montrer. */
import { useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { ProjectBlock, ProjectLook } from '../../db/types'
import { dueLine, doable, nextUseful, missing, openThreads, progress, READY_MAX, rhythm, stepsOf, waitingTasks, type Step } from '../../domain/projectPage'
import { createNotebook, filledRubrics, joinable, sectionText } from '../../domain/notes/notebook'
import { waitingLabel } from '../../domain/waiting'
import { noteTitle } from '../../domain/notes/organize'
import { ago } from '../../lib/format'
import { IconList, IconNote } from '../../ui/icons'
import { RichText } from '../../ui/RichText'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { TaskCard } from '../cockpit/TaskCard'
import { useStay } from '../cockpit/useStay'
import { setTaskLevel } from '../../domain/actions'
import { Block, BlockLink, Btn, Card, Row, TaskRow, type PartProps } from './parts'
import { DocBadge } from '../docs/DocParts'
import { PdfThumb } from './PdfThumb'
import { StagesSection } from './Stages'
import { tint } from './scenes'

export function BlockView({ b, look, ...p }: PartProps & { b: ProjectBlock; look: ProjectLook }): ReactNode {
  switch (b) {
    case 'stages': return <StagesBlock {...p} />
    case 'todo': return <TodoBlock {...p} look={look} />
    case 'waiting': return <WaitingBlock {...p} />
    case 'rhythm': return <RhythmBlock {...p} />
    case 'threads': return <ThreadsBlock {...p} look={look} />
    case 'book': return <BookBlock {...p} />
    case 'lists': return <ListsBlock {...p} />
    case 'docs': return <DocsBlock {...p} />
    case 'notes': return <NotesBlock {...p} />
  }
}

/** Bande des étapes : passées, en cours, à venir. Au-delà de 4, on montre celles autour de l'étape en cours. */
export function StepStrip({ steps }: { steps: Step[] }) {
  const cur = Math.max(0, steps.findIndex((s) => s.state === 'now'))
  const from = Math.max(0, Math.min(cur - 1, steps.length - 4))
  return (
    <ol className="flex gap-1.5 pt-0.5" aria-label="Étapes">
      {steps.slice(from, from + 4).map((s) => (
        <li key={s.id} className="min-w-0 flex-1" aria-current={s.state === 'now' ? 'step' : undefined}>
          <span className="block h-2 rounded-full" style={{ background: s.state === 'next' ? 'var(--c-bg-3)' : 'var(--pj)', ...(s.state === 'now' ? { outline: '2px solid var(--pj)', outlineOffset: 2 } : {}) }} />
          <span className={`mt-1.5 line-clamp-2 text-[13px] leading-tight ${s.state === 'now' ? 'font-bold' : 'pj-sub'}`}>{s.name}</span>
        </li>
      ))}
    </ol>
  )
}

function StagesBlock({ d, now, act }: PartProps) {
  const [edit, setEdit] = useState(false)
  if (edit) return <div className="-mt-7"><StagesSection project={d.project} now={now} /><BlockLink onClick={() => setEdit(false)}>Terminé</BlockLink></div>
  const own = !!d.project.stages?.length
  return (
    <Block title={d.trip ? 'Le trajet' : 'Étapes'} right={<BlockLink onClick={() => (own ? setEdit(true) : d.trip?.pdfId ? act.readPdf(d.trip.pdfId, d.trip.title) : setEdit(true))}>{own ? 'Modifier' : d.trip?.pdfId ? 'Itinéraire' : 'Modifier'}</BlockLink>}>
      <Card className="py-4"><StepStrip steps={stepsOf(d, now)} /></Card>
    </Block>
  )
}

function TodoBlock({ d, now, act, look }: PartProps & { look: ProjectLook }) {
  const [all, setAll] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false)
  const [stage, setStage] = useState<string | null>(null)
  const { done, total } = progress(d)
  const first = look === 'build' ? nextUseful(d, now) : undefined
  const shown = look === 'ready' ? new Set(missing(d).slice(0, READY_MAX).map((t) => t.id)) : new Set(first ? [first.id] : [])
  const rest = doable(d).filter((t) => !shown.has(t.id))
  const stages = d.project.stages ?? []
  const stay = useStay()
  const byId = new Map(d.tasks.map((t) => [t.id, t]))
  const full = doable({ ...d, tasks: d.tasks.map(stay.place) }).map((t) => byId.get(t.id)!).filter((t) => !stage || (stage === 'none' ? !stages.some((s) => s.id === t.stageId) : t.stageId === stage))
  const finished = d.tasks.filter((t) => t.kind === 'task' && t.status === 'done').sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
  return (
    <Block title={!rest.length && !all ? 'Déjà fait' : look === 'build' || look === 'ready' ? 'À faire ensuite' : 'À faire'} right={rest.length > 4 || all ? <BlockLink onClick={() => setAll((v) => !v)}>{all ? 'Réduire' : `Tout voir (${doable(d).length})`}</BlockLink> : total > 1 && <span className="num pj-sub text-[14px]">{done} sur {total} faites</span>}>
      {all ? (
        <div className="space-y-2">
          {stages.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {[{ id: null, name: 'Toutes' }, ...stages, { id: 'none', name: 'Sans étape' }].map((s) => <button key={s.id ?? 'all'} type="button" aria-pressed={stage === s.id} onClick={() => setStage(s.id)} className="min-h-[36px] shrink-0 rounded-full px-3 text-[13.5px]" style={stage === s.id ? { background: 'var(--pj)', color: 'var(--pj-ink)' } : { background: 'var(--c-bg-3)' }}>{s.name}</button>)}
            </div>
          )}
          {full.length === 0 && <p className="pj-sub px-1 text-[14px]">Rien ici.</p>}
          {full.map((t) => <TaskCard key={t.id} task={t} now={now} onOpen={() => act.open(t)} onComplete={() => act.complete(t)} onSnooze={() => act.snooze(t)} onLevel={(ax, l) => { stay.hold(t); void setTaskLevel(t.id, ax, l) }} />)}
        </div>
      ) : rest.length > 0 ? <Card className="py-1">{rest.slice(0, 4).map((t) => <TaskRow key={t.id} t={t} sub={dueLine(t, now)} act={act} />)}</Card> : null}
      {finished.length > 0 && <div className={rest.length || all ? 'mt-1.5 px-1' : '-mt-1.5'}><BlockLink onClick={() => setDoneOpen((v) => !v)}>{doneOpen ? 'Masquer ce qui est fait' : `Voir ce qui est fait (${finished.length})`}</BlockLink></div>}
      {doneOpen && <Card className="mt-1.5 py-1">{finished.map((t) => <TaskRow key={t.id} t={t} act={act} />)}</Card>}
    </Block>
  )
}

function WaitingBlock({ d, now, act }: PartProps) {
  return (
    <Block title="En attente">
      <Card className="py-1">
        {waitingTasks(d).map((t) => (
          <div key={t.id} className="border-b border-line pb-3 last:border-0 [&>button]:border-0">
            <Row title={t.title} sub={t.waitingOn ? waitingLabel(t.waitingOn, now) : undefined} onClick={() => act.open(t)} />
            <div className="mt-1 flex gap-2">{t.waitingOn && <Btn kind="soft" onClick={() => act.nudge(t)}>Relancer</Btn>}<Btn kind="soft" onClick={() => act.settled(t)}>C’est réglé</Btn></div>
          </div>
        ))}
      </Card>
    </Block>
  )
}

function RhythmBlock({ d, now }: PartProps) {
  const w = rhythm(d, now)
  const n = w.reduce((a, b) => a + b, 0)
  const max = Math.max(1, ...w)
  return (
    <Block title="Ton rythme">
      <Card className="py-4">
        <div role="img" aria-label={`Séances par semaine : ${w.join(', ')}`} className="flex h-[84px] items-end gap-2">{w.map((x, i) => <span key={i} className="flex-1 rounded-md" style={{ height: x ? `${Math.max(12, (x / max) * 100)}%` : 4, background: x ? 'var(--pj)' : 'var(--c-bg-3)' }} />)}</div>
        <p className="pj-sub mt-3 text-[14px]">{n ? `${n} séance${n > 1 ? 's' : ''} en ${w.length} semaines.` : `Pas de séance ces ${w.length} dernières semaines.`} Une pause ne casse rien.</p>
      </Card>
    </Block>
  )
}

function ThreadsBlock({ d, act, look }: PartProps & { look: ProjectLook }) {
  const list = openThreads(d).slice(look === 'thread' ? 1 : 0)
  return <Block title={look === 'thread' ? 'Autres fils' : 'Fils continus'}><Card className="py-1">{list.map((t) => <Row key={t.id} title={t.title} sub={t.lastSessionAt ? `Dernière séance ${ago(t.lastSessionAt)}` : undefined} onClick={() => act.open(t)} />)}</Card></Block>
}

function BookBlock({ d, act }: PartProps) {
  const book = d.notes.find((n) => n.notebook)
  const [open, setOpen] = useState<string | null>(null)
  if (!book) return null
  const rubrics = filledRubrics(book.body)
  const text = open ? sectionText(book.body, open) : null
  return (
    <Block title="À portée de main" right={<BlockLink onClick={() => act.push({ kind: 'note', id: book.id })}>Carnet</BlockLink>}>
      {rubrics.length === 0 ? <Card className="py-1"><Row title="Ton carnet est prêt" sub="Les notes du projet s’y rangent par rubrique" onClick={() => act.push({ kind: 'note', id: book.id })} /></Card> : (
        <div className="grid grid-cols-2 gap-2.5">
          {rubrics.map((r) => (
            <button key={r.title} type="button" onClick={() => setOpen(r.title)} className="card flex flex-col gap-2 p-3.5 text-left active:opacity-70">
              <span className="flex w-full items-center justify-between"><RubricIcon k={r.key} /><span className="num text-[20px] leading-none font-bold">{r.count}</span></span>
              <span className="text-[14px] leading-tight font-semibold">{r.label}</span>
            </button>
          ))}
        </div>
      )}
      <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.replace(/^[^\p{L}\p{N}]+/u, '')}>
        <div className="pj pb-2" style={tint(d.project, !!d.trip)}>
          {text && <RichText text={text} />}
          <div className="mt-4 flex"><Btn onClick={() => act.push({ kind: 'note', id: book.id })}>Ouvrir le carnet</Btn></div>
        </div>
      </Sheet>
    </Block>
  )
}

const RUBRIC_PATH: Record<string, string> = {
  route: 'M6 20a2 2 0 100-4 2 2 0 000 4zM18 8a2 2 0 100-4 2 2 0 000 4zM8 18h6a3.500 3.500 0 000-7h-4a3.500 3.500 0 010-7h6',
  sleep: 'M3 18V6M3 14h18v4M21 14v-2a3 3 0 00-3-3h-7v5', eat: 'M4 11h16a8 8 0 01-16 0zM9 7c0-2 2-2 2-4M14 7c0-2 2-2 2-4',
  see: 'M12 21s7-6.500 7-11a7 7 0 10-14 0c0 4.500 7 11 7 11zM12 12.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z', move: 'M6 6a3 3 0 013-3h6a3 3 0 013 3v8a3 3 0 01-3 3H9a3 3 0 01-3-3zM6 11h12M8 21l2-4M16 21l-2-4',
  book: 'M4 8a2 2 0 012-2h12a2 2 0 012 2v2a2 2 0 000 4v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2a2 2 0 000-4zM14 6v12', tips: 'M9 18h6M10 21h4M8 14a6 6 0 118 0c-1 1-1 2-1 4H9c0-2 0-3-1-4z',
  buy: 'M5 8h14l-1 12H6zM9 8a3 3 0 016 0', people: 'M9 11a3.500 3.500 0 100-7 3.500 3.500 0 000 7zM3 20a6 6 0 0112 0M16 4.500a3.500 3.500 0 010 6M18 20a6 6 0 00-2-4.500', read: 'M4 5h6a2 2 0 012 2v13a2 2 0 00-2-2H4zM20 5h-6a2 2 0 00-2 2v13a2 2 0 012-2h6z',
}
const RubricIcon = ({ k }: { k: string }) => <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--pj)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={RUBRIC_PATH[k] ?? 'M6 3h9l4 4v14H6zM9 13h7M9 17h5'} /></svg>

function ListsBlock({ d, act }: PartProps) {
  return (
    <Block title={d.lists.length > 1 ? 'Listes' : 'Liste'}>
      <Card className="py-1">
        {d.lists.map((l) => {
          const items = d.items.filter((i) => i.listId === l.id)
          const done = items.filter((i) => i.done).length
          return <Row key={l.id} icon={<IconList width={20} height={20} />} title={l.name} sub={!items.length ? 'Vide' : done ? `${done} sur ${items.length} cochés` : `${items.length} élément${items.length > 1 ? 's' : ''}`} onClick={() => act.push({ kind: 'list', id: l.id })} />
        })}
      </Card>
    </Block>
  )
}

function DocsBlock({ d, act }: PartProps) {
  const [all, setAll] = useState(false)
  return (
    <Block title="Documents" right={d.docs.length > 3 && <BlockLink onClick={() => setAll((v) => !v)}>{all ? 'Réduire' : `Tout voir (${d.docs.length})`}</BlockLink>}>
      <div className="grid grid-cols-3 items-start gap-2.5">
        {(all ? d.docs : d.docs.slice(0, 3)).map((x) => (
          <button key={x.id} type="button" onClick={() => act.push({ kind: 'doc', id: x.id })} className="min-w-0 text-left active:opacity-70">
            <PdfThumb id={x.id} />
            <span className="mt-1.5 line-clamp-2 text-[13px] leading-tight font-semibold [overflow-wrap:anywhere]">{x.title}</span>
            {x.line && <span className="pj-sub num block text-[13px] leading-tight">{x.line}</span>}
            {x.badge && <span className="mt-1 flex"><DocBadge badge={x.badge} /></span>}
          </button>
        ))}
      </div>
    </Block>
  )
}

function NotesBlock({ d, act }: PartProps) {
  const [all, setAll] = useState(false)
  const toast = useToast()
  const notes = d.notes.filter((n) => !n.notebook)
  const hasBook = d.notes.some((n) => n.notebook)
  const ready = useLiveQuery(async () => (hasBook ? 0 : (await joinable(d.project.id)).length), [d.project.id, hasBook, notes.length], 0)
  const gather = async () => { const r = await createNotebook(d.project.id); toast.show(r.message, { undo: r.undo }) }
  return (
    <Block title="Notes" right={<BlockLink onClick={() => act.push({ kind: 'note', projectId: d.project.id })}>＋ Note</BlockLink>}>
      <Card className="py-1">{(all ? notes : notes.slice(0, 3)).map((n) => <Row key={n.id} icon={<IconNote width={20} height={20} />} title={noteTitle(n)} sub={ago(n.updatedAt)} onClick={() => act.push({ kind: 'note', id: n.id })} />)}</Card>
      <div className="mt-1.5 flex justify-between px-1">
        {notes.length > 3 ? <BlockLink onClick={() => setAll((v) => !v)}>{all ? 'Réduire' : `Tout voir (${notes.length})`}</BlockLink> : <span />}
        {ready >= 3 && <BlockLink onClick={() => void gather()}>Réunir en carnet</BlockLink>}
      </div>
    </Block>
  )
}
