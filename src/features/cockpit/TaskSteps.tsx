/**
 * Étapes et dépendances d'une tâche (V0.22) : la tâche découpée montre ses étapes (à cocher, avec l'avancement) ;
 * une étape ou une tâche qui attend une autre le dit. « Découper avec Jarvis » envoie la consigne à Jarvis.
 */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { Task } from '../../db/types'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { completeTask, reviveTask, setDependency } from '../../domain/actions'
import { estimateMinutes, fmtDuration } from '../../domain/rules/plan'
import { runJarvis } from '../../domain/jarvis/run'

export function TaskSteps({ task }: { task: Task }) {
  const { push } = useNav()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [steps, parent, waits, blocks] = await Promise.all([
      db.tasks.filter((t) => t.parentId === task.id && !t.deletedAt).toArray(),
      task.parentId ? db.tasks.get(task.parentId) : Promise.resolve(undefined),
      Promise.all((task.blockedBy ?? []).map((b) => db.tasks.get(b))),
      db.tasks.filter((t) => !t.deletedAt && t.status === 'active' && (t.blockedBy ?? []).includes(task.id)).toArray(),
    ])
    return { steps: steps.sort((a, b) => (a.step ?? 0) - (b.step ?? 0)), parent, waits: waits.filter((x): x is Task => Boolean(x && !x.deletedAt)), blocks }
  }, [task.id, task.parentId, (task.blockedBy ?? []).join()], null)
  if (!data) return null
  const { steps, parent, waits, blocks } = data
  const done = steps.filter((s) => s.status === 'done').length
  const left = steps.filter((s) => s.status !== 'done').reduce((a, s) => a + estimateMinutes(s), 0)
  const breakdown = async () => {
    setBusy(true)
    try {
      const r = await runJarvis('découpe cette tâche en étapes ordonnées et estimées', { focus: [{ type: 'task', id: task.id, label: task.title }], keepIfMissed: false })
      toast.show(r.message, r.undo ? { undo: r.undo } : undefined)
    } finally { setBusy(false) }
  }
  const toggle = async (s: Task) => {
    if (s.status === 'done') { await reviveTask(s.id); return }
    const r = await completeTask(s.id)
    toast.show(r.parentDone ? `Dernière étape : « ${r.parentDone} » est faite` : `${s.title} ✓`, { undo: r.undo })
  }
  const openWaits = waits.filter((w) => w.status !== 'done')

  return (
    <div className="card space-y-2 p-3">
      <div className="flex items-baseline justify-between">
        <span className="kicker">Étapes</span>
        {steps.length > 0 && <span className="num text-[12.5px] text-ink-3">{done}/{steps.length}{left ? ` · reste ${fmtDuration(left)}` : ''}</span>}
      </div>
      {parent && (
        <button className="w-full wrap-anywhere text-left text-[13.5px] text-accent" onClick={() => push({ kind: 'task', id: parent.id })}>↑ Étape {task.step ?? ''} de « {parent.title} »</button>
      )}
      {steps.length > 0 && (
        <>
          <div className="h-1.5 overflow-hidden rounded-full bg-bg-3"><div className="h-full rounded-full bg-accent" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
          <ul className="divide-y divide-line">
            {steps.map((s) => {
              const blocked = (s.blockedBy ?? []).some((b) => steps.find((x) => x.id === b && x.status !== 'done'))
              return (
                <li key={s.id} className="flex items-center gap-2.5 py-1.5">
                  <button aria-label={s.status === 'done' ? 'Décocher' : 'Cocher'} onClick={() => void toggle(s)} className={`h-5 w-5 shrink-0 rounded-full border-2 ${s.status === 'done' ? 'border-accent bg-accent' : 'border-ink-3'}`} />
                  <button className={`min-w-0 flex-1 wrap-anywhere text-left text-[14.5px] ${s.status === 'done' ? 'text-ink-3 line-through' : blocked ? 'text-ink-3' : ''}`} onClick={() => push({ kind: 'task', id: s.id })}>{s.title}</button>
                  <span className="num shrink-0 text-[12px] text-ink-3">{blocked ? '⏳ ' : ''}{fmtDuration(estimateMinutes(s))}</span>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {openWaits.length > 0 && (
        <div className="space-y-1">
          {openWaits.map((w) => (
            <div key={w.id} className="flex items-center gap-2 text-[13.5px]">
              <span className="shrink-0">⏳</span>
              <button className="min-w-0 flex-1 wrap-anywhere text-left" onClick={() => push({ kind: 'task', id: w.id })}>Attend « {w.title} »</button>
              <button className="tap shrink-0 text-[12.5px] text-ink-3" onClick={async () => { const u = await setDependency(task.id, w.id, true); toast.show('Dépendance retirée', { undo: u }) }}>Retirer</button>
            </div>
          ))}
        </div>
      )}
      {blocks.length > 0 && <p className="text-[12.5px] text-ink-3">Débloque {blocks.length > 1 ? `${blocks.length} tâches` : `« ${blocks[0].title} »`} : passe en priorité.</p>}
      {!task.parentId && task.kind === 'task' && task.status === 'active' && (
        <button disabled={busy} onClick={() => void breakdown()} className="w-full rounded-xl bg-accent/10 py-2 text-[14px] font-semibold text-accent disabled:opacity-60">
          {busy ? 'Jarvis découpe…' : steps.length ? 'Ajouter des étapes avec Jarvis' : 'Découper avec Jarvis'}
        </button>
      )}
      {!steps.length && !parent && !openWaits.length && <p className="text-[12px] text-ink-3">Tu peux aussi dire à Jarvis « @tâche attend @autre tâche ».</p>}
    </div>
  )
}
