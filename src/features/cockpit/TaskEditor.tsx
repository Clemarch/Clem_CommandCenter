import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Recurrence, Task, ThreadSession } from '../../db/types'
import { Header, Button, LevelPicker } from '../../ui/primitives'
import { openFocus } from '../focus/Focus'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { deleteTask, deleteThreadSession, logThreadSession, resetTaskUrgency, reviveTask, setTaskLevel, setTaskStatus, setTaskTags, updateTask } from '../../domain/actions'
import { nudgeProfile, urgencyFromDates } from '../../domain/rules/matrix'
import { describeRecurrence } from '../../domain/rules/recurrence'
import { estimateMinutes, fmtDuration } from '../../domain/rules/plan'
import { TagInput } from '../../ui/TagInput'
import { isPastLimit } from '../../domain/rules/limit'
import { fromLocalInput, relDay, toLocalInput } from '../../lib/format'
import { AttachmentView } from '../../ui/Attachment'
import { SnoozeSheet } from './SnoozeSheet'
import { useTaskActions } from './useTaskActions'
import { Related } from '../../ui/Related'
import { usefulNotes, type NoteHint } from '../../domain/network'
import { LinksIn } from '../../ui/Links'
import { ProjectSelect } from '../../ui/ProjectSelect'
import { TaskSteps } from './TaskSteps'
import { afterNudge, nudgeMessage, waitingLabel } from '../../domain/waiting'

type RecMode = 'none' | 'fixed' | 'afterCompletion'

function DateField({ label, value, onChange, hint }: { label: string; value?: string; onChange: (v?: string) => void; hint?: string }) {
  return (
    <label className="block">
      <div className="flex items-center gap-2">
        <span className="w-[92px] shrink-0 text-[13.5px] leading-tight text-ink-2">{label}</span>
        <input type="datetime-local" className="field num min-w-0 flex-1 !py-2 text-[15px]" value={toLocalInput(value)} onChange={(e) => onChange(fromLocalInput(e.target.value))} />
        {value && <button type="button" className="tap -mr-1 shrink-0 px-1 text-[15px] text-ink-3" onClick={() => onChange(undefined)} aria-label={`Effacer ${label}`}>✕</button>}
      </div>
      {hint && <span className="mt-1 block text-[12px] text-ink-3">{hint}</span>}
    </label>
  )
}

/** Notes utiles pour cette tâche (réseau pondéré, au-dessus du seuil) : rien n'apparaît si aucune ne l'est assez. */
function UsefulNotes({ taskId }: { taskId: string }) {
  const { push } = useNav()
  const notes = useLiveQuery(() => usefulNotes(taskId), [taskId], [] as NoteHint[])
  if (!notes.length) return null
  return (
    <div className="card p-2.5">
      <div className="kicker px-1 pb-1">Notes utiles</div>
      {notes.map((n) => (
        <button key={n.id} className="flex w-full items-baseline gap-2 rounded-lg px-1 py-1.5 text-left active:bg-bg-3" onClick={() => push({ kind: 'note', id: n.id })}>
          <span className="shrink-0">📝</span>
          <span className="min-w-0 flex-1">
            <span className="block wrap-anywhere text-[14.5px] font-semibold">{n.label}</span>
            <span className="block wrap-anywhere text-[12px] text-ink-3">{n.why}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

/**
 * V0.49 : délégation suivie. « Reçu » clôt la tâche ; « Relancer » ouvre la feuille de partage avec un message prêt
 * (SMS, WhatsApp, Mail) puis fait revenir la tâche dans 3 jours ; « Ce n'est plus en attente » la rend ordinaire.
 */
function WaitingCard({ task, onDone }: { task: Task & { waitingOn: NonNullable<Task['waitingOn']> }; onDone: () => void }) {
  const toast = useToast()
  const msg = nudgeMessage(task)
  const nudge = async () => {
    const canShare = typeof navigator.share === 'function'
    try {
      if (canShare) await navigator.share({ text: msg })
      else await navigator.clipboard.writeText(msg)
    } catch (e) { if ((e as Error).name === 'AbortError') return }
    toast.show(canShare ? 'Relance envoyée : je te la rappelle dans 3 jours' : 'Message copié : je te rappelle dans 3 jours', { undo: await updateTask(task.id, afterNudge(task)) })
  }
  return (
    <div className="card p-3" aria-label="En attente">
      <div className="text-[14px] font-semibold">⏳ {waitingLabel(task.waitingOn)}</div>
      <p className="mt-1 text-[12.5px] leading-snug text-ink-3">« {msg} »</p>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <Button variant="primary" className="!py-2" onClick={onDone}>Reçu ✓</Button>
        <Button className="!py-2" onClick={nudge}>Relancer</Button>
      </div>
      <button type="button" className="mt-2 text-[12.5px] text-ink-3 underline" onClick={async () => toast.show('Ce n’est plus une attente', { undo: await updateTask(task.id, { waitingOn: undefined }) })}>Ce n’est plus en attente</button>
    </div>
  )
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240]

function Group({ children }: { children: React.ReactNode }) {
  return <div className="card space-y-2.5 p-3">{children}</div>
}

export function TaskEditor({ id }: { id: string }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const a = useTaskActions()
  const task = useLiveQuery(() => db.tasks.get(id), [id])
  const history = useLiveQuery(async () => {
    const t = await db.tasks.get(id)
    if (!t?.seriesId) return []
    return (await db.tasks.where('seriesId').equals(t.seriesId).filter((x) => x.status === 'done').toArray())
      .sort((x, y) => (y.completedAt ?? '').localeCompare(x.completedAt ?? ''))
  }, [id], [] as Task[])
  const sessions = useLiveQuery(async () => (await db.threadSessions.where('taskId').equals(id).toArray()).sort((x, y) => y.at.localeCompare(x.at)), [id], [] as ThreadSession[])
  const resolutions = useLiveQuery(() => db.resolutions.orderBy('order').filter((r) => !r.autoTrack && !r.deletedAt).toArray(), [], [])
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt && p.status !== 'done').toArray(), [], [])
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState('')
  const [sessionNote, setSessionNote] = useState('')
  const [addingLimit, setAddingLimit] = useState(false)

  useEffect(() => {
    if (task) { setTitle(task.title); setDetails(task.details ?? '') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id])

  if (!task) return <Header title="Tâche introuvable" onBack={pop} />

  const isThread = task.kind === 'thread'
  const stages = projects.find((p) => p.id === task.projectId)?.stages ?? []
  const save = (patch: Partial<Task>) => updateTask(id, patch)
  const recMode: RecMode = task.recurrence?.mode ?? 'none'
  const setRec = (mode: RecMode, every = task.recurrence?.every ?? 1, unit = task.recurrence?.unit ?? 'week') => {
    if (mode === 'none') return save({ recurrence: undefined })
    const rec: Recurrence = mode === 'fixed'
      ? { mode, every: Math.max(1, every), unit: unit as 'day' | 'week' | 'month' }
      : { mode, every: Math.max(1, every), unit: unit === 'month' ? 'week' : unit }
    return save({ recurrence: rec })
  }
  const profile = nudgeProfile(task)
  const unitOptions = recMode === 'fixed' ? [['day', 'jour(s)'], ['week', 'semaine(s)'], ['month', 'mois']] : [['day', 'jour(s)'], ['week', 'semaine(s)']]
  const autoUrgency = urgencyFromDates(task, new Date())
  const revive = async () => toast.show('De nouveau à faire', { undo: await reviveTask(id) })
  const statusLabel = task.status === 'done' ? (isThread ? 'Fil terminé' : 'Faite') : task.status === 'drift' ? 'À la dérive' : task.status === 'ghost' ? 'Fantôme' : isThread ? 'Fil continu' : 'Tâche'

  const live = task.status === 'active' || task.status === 'drift'
  const overLimit = isPastLimit(task, task.dueAt, new Date())
  const hasWindow = Boolean(task.windowStart || task.windowEnd)

  return (
    <>
      <Header kicker={statusLabel} title="" onBack={pop} />
      <div className="-mt-2 space-y-3 px-4">
        <textarea
          className="w-full resize-none bg-transparent px-1 text-[22px] leading-tight font-bold tracking-tight outline-none"
          rows={title.length > 34 ? 2 : 1}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== task.title && save({ title: title.trim() })}
        />

        {live && (
          <div className="grid grid-cols-3 gap-1.5">
            {isThread
              ? <Button variant="primary" className="!py-2" onClick={async () => { const undo = await logThreadSession(id, sessionNote); setSessionNote(''); toast.show('Séance notée', { undo }) }}>+ Séance</Button>
              : <Button variant="primary" className="!py-2" onClick={async () => { await a.complete(task); pop() }}>Fait</Button>}
            <Button className="!py-2" onClick={() => a.setSnoozing(task)}>Reporter</Button>
            <Button variant="tinted" className="!py-2" onClick={() => openFocus({ taskId: task.id, title: task.title })}>Focus</Button>
          </div>
        )}

        {live && task.waitingOn && <WaitingCard task={task as Task & { waitingOn: NonNullable<Task['waitingOn']> }} onDone={async () => { await a.complete(task); pop() }} />}

        <UsefulNotes taskId={id} />


        {isThread ? (
          <Group>
            <p className="text-[12.5px] leading-snug text-ink-3">Un sujet sans fin qu’on fait avancer par petits bouts. Une séance = « j’ai avancé dessus aujourd’hui » : le fil revient après {task.nudgeEveryDays ?? 7} jours sans séance.</p>
            <input className="field" placeholder="Note de la prochaine séance (facultatif)" value={sessionNote} onChange={(e) => setSessionNote(e.target.value)} />
            <label className="flex items-center justify-between gap-3">
              <span className="text-[14px] text-ink-2">Me le rappeler après</span>
              <select className="field !w-auto" value={task.nudgeEveryDays ?? 7} onChange={(e) => save({ nudgeEveryDays: Number(e.target.value) })}>
                {[1, 2, 3, 5, 7, 10, 14, 21, 30].map((d) => <option key={d} value={d}>{d} jour{d > 1 ? 's' : ''} sans séance</option>)}
              </select>
            </label>
            {sessions.length > 0 && (
              <details>
                <summary className="kicker cursor-pointer">Séances · {sessions.length}</summary>
                <ul className="mt-1 divide-y divide-line text-[14px] text-ink-2">
                  {sessions.slice(0, 15).map((s) => (
                    <li key={s.id} className="flex items-center gap-2 py-1.5">
                      <span className="num min-w-0 flex-1 wrap-anywhere">{format(new Date(s.at), 'EEE d MMM HH:mm', { locale: fr })}{s.note && <span className="text-ink-3"> · {s.note}</span>}</span>
                      <button className="tap -my-2 shrink-0 text-[12.5px] text-ink-3" onClick={async () => toast.show('Séance retirée', { undo: await deleteThreadSession(s.id) })}>Retirer</button>
                    </li>
                  ))}
                </ul>
                {sessions.length > 15 && <p className="mt-1 text-[12.5px] text-ink-3">et {sessions.length - 15} plus anciennes</p>}
              </details>
            )}
          </Group>
        ) : (
          <Group>
            <div className="kicker">Priorité</div>
            <div>
              <div className="mb-0.5 px-0.5 text-[12.5px] text-ink-2">Importance</div>
              <LevelPicker axis="importance" level={task.importance} onChange={(l) => setTaskLevel(id, 'importance', l)} />
            </div>
            <div>
              <div className="mb-0.5 px-0.5 text-[12.5px] text-ink-2">Urgence</div>
              <LevelPicker axis="urgency" level={task.urgency} onChange={(l) => setTaskLevel(id, 'urgency', l)} />
            </div>
            <p className="text-[12px] text-ink-3">
              <span className="font-semibold text-ink-2">{profile.label}.</span> Urgence {task.urgencySource === 'user' ? 'choisie' : 'calculée depuis la date limite'}.
              {task.urgencySource === 'user' && <button className="ml-1 text-accent" onClick={() => resetTaskUrgency(id)}>Calcul auto{autoUrgency !== task.urgency ? ` (niveau ${autoUrgency})` : ''}</button>}
            </p>
          </Group>
        )}

        <TaskSteps task={task} />

        <textarea className="field min-h-0" rows={Math.min(6, Math.max(2, details.split('\n').length))} placeholder="Détails, lien, contexte…" value={details} onChange={(e) => setDetails(e.target.value)} onBlur={() => details !== (task.details ?? '') && save({ details: details || undefined })} />
        <LinksIn text={task.details} />
        {task.attachmentIds?.map((aid) => <AttachmentView key={aid} id={aid} />)}

        {!isThread && (
          <Group>
            <div className="kicker">Quand</div>
            <DateField label="Date" value={task.dueAt} onChange={(v) => save({ dueAt: v })} />
            {task.hardDeadline || addingLimit
              ? <DateField label="Date limite" value={task.hardDeadline} onChange={(v) => { save({ hardDeadline: v }); setAddingLimit(false) }} hint={overLimit ? 'La date choisie tombe après la date limite.' : 'Ne bouge pas quand tu reportes.'} />
              : <button type="button" className="tap -my-1 block text-left text-[13.5px] text-accent" onClick={() => setAddingLimit(true)}>+ Ajouter une date limite</button>}
            <label className="flex items-center gap-3 text-[14px] text-ink-2">
              <span className="shrink-0">Durée</span>
              <select className="field flex-1" aria-label="Durée" value={task.durationMin ?? 0} onChange={(e) => save({ durationMin: Number(e.target.value) || undefined })}>
                <option value={0}>Estimée : {fmtDuration(estimateMinutes({ ...task, durationMin: undefined }))}</option>
                {DURATIONS.map((m) => <option key={m} value={m}>{fmtDuration(m)}</option>)}
                {task.durationMin && !DURATIONS.includes(task.durationMin) && <option value={task.durationMin}>{fmtDuration(task.durationMin)}</option>}
              </select>
            </label>
            {(task.dueAt || task.hardDeadline) && (
              <div className="flex items-center gap-3">
                <select className="field flex-1" aria-label="Relancer" value={task.followUpMin ?? 0} onChange={(e) => save({ followUpMin: Number(e.target.value) || undefined })}>
                  <option value={0}>Pas de relance</option>
                  {[5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>Relance {m} min après</option>)}
                </select>
                <label className="flex shrink-0 items-center gap-2 text-[14px] text-ink-2">
                  Sonnerie
                  <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={Boolean(task.alarm)} onChange={(e) => save({ alarm: e.target.checked || undefined })} />
                </label>
              </div>
            )}
            {/* V0.69 : la fenêtre ne se règle plus ici ; une tâche qui en a déjà une (carnet de voyage, ancienne tâche) la montre et peut la perdre */}
            {hasWindow && (
              <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
                <span className="min-w-0 flex-1">Fenêtre : {[task.windowStart && `dès ${relDay(task.windowStart)}`, task.windowEnd && `jusqu’à ${relDay(task.windowEnd)}`].filter(Boolean).join(', ')}</span>
                <button type="button" className="tap -my-2 shrink-0 px-1 text-[15px]" aria-label="Retirer la fenêtre" onClick={async () => toast.show('Fenêtre retirée', { undo: await save({ windowStart: undefined, windowEnd: undefined }) })}>✕</button>
              </div>
            )}
            <details open={Boolean(task.recurrence)}>
              <summary className="cursor-pointer text-[13.5px] text-ink-2">Récurrence{task.recurrence ? ` · ${describeRecurrence(task.recurrence)}` : ' ›'}</summary>
              <div className="mt-2 space-y-3">
                <div className="segmented">
                  {([['none', 'Aucune'], ['fixed', 'Fixe'], ['afterCompletion', 'Après validation']] as Array<[RecMode, string]>).map(([m, l]) => (
                    <button key={m} type="button" aria-pressed={recMode === m} onClick={() => setRec(m)}>{l}</button>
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
                {task.recurrence && <p className="text-[12.5px] text-ink-3">{recMode === 'fixed' ? 'Les passages manqués ne s’empilent pas.' : 'Calculé depuis la date réelle de validation.'}</p>}
                {history.length > 0 && (
                  <ul className="num space-y-0.5 border-t border-line pt-2 text-[13.5px] text-ink-2">
                    {history.slice(0, 8).map((h) => (
                      <li key={h.id}>Fait le {format(new Date(h.completedAt!), 'd MMM HH:mm', { locale: fr })}{h.scheduledAt && <span className="text-ink-3"> · prévu {format(new Date(h.scheduledAt), 'd MMM', { locale: fr })}</span>}</li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          </Group>
        )}

        <Group>
          <div className="kicker">Rangement</div>
          <div className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-[14px] text-ink-2">Type</span>
            <div className="segmented flex-1" role="radiogroup" aria-label="Type">
              <button type="button" aria-pressed={!isThread} onClick={() => save({ kind: 'task' })}>Tâche</button>
              <button type="button" aria-pressed={isThread} onClick={() => save({ kind: 'thread', recurrence: undefined, nudgeEveryDays: task.nudgeEveryDays ?? 7, lastSessionAt: task.lastSessionAt ?? new Date().toISOString(), urgency: 0, urgencySource: 'rule' })}>Fil continu</button>
            </div>
          </div>
          <label className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-[14px] text-ink-2">Projet</span>
            <ProjectSelect className="field !py-2" projects={projects} value={task.projectId} onChange={(pid) => save({ projectId: pid, stageId: undefined })} />
          </label>
          {stages.length > 0 && (
            <label className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-[14px] text-ink-2">Étape</span>
              <select className="field !py-2" value={task.stageId ?? ''} onChange={(e) => save({ stageId: e.target.value || undefined })}>
                <option value="">Aucune</option>
                {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
              </select>
            </label>
          )}
          <div className="flex items-start gap-3">
            <span className="w-20 shrink-0 pt-2.5 text-[14px] text-ink-2">Tags</span>
            <TagInput tags={task.tags} onChange={(t) => setTaskTags(id, t)} onTag={(t) => push({ kind: 'search', q: `#${t}` })} placeholder="#santé #admin" />
          </div>
          <label className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-[14px] text-ink-2">Suivi</span>
            <select className="field !py-2" value={task.resolutionId ?? ''} onChange={(e) => save({ resolutionId: e.target.value || undefined })}>
              <option value="">Aucun</option>
              {resolutions.map((r) => <option key={r.id} value={r.id}>{r.name} (+1 {isThread ? 'par séance' : 'quand c’est fait'})</option>)}
            </select>
          </label>
        </Group>

        <Related type="task" id={id} exclude={['note']} />

        {task.snoozeCount > 0 && <p className="num px-1 text-[12.5px] text-ink-3">Reportée {task.snoozeCount} fois{task.lastSnoozedAt && `, la dernière ${format(new Date(task.lastSnoozedAt), 'd MMM', { locale: fr })}`}. C’est normal.</p>}

        <div className="flex flex-wrap gap-2 pt-1">
          {live ? (
            <>
              {isThread && <Button variant="ghost" onClick={async () => toast.show('Fil terminé', { undo: await setTaskStatus(id, 'done') })}>Terminer le fil</Button>}
              {task.status === 'active'
                ? <Button variant="ghost" onClick={async () => toast.show('À la dérive', { undo: await setTaskStatus(id, 'drift') })}>Laisser dériver</Button>
                : <Button variant="ghost" onClick={revive}>Réactiver</Button>}
            </>
          ) : (
            <Button onClick={revive}>Réactiver</Button>
          )}
          <Button variant="ghost" className="ml-auto !text-[#ff3b30]" onClick={async () => { const undo = await deleteTask(id); pop(); toast.show('Supprimée', { undo }) }}>Supprimer</Button>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={async (k) => { await a.snooze(k); pop() }} />
    </>
  )
}
