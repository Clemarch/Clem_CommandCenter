import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Recurrence, Task } from '../../db/types'
import { Header, FlagChip, Button, SectionTitle } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { deleteTask, reviveTask, setTaskStatus, toggleTaskFlag, updateTask } from '../../domain/actions'
import { nudgeProfile, quadrant } from '../../domain/rules/matrix'
import { describeRecurrence } from '../../domain/rules/recurrence'
import { fromLocalInput, toLocalInput } from '../../lib/format'
import { AttachmentView } from '../../ui/Attachment'
import { SnoozeSheet } from './SnoozeSheet'
import { RelatedNotes } from '../../ui/RelatedNotes'
import { LinksIn } from '../../ui/Links'
import { useTaskActions } from './useTaskActions'

type RecMode = 'none' | 'fixed' | 'afterCompletion'

function DateField({ label, value, onChange, hint }: { label: string; value?: string; onChange: (v?: string) => void; hint?: string }) {
  return (
    <label className="block">
      <span className="text-[13px] text-ink-2">{label}</span>
      <div className="mt-1 flex gap-2">
        <input type="datetime-local" className="field num" value={toLocalInput(value)} onChange={(e) => onChange(fromLocalInput(e.target.value))} />
        {value && <Button variant="ghost" onClick={() => onChange(undefined)} aria-label={`Effacer ${label}`}>✕</Button>}
      </div>
      {hint && <span className="mt-1 block text-[12px] text-ink-3">{hint}</span>}
    </label>
  )
}

export function TaskEditor({ id }: { id: string }) {
  const { pop } = useNav()
  const toast = useToast()
  const a = useTaskActions()
  const task = useLiveQuery(() => db.tasks.get(id), [id])
  const history = useLiveQuery(async () => {
    const t = await db.tasks.get(id)
    if (!t?.seriesId) return []
    return (await db.tasks.where('seriesId').equals(t.seriesId).filter((x) => x.status === 'done').toArray())
      .sort((x, y) => (y.completedAt ?? '').localeCompare(x.completedAt ?? ''))
  }, [id], [] as Task[])
  const resolutions = useLiveQuery(() => db.resolutions.orderBy('order').filter((r) => !r.autoTrack && !r.deletedAt).toArray(), [], [])
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState('')

  useEffect(() => {
    if (task) { setTitle(task.title); setDetails(task.details ?? '') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id])

  if (!task) return <Header title="Tâche introuvable" onBack={pop} />

  const save = (patch: Partial<Task>) => updateTask(id, patch)
  const recMode: RecMode = task.recurrence?.mode ?? 'none'
  const setRec = (mode: RecMode, every = task.recurrence?.every ?? 1, unit = task.recurrence?.unit ?? 'week') => {
    if (mode === 'none') return save({ recurrence: undefined })
    const rec: Recurrence = mode === 'fixed'
      ? { mode, every: Math.max(1, every), unit: unit as 'day' | 'week' | 'month' }
      : { mode, every: Math.max(1, every), unit: unit === 'month' ? 'week' : unit }
    return save({ recurrence: rec })
  }
  const profile = nudgeProfile(quadrant(task))
  const unitOptions = recMode === 'fixed' ? [['day', 'jour(s)'], ['week', 'semaine(s)'], ['month', 'mois']] : [['day', 'jour(s)'], ['week', 'semaine(s)']]

  return (
    <>
      <Header kicker={task.status === 'done' ? 'Faite' : task.status === 'drift' ? 'À la dérive' : task.status === 'ghost' ? 'Fantôme' : 'Tâche'} title="" onBack={pop} />
      <div className="space-y-4 px-4">
        <textarea
          className="w-full resize-none bg-transparent text-[24px] leading-tight font-semibold outline-none"
          rows={2}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== task.title && save({ title: title.trim() })}
        />
        <div className="flex items-center gap-2">
          <FlagChip kind="imp" on={task.important} onClick={() => toggleTaskFlag(id, 'important')} />
          <FlagChip kind="urg" on={task.urgent} onClick={() => toggleTaskFlag(id, 'urgent')} />
          <span className="ml-1 text-[12.5px] text-ink-3">{profile.label}</span>
        </div>
        <p className="text-[12px] text-ink-3">
          Important = deadline obligatoire ou conséquence forte. Urgent = fenêtre de temps.
          {task.importantSource === 'rule' && task.important && ' (Important pré-coché par la deadline.)'}
        </p>

        <textarea className="field min-h-24" placeholder="Détails, lien, contexte…" value={details} onChange={(e) => setDetails(e.target.value)} onBlur={() => details !== (task.details ?? '') && save({ details: details || undefined })} />

        <LinksIn text={task.details} />
        {task.attachmentIds?.map((aid) => <AttachmentView key={aid} id={aid} />)}

        <label className="flex items-center gap-3">
          <span className="shrink-0 text-[13px] text-ink-2">Compte pour</span>
          <select className="field" value={task.resolutionId ?? ''} onChange={(e) => save({ resolutionId: e.target.value || undefined })}>
            <option value="">Aucun suivi</option>
            {resolutions.map((r) => <option key={r.id} value={r.id}>{r.name} (+1 quand c’est fait)</option>)}
          </select>
        </label>

        <SectionTitle>Temps</SectionTitle>
        <div className="card space-y-4 p-4">
          <DateField label="Deadline obligatoire" value={task.hardDeadline} onChange={(v) => save({ hardDeadline: v })} hint="La renseigner pré-coche Important." />
          <DateField label="Fenêtre : début" value={task.windowStart} onChange={(v) => save({ windowStart: v })} />
          <DateField label="Fenêtre : fin" value={task.windowEnd} onChange={(v) => save({ windowEnd: v })} hint="Urgent se pré-coche à moins de 48 h. Une tâche seulement urgente dont la fenêtre passe est archivée en douceur." />
          <DateField label="Me la remontrer le" value={task.dueAt} onChange={(v) => save({ dueAt: v })} />
        </div>

        <SectionTitle>Récurrence</SectionTitle>
        <div className="card space-y-3 p-4">
          <div className="grid grid-cols-3 gap-1.5 text-[13px]">
            {([['none', 'Aucune'], ['fixed', 'Fixe'], ['afterCompletion', 'Après validation']] as Array<[RecMode, string]>).map(([m, l]) => (
              <Button key={m} className={`!px-1 ${recMode === m ? '!border-accent !text-accent' : ''}`} onClick={() => setRec(m)}>{l}</Button>
            ))}
          </div>
          {task.recurrence && (
            <div className="flex items-center gap-2">
              <span className="text-[15px] text-ink-2">{recMode === 'fixed' ? 'Tous les' : '+'}</span>
              <input type="number" inputMode="numeric" min={1} className="field num w-20" value={task.recurrence.every} onChange={(e) => setRec(recMode, Number(e.target.value) || 1)} />
              <select className="field flex-1" value={task.recurrence.unit} onChange={(e) => setRec(recMode, task.recurrence!.every, e.target.value as 'day')}>
                {unitOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          )}
          {task.recurrence && <p className="text-[12.5px] text-ink-3">{describeRecurrence(task.recurrence)}. {recMode === 'fixed' ? 'Les passages manqués ne s’empilent pas.' : 'Calculé depuis la date réelle de validation.'}</p>}
          {history.length > 0 && (
            <div className="border-t border-line pt-3">
              <div className="kicker mb-1">Historique</div>
              <ul className="num space-y-0.5 text-[13px] text-ink-2">
                {history.slice(0, 8).map((h) => (
                  <li key={h.id}>Fait le {format(new Date(h.completedAt!), 'd MMM HH:mm', { locale: fr })}{h.scheduledAt && <span className="text-ink-3"> · prévu {format(new Date(h.scheduledAt), 'd MMM', { locale: fr })}</span>}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <RelatedNotes type="task" id={id} />

        {task.snoozeCount > 0 && <p className="num px-1 text-[13px] text-ink-3">Reportée {task.snoozeCount} fois{task.lastSnoozedAt && `, la dernière ${format(new Date(task.lastSnoozedAt), 'd MMM', { locale: fr })}`}.</p>}

        <div className="grid grid-cols-2 gap-2 pt-2">
          {task.status === 'active' || task.status === 'drift' ? (
            <>
              <Button variant="primary" onClick={async () => { await a.complete(task); pop() }}>Fait</Button>
              <Button onClick={() => a.setSnoozing(task)}>Reporter</Button>
              {task.status === 'active'
                ? <Button variant="ghost" onClick={async () => toast.show('À la dérive', { undo: await setTaskStatus(id, 'drift') })}>Laisser dériver</Button>
                : <Button variant="ghost" onClick={() => reviveTask(id)}>Réactiver</Button>}
            </>
          ) : (
            <Button onClick={() => reviveTask(id)}>Réactiver</Button>
          )}
          <Button variant="ghost" className="!text-imp" onClick={async () => { const undo = await deleteTask(id); pop(); toast.show('Supprimée', { undo }) }}>Supprimer</Button>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={async (k) => { await a.snooze(k); pop() }} />
    </>
  )
}
