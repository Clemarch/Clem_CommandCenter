import { useState } from 'react'
import { format, differenceInCalendarDays } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Project, ProjectStage } from '../../db/types'
import { Button, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { addProjectStage, deleteProjectStage, updateProjectStage } from '../../domain/actions'
import { fromLocalInput } from '../../lib/format'

const day = (iso?: string) => (iso ? format(new Date(iso), 'd MMM', { locale: fr }) : '…')
const toInput = (iso?: string) => (iso ? format(new Date(iso), 'yyyy-MM-dd') : '')
const fromInput = (v: string) => (v ? fromLocalInput(`${v}T09:00`) : undefined)
const COLORS = ['#007aff', '#34c759', '#ff9500', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00']

export function currentStage(p: Project, now: Date): ProjectStage | undefined {
  return p.stages?.find((s) => s.start && new Date(s.start) <= now && (!s.end || now <= new Date(new Date(s.end).getTime() + 86_400_000)))
}

/** Frise du projet : chaque étape à sa place entre le début et la fin, avec un repère « aujourd'hui ». */
function Timeline({ p, now }: { p: Project; now: Date }) {
  const stages = (p.stages ?? []).filter((s) => s.start)
  if (stages.length === 0) return null
  const t0 = new Date(p.startDate ?? stages[0].start!).getTime()
  const ends = stages.map((s) => new Date(s.end ?? s.start!).getTime() + 86_400_000)
  const t1 = Math.max(p.targetDate ? new Date(p.targetDate).getTime() + 86_400_000 : 0, ...ends)
  const span = Math.max(1, t1 - t0)
  const pos = (t: number) => `${Math.min(100, Math.max(0, ((t - t0) / span) * 100))}%`
  const nowIn = now.getTime() >= t0 && now.getTime() <= t1
  return (
    <div className="relative mt-1 mb-5 h-7 overflow-visible rounded-lg bg-bg-3" aria-label="Frise du projet">
      {stages.map((s, i) => {
        const a = new Date(s.start!).getTime()
        const b = new Date(s.end ?? s.start!).getTime() + 86_400_000
        return (
          <div key={s.id} className="absolute top-0 h-7 overflow-hidden rounded-md px-1.5 text-[11px] leading-7 font-semibold text-white" style={{ left: pos(a), width: `calc(${pos(b)} - ${pos(a)})`, background: COLORS[i % COLORS.length] }}>{s.name}</div>
        )
      })}
      {nowIn && <div className="absolute -top-1 h-9 w-0.5 rounded bg-ink-1" style={{ left: pos(now.getTime()) }} />}
      <div className="num absolute top-8 left-0 text-[11px] text-ink-3">{day(new Date(t0).toISOString())}</div>
      <div className="num absolute top-8 right-0 text-[11px] text-ink-3">{day(new Date(t1 - 86_400_000).toISOString())}</div>
    </div>
  )
}

export function StagesSection({ project, now }: { project: Project; now: Date }) {
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [edit, setEdit] = useState<ProjectStage | null>(null)
  const stages = project.stages ?? []
  const cur = currentStage(project, now)
  const editing = edit ? stages.find((s) => s.id === edit.id) ?? edit : null

  return (
    <>
      <SectionTitle count={stages.length} right={<Button variant="ghost" className="-my-3 !px-2" onClick={() => { setAdding(true); setName('') }}>＋ Étape</Button>}>Étapes</SectionTitle>
      {stages.length === 0 && !adding && <p className="px-1 text-[13.5px] text-ink-3">Découpe le projet en phases datées : les pays d’un voyage, les étapes d’un déménagement. Une tâche peut ensuite appartenir à une étape.</p>}
      {adding && (
        <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const last = stages.at(-1); const id = await addProjectStage(project.id, { name, start: last?.end ?? project.startDate }); setAdding(false); setEdit({ id, name }) }}>
          <input autoFocus className="field" placeholder="Ex. Thaïlande" value={name} onChange={(e) => setName(e.target.value)} />
          <Button variant="primary" type="submit">Ajouter</Button>
        </form>
      )}
      {stages.length > 0 && (
        <div className="card p-4">
          <Timeline p={project} now={now} />
          {cur && <p className="mb-2 text-[13.5px]"><span className="font-semibold">En cours : {cur.name}</span>{cur.end && <span className="num text-ink-3"> · jour {differenceInCalendarDays(now, new Date(cur.start!)) + 1} sur {differenceInCalendarDays(new Date(cur.end), new Date(cur.start!)) + 1}</span>}</p>}
          <ul className="divide-y divide-line">
            {stages.map((s, i) => (
              <li key={s.id}>
                <button className="flex w-full items-center gap-3 py-2.5 text-left" onClick={() => setEdit(s)}>
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                  <span className="flex-1 text-[15.5px]">{s.name}</span>
                  <span className="num text-[13px] text-ink-3">{s.start || s.end ? `${day(s.start)} → ${day(s.end)}` : 'sans dates'}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Sheet open={!!editing} onClose={() => setEdit(null)} title="Étape">
        {editing && (
          <div className="space-y-3 pb-2">
            <input className="field" defaultValue={editing.name} onBlur={(e) => e.target.value.trim() && updateProjectStage(project.id, editing.id, { name: e.target.value.trim() })} />
            <label className="flex items-center justify-between gap-3"><span className="text-[14px] text-ink-2">Début</span><input type="date" className="field num !w-auto" value={toInput(editing.start)} onChange={(e) => updateProjectStage(project.id, editing.id, { start: fromInput(e.target.value) })} /></label>
            <label className="flex items-center justify-between gap-3"><span className="text-[14px] text-ink-2">Fin</span><input type="date" className="field num !w-auto" value={toInput(editing.end)} onChange={(e) => updateProjectStage(project.id, editing.id, { end: fromInput(e.target.value) })} /></label>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <Button variant="ghost" className="!text-[#ff3b30]" onClick={async () => { const undo = await deleteProjectStage(project.id, editing.id); setEdit(null); toast.show('Étape supprimée · ses tâches restent dans le projet', { undo }) }}>Supprimer</Button>
              <Button variant="primary" onClick={() => setEdit(null)}>OK</Button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  )
}
