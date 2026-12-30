import { useState } from 'react'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../../db/types'
import { startFocus } from '../../domain/focus'
import { threadGauges, threadOfDay, type ThreadGauge } from '../../domain/rules/matrix'
import { useToast } from '../../ui/Toast'

const color = (g: ThreadGauge) => (g.until ? 'var(--c-ink-3)' : g.late ? 'var(--c-lv3)' : g.fill >= 0.7 ? 'var(--c-lv2)' : 'var(--c-lv1)')

function detail(g: ThreadGauge): string {
  if (g.until) return `Reporté à ${format(g.until, 'EEEE d MMMM', { locale: fr })}`
  const days = g.days === 0 ? 'Séance aujourd’hui' : `${g.days} jour${g.days > 1 ? 's' : ''} sans séance`
  return `${g.late ? 'En retard · ' : ''}${days} · tous les ${g.every > 1 ? `${g.every} jours` : 'jours'}`
}

/**
 * Les fils continus sur l'accueil : le fil du jour, prêt à avancer, et une jauge par fil.
 * La jauge se remplit jusqu'au jour prévu ; un fil en attente est en retard, en rouge. Toucher une jauge met ce fil en avant.
 */
export function ThreadsCard({ tasks, now, onDone, onOpen, onSnooze }: { tasks: Task[]; now: Date; onDone: (t: Task) => void; onOpen: (t: Task) => void; onSnooze: (t: Task) => void }) {
  const toast = useToast()
  const [picked, setPicked] = useState<string | null>(null)
  const gauges = threadGauges(tasks, now)
  if (!gauges.length) return null
  const late = gauges.filter((g) => g.late).length
  const daily = threadOfDay(gauges, now)
  const shown = gauges.find((g) => g.task.id === picked) ?? daily
  const start = async (t: Task) => {
    await startFocus({ minutes: 10, taskId: t.id, title: t.title })
    toast.show(`10 min : ${t.title}`)
  }
  const btn = 'tap rounded-xl px-1 text-[15px]'
  return (
    <section className="mt-6" aria-label="Fils continus">
      <div className="mb-2 flex items-baseline justify-between px-1">
        <span className="kicker !text-[12px] tracking-wider">{shown && shown === daily ? 'LE FIL DU JOUR' : 'MES FILS'}</span>
        {late > 0 && <span className="num text-[12.5px] font-semibold text-[color:var(--c-lv3)]">{late} en retard</span>}
      </div>
      <div className="card p-4">
        {shown && (
          <div className="mb-3 border-b border-line pb-4">
            <button className="block w-full text-left" onClick={() => onOpen(shown.task)}>
              <span className="block text-[19px] leading-tight font-semibold">{shown.task.title}</span>
              <span className={`num mt-1 block text-[13.5px] ${shown.late ? 'text-[color:var(--c-lv3)]' : 'text-ink-3'}`}>{detail(shown)}</span>
            </button>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <button className={`${btn} bg-accent font-semibold text-accent-ink`} onClick={() => void start(shown.task)}>10 min</button>
              <button className={`${btn} bg-accent/12 font-semibold text-accent`} onClick={() => { setPicked(null); onDone(shown.task) }}>J’ai avancé</button>
              <button className={`${btn} bg-bg-3`} onClick={() => onSnooze(shown.task)}>Reporter</button>
            </div>
          </div>
        )}
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4">
          {gauges.map((g) => (
            <button key={g.task.id} aria-pressed={g === shown} aria-label={`${g.task.title} : ${detail(g)}`} onClick={() => setPicked(g.task.id)} className="flex w-[92px] shrink-0 flex-col items-center gap-1">
              <span className="relative flex h-13 w-13 items-center justify-center rounded-full" style={{ background: `conic-gradient(${color(g)} ${Math.round(g.fill * 100)}%, var(--c-bg-3) 0)` }}>
                <span className="absolute inset-[4px] rounded-full" style={{ background: 'var(--c-bg-0)' }} />
                <span className="num relative text-[14px] font-semibold" style={g.late ? { color: color(g) } : undefined}>{g.days} j</span>
              </span>
              <span className={`block wrap-anywhere w-full text-center text-[12px] leading-tight ${g === shown ? 'font-semibold' : 'text-ink-2'}`}>{g.task.title}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
