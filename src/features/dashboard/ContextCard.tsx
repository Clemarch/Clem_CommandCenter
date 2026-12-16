/**
 * Accueil › À l'horizon (V0.44) : météo des sorties, anniversaires et échéances de vie qui approchent,
 * points d'attention relevés par Jarvis dans « Mon contexte ». Rien à signaler : la carte n'apparaît pas.
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { useToast } from '../../ui/Toast'
import { useNav } from '../../app/nav'
import { createTask, deleteTask, setMeta } from '../../domain/actions'
import { LIFE_KEY, parseLifeDates, daysUntil } from '../../domain/life/context'
import type { WeatherAlert } from '../../domain/life/weather'
import type { WatchPoint } from '../../domain/life/daily'

const dayLabel = (n: number) => (n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : `dans ${n} j`)

export function ContextCard({ now }: { now: Date }) {
  const toast = useToast()
  const { push } = useNav()
  const data = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['weatherAlerts', 'lifeWatch', LIFE_KEY])
    return {
      weather: (rows[0]?.value as { alerts: WeatherAlert[] } | undefined)?.alerts ?? [],
      watch: (rows[1]?.value as { points: WatchPoint[] } | undefined)?.points ?? [],
      life: (rows[2]?.value as string | undefined) ?? '',
    }
  }, [], { weather: [] as WeatherAlert[], watch: [] as WatchPoint[], life: '' })
  const weather = data.weather.filter((a) => new Date(a.start).getTime() > now.getTime() - 3600_000).slice(0, 3)
  const soon = parseLifeDates(data.life, now).filter((d) => daysUntil(d, now) <= Math.min(d.leadDays, 14)).slice(0, 3)
  const watch = data.watch.slice(0, 3)
  if (!weather.length && !soon.length && !watch.length) return null

  const makeTask = async (p: WatchPoint) => {
    const id = await createTask({ title: p.task ?? p.text, ...(p.due ? { dueAt: new Date(`${p.due}T09:00`).toISOString() } : {}), tags: ['vie'], details: p.text })
    await setMeta('lifeWatch', { at: new Date().toISOString(), points: data.watch.filter((x) => x !== p) })
    toast.show('Tâche créée', { undo: () => deleteTask(id).then(() => {}), action: { label: 'Ouvrir', run: () => push({ kind: 'task', id }) } })
  }
  const dismiss = (p: WatchPoint) => void setMeta('lifeWatch', { at: new Date().toISOString(), points: data.watch.filter((x) => x !== p) })

  return (
    <section className="mt-6" aria-label="À l’horizon">
      <div className="mb-2 px-1 kicker !text-[12px] tracking-wider">À L’HORIZON</div>
      <div className="card divide-y divide-line">
        {weather.map((a) => (
          <div key={`${a.eventId}${a.what}`} className="px-4 py-3">
            <div className="text-[14.5px]"><span aria-hidden>{a.icon}</span> {a.what} · <span className="text-ink-2">{a.title}</span></div>
            <div className="text-[12.5px] text-ink-3">{format(new Date(a.start), 'EEEE d MMM, H:mm', { locale: fr })} · {a.tip}</div>
          </div>
        ))}
        {soon.map((d) => (
          <div key={d.key} className="px-4 py-3">
            <div className="text-[14.5px]"><span aria-hidden>{d.kind === 'birthday' ? '🎂' : d.kind === 'feast' ? '🎉' : '📌'}</span> {d.kind === 'birthday' ? `Anniversaire de ${d.label}${d.age ? ` (${d.age} ans)` : ''}` : d.label}</div>
            <div className="text-[12.5px] text-ink-3">{format(d.on, 'EEEE d MMMM', { locale: fr })} · {dayLabel(daysUntil(d, now))}</div>
          </div>
        ))}
        {watch.map((p) => (
          <div key={p.text} className="flex items-start gap-2 px-4 py-3">
            <div className="min-w-0 flex-1 text-[14px]"><span aria-hidden>🧭</span> {p.text}</div>
            <button className="tap shrink-0 rounded-full bg-accent/15 px-3 text-[13px] font-semibold text-accent" onClick={() => void makeTask(p)}>Tâche</button>
            <button aria-label="Ignorer" className="tap shrink-0 px-1 text-[15px] text-ink-3" onClick={() => dismiss(p)}>×</button>
          </div>
        ))}
      </div>
    </section>
  )
}
