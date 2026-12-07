import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { Recurrence, Task, ThreadSession } from '../../db/types'
import { Header, Button, SectionTitle, LevelPicker } from '../../ui/primitives'
import { openFocus } from '../focus/Focus'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { deleteTask, deleteThreadSession, logThreadSession, resetTaskUrgency, reviveTask, setTaskLevel, setTaskStatus, setTaskTags, updateTask } from '../../domain/actions'
import { nudgeProfile, urgencyFromDates } from '../../domain/rules/matrix'
import { describeRecurrence } from '../../domain/rules/recurrence'
import { TagInput } from '../../ui/TagInput'
import { fromLocalInput, toLocalInput } from '../../lib/format'
import { AttachmentView } from '../../ui/Attachment'
import { SnoozeSheet } from './SnoozeSheet'
import { useTaskActions } from './useTaskActions'
import { Related } from '../../ui/Related'
import { LinksIn } from '../../ui/Links'

type RecMode = 'none' | 'fixed' | 'afterCompletion'

function DateField({ label, value, onChange, hint }: { label: string; value?: string; onChange: (v?: string) => void; hint?: string }) {
  return (
    <label className="block">
      <span className="text-[14px] text-ink-2">{label}</span>
      <div className="mt-1 flex gap-2">
        <input type="datetime-local" className="field num" value={toLocalInput(value)} onChange={(e) => onChange(fromLocalInput(e.target.value))} />
        {value && <Button variant="ghost" onClick={() => onChange(undefined)} aria-label={`Effacer ${label}`}>Effacer</Button>}
      </div>
      {hint && <span className="mt-1 block text-[12.5px] text-ink-3">{hint}</span>}
    </label>
  )
}

function Group({ children }: { children: React.ReactNode }) {
  return <div className="card space-y-4 p-4">{children}</div>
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
  const statusLabel = task.status === 'done' ? (isThread ? 'Fil terminé' : 'Faite') : task.status === 'drift' ? 'À la dérive' : task.status === 'ghost' ? 'Fantôme' : isThread ? 'Fil continu' : 'Tâche'

  return (
    <>
      <Header kicker={statusLabel} title="" onBack={pop} />
      <div className="space-y-4 px-4">
        <textarea
          className="w-full resize-none bg-transparent px-1 text-[26px] leading-tight font-bold tracking-tight outline-none"
          rows={2}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== task.title && save({ title: title.trim() })}
        />

        <div className="segmented" role="radiogroup" aria-label="Type">
          <button type="button" aria-pressed={!isThread} onClick={() => save({ kind: 'task' })}>Tâche</button>
          <button type="button" aria-pressed={isThread} onClick={() => save({ kind: 'thread', recurrence: undefined, nudgeEveryDays: task.nudgeEveryDays ?? 7, lastSessionAt: task.lastSessionAt ?? new Date().toISOString(), urgency: 0, urgencySource: 'rule' })}>Fil continu</button>
        </div>
        {isThread && (
          <div className="px-1 text-[13px] leading-snug text-ink-3">
            <p>Un fil continu n’a ni fin ni date : c’est un sujet que tu fais avancer par petits bouts (trier les photos, apprendre une langue).</p>
            <p className="mt-1"><span className="font-semibold text-ink-2">Une séance = « j’ai avancé dessus aujourd’hui ».</span> Ça remet le compteur à zéro : le fil quitte « Fils à relancer » et ne revient que si tu passes {task.nudgeEveryDays ?? 7} jours sans séance. Si le fil compte pour un suivi, chaque séance y ajoute +1.</p>
          </div>
        )}

        {isThread ? (
          <Group>
            <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); const undo = await logThreadSession(id, sessionNote); setSessionNote(''); toast.show('Séance notée', { undo }) }}>
              <input className="field" placeholder="Note de séance (facultatif)" value={sessionNote} onChange={(e) => setSessionNote(e.target.value)} />
              <Button variant="primary" type="submit" className="shrink-0 whitespace-nowrap">+ Séance</Button>
            </form>
            <label className="flex items-center justify-between gap-3">
              <span className="text-[14px] text-ink-2">Me le rappeler après</span>
              <select className="field !w-auto" value={task.nudgeEveryDays ?? 7} onChange={(e) => save({ nudgeEveryDays: Number(e.target.value) })}>
                {[1, 2, 3, 5, 7, 10, 14, 21, 30].map((d) => <option key={d} value={d}>{d} jour{d > 1 ? 's' : ''} sans séance</option>)}
              </select>
            </label>
            {sessions.length > 0 && (
              <div>
                <div className="kicker mb-1">Séances · {sessions.length}</div>
                <ul className="divide-y divide-line text-[14px] text-ink-2">
                  {sessions.slice(0, 15).map((s) => (
                    <li key={s.id} className="flex items-center gap-2 py-1.5">
                      <span className="num min-w-0 flex-1 truncate">{format(new Date(s.at), 'EEE d MMM HH:mm', { locale: fr })}{s.note && <span className="text-ink-3"> · {s.note}</span>}</span>
                      <button className="tap -my-2 shrink-0 text-[12.5px] text-ink-3" onClick={async () => toast.show('Séance retirée', { undo: await deleteThreadSession(s.id) })}>Retirer</button>
                    </li>
                  ))}
                </ul>
                {sessions.length > 15 && <p className="mt-1 text-[12.5px] text-ink-3">et {sessions.length - 15} plus anciennes</p>}
              </div>
            )}
          </Group>
        ) : (
          <Group>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between text-[14px]"><span className="font-semibold">Importance</span><span className="text-[12.5px] text-ink-3">{task.importanceSource === 'user' ? 'ton choix' : 'pré-remplie'}</span></div>
              <LevelPicker axis="importance" level={task.importance} onChange={(l) => setTaskLevel(id, 'importance', l)} />
            </div>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between text-[14px]">
                <span className="font-semibold">Urgence</span>
                {task.urgencySource === 'user'
                  ? <button className="text-[13px] text-accent" onClick={() => resetTaskUrgency(id)}>Revenir au calcul auto</button>
                  : <span className="text-[12.5px] text-ink-3">calculée depuis l’échéance</span>}
              </div>
              <LevelPicker axis="urgency" level={task.urgency} onChange={(l) => setTaskLevel(id, 'urgency', l)} />
              {task.urgencySource === 'user' && autoUrgency !== task.urgency && <p className="mt-1 text-[12.5px] text-ink-3">Le calcul auto donnerait : niveau {autoUrgency}.</p>}
            </div>
            <p className="text-[13px] text-ink-3"><span className="font-semibold text-ink-2">{profile.label}.</span> L’importance n’est jamais baissée automatiquement. Une deadline obligatoire la fait monter à « Importante ».</p>
          </Group>
        )}

        <textarea className="field min-h-24" placeholder="Détails, lien, contexte…" value={details} onChange={(e) => setDetails(e.target.value)} onBlur={() => details !== (task.details ?? '') && save({ details: details || undefined })} />
        <LinksIn text={task.details} />
        {task.attachmentIds?.map((aid) => <AttachmentView key={aid} id={aid} />)}

        <Group>
          <label className="flex items-center gap-3">
            <span className="w-24 shrink-0 text-[14px] text-ink-2">Projet</span>
            <select className="field" value={task.projectId ?? ''} onChange={(e) => save({ projectId: e.target.value || undefined, stageId: undefined })}>
              <option value="">Aucun</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.emoji ? `${p.emoji} ` : ''}{p.name}</option>)}
            </select>
          </label>
          {stages.length > 0 && (
            <label className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-[14px] text-ink-2">Étape</span>
              <select className="field" value={task.stageId ?? ''} onChange={(e) => save({ stageId: e.target.value || undefined })}>
                <option value="">Aucune</option>
                {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
              </select>
            </label>
          )}
          <div className="flex items-start gap-3">
            <span className="w-24 shrink-0 pt-2.5 text-[14px] text-ink-2">Tags</span>
            <TagInput tags={task.tags} onChange={(t) => setTaskTags(id, t)} onTag={(t) => push({ kind: 'search', q: `#${t}` })} placeholder="#santé #admin" />
          </div>
          <label className="flex items-center gap-3">
            <span className="w-24 shrink-0 text-[14px] text-ink-2">Compte pour</span>
            <select className="field" value={task.resolutionId ?? ''} onChange={(e) => save({ resolutionId: e.target.value || undefined })}>
              <option value="">Aucun suivi</option>
              {resolutions.map((r) => <option key={r.id} value={r.id}>{r.name} (+1 {isThread ? 'par séance' : 'quand c’est fait'})</option>)}
            </select>
          </label>
        </Group>

        {!isThread && (
          <>
            <SectionTitle>Temps</SectionTitle>
            <Group>
              <DateField label="Deadline obligatoire" value={task.hardDeadline} onChange={(v) => save({ hardDeadline: v })} hint="Monte l’importance à « Importante » et calcule l’urgence." />
              <DateField label="Fenêtre : début" value={task.windowStart} onChange={(v) => save({ windowStart: v })} />
              <DateField label="Fenêtre : fin" value={task.windowEnd} onChange={(v) => save({ windowEnd: v })} hint="Une tâche peu importante dont la fenêtre passe est archivée en douceur." />
              <DateField label="Me la remontrer le" value={task.dueAt} onChange={(v) => save({ dueAt: v })} />
              {(task.dueAt || task.hardDeadline) && (
                <div className="space-y-2 border-t border-line pt-3">
                  <label className="flex items-center justify-between gap-3">
                    <span className="text-[14px] text-ink-2">Relancer</span>
                    <select className="field !w-auto" value={task.followUpMin ?? 0} onChange={(e) => save({ followUpMin: Number(e.target.value) || undefined })}>
                      <option value={0}>Non</option>
                      {[5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m} min après</option>)}
                    </select>
                  </label>
                  <label className="flex items-center justify-between gap-3">
                    <span className="text-[14px] text-ink-2">Sonnerie comme un réveil</span>
                    <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={Boolean(task.alarm)} onChange={(e) => save({ alarm: e.target.checked || undefined })} />
                  </label>
                  <p className="text-[12.5px] text-ink-3">Relance : une 2e notification N min après l’échéance. Sonnerie : une alarme Horloge est créée par ton automatisation (guide Synchro, section 3.4). Le Cockpit ne peut pas sonner lui-même.</p>
                </div>
              )}
            </Group>

            <SectionTitle>Récurrence</SectionTitle>
            <Group>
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
              {task.recurrence && <p className="text-[13px] text-ink-3">{describeRecurrence(task.recurrence)}. {recMode === 'fixed' ? 'Les passages manqués ne s’empilent pas.' : 'Calculé depuis la date réelle de validation.'}</p>}
              {!task.recurrence && <p className="text-[13px] text-ink-3">Pour une activité sans fin (trier les photos, avancer un sujet), choisis plutôt « Fil continu » en haut.</p>}
              {history.length > 0 && (
                <div className="border-t border-line pt-3">
                  <div className="kicker mb-1">Historique</div>
                  <ul className="num space-y-0.5 text-[14px] text-ink-2">
                    {history.slice(0, 8).map((h) => (
                      <li key={h.id}>Fait le {format(new Date(h.completedAt!), 'd MMM HH:mm', { locale: fr })}{h.scheduledAt && <span className="text-ink-3"> · prévu {format(new Date(h.scheduledAt), 'd MMM', { locale: fr })}</span>}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Group>
          </>
        )}

        <Related type="task" id={id} />

        {task.snoozeCount > 0 && <p className="num px-1 text-[13px] text-ink-3">Reportée {task.snoozeCount} fois{task.lastSnoozedAt && `, la dernière ${format(new Date(task.lastSnoozedAt), 'd MMM', { locale: fr })}`}. C’est normal.</p>}

        {(task.status === 'active' || task.status === 'drift') && (
          <Button variant="tinted" className="mt-2 w-full py-3" onClick={() => openFocus({ taskId: task.id, title: task.title })}>Focus sur {isThread ? 'ce fil' : 'cette tâche'}</Button>
        )}
        <div className="grid grid-cols-2 gap-2 pt-2">
          {task.status === 'active' || task.status === 'drift' ? (
            <>
              {isThread
                ? <Button variant="primary" onClick={async () => toast.show('Fil terminé', { undo: await setTaskStatus(id, 'done') })}>Terminer le fil</Button>
                : <Button variant="primary" onClick={async () => { await a.complete(task); pop() }}>Fait</Button>}
              <Button onClick={() => a.setSnoozing(task)}>Reporter</Button>
              {task.status === 'active'
                ? <Button variant="ghost" onClick={async () => toast.show('À la dérive', { undo: await setTaskStatus(id, 'drift') })}>Laisser dériver</Button>
                : <Button variant="ghost" onClick={() => reviveTask(id)}>Réactiver</Button>}
            </>
          ) : (
            <Button onClick={() => reviveTask(id)}>Réactiver</Button>
          )}
          <Button variant="ghost" className="!text-[#ff3b30]" onClick={async () => { const undo = await deleteTask(id); pop(); toast.show('Supprimée', { undo }) }}>Supprimer</Button>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={async (k) => { await a.snooze(k); pop() }} />
    </>
  )
}
