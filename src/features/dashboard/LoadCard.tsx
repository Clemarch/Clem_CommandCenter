/** Charge du jour (V0.22) : durée des tâches prévues face au temps libre ; trop plein → « Organiser ma journée » par Jarvis. */
import { useState } from 'react'
import type { Task } from '../../db/types'
import type { CalEvent } from '../../domain/rules/dashboard'
import { weekLoad } from '../../domain/rules/checkups'
import { fmtDuration } from '../../domain/rules/plan'
import { runJarvis } from '../../domain/jarvis/run'
import { useToast } from '../../ui/Toast'

export function DayLoadCard({ tasks, events, now }: { tasks: Task[]; events: CalEvent[]; now: Date }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [d] = weekLoad(tasks, events.filter((e) => !e.id.startsWith('deep:') && !e.title.startsWith('🎯')), now, [8, 20], 1)
  if (!d || !d.tasks) return null
  const over = d.need > d.free
  const ratio = d.free ? Math.min(1, d.need / d.free) : 1
  const run = async (said: string) => {
    setBusy(true)
    try { const r = await runJarvis(said, { keepIfMissed: false }); toast.show(r.message, r.undo ? { undo: r.undo } : undefined) } finally { setBusy(false) }
  }
  return (
    <section className="card mt-5 p-4">
      <div className="flex items-baseline justify-between">
        <span className="kicker !text-[12px]">CHARGE DU JOUR</span>
        <span className={`num text-[13px] ${over ? 'font-semibold text-[#ff3b30]' : 'text-ink-3'}`}>{fmtDuration(d.need)} / {fmtDuration(d.free)} libres</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg-3"><div className={`h-full rounded-full ${over ? 'bg-[#ff3b30]' : ratio > 0.8 ? 'bg-[#ff9500]' : 'bg-accent'}`} style={{ width: `${Math.max(4, ratio * 100)}%` }} /></div>
      <p className="mt-2 text-[13px] text-ink-3">{over ? `Ça ne tient pas : ${fmtDuration(d.need - d.free)} de trop.` : `${d.tasks} tâche${d.tasks > 1 ? 's' : ''} prévue${d.tasks > 1 ? 's' : ''}, ça tient.`}</p>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <button disabled={busy} className="tap rounded-xl bg-accent/10 text-[14px] font-semibold text-accent disabled:opacity-60" onClick={() => void run('organise ma journée')}>Organiser ma journée</button>
        <button disabled={busy} className="tap rounded-xl bg-bg-3 text-[14px] disabled:opacity-60" onClick={() => void run('replanifie')}>Replanifier</button>
      </div>
    </section>
  )
}
