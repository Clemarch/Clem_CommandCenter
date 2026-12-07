import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { getCalendars, getTaskCal, setTaskCal, type CalInfo } from '../../domain/calendar'
import { CalendarChips } from '../calendar/EventSheet'

export const CAL_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/CALENDRIER.md'

/** Réglages › Calendrier : où vont les événements capturés. */
export function CalendarSection() {
  const cals = useLiveQuery(getCalendars, [], [] as CalInfo[])
  const meta = useLiveQuery(async () => {
    const [d, s, a] = await db.meta.bulkGet(['calDefault', 'calShared', 'calAsk'])
    return { def: d?.value as string | undefined, shared: s?.value as string | undefined, ask: a?.value === true }
  }, [], { def: undefined as string | undefined, shared: undefined as string | undefined, ask: false })
  const def = meta.def || cals.find((c) => c.isDefault)?.id
  const tasksCal = useLiveQuery(getTaskCal, [cals, meta], null)

  return (
    <>
      <div className="card space-y-3 p-4">
        <div>
          <p className="mb-1.5 text-[14px] text-ink-2">Événements capturés : calendrier par défaut</p>
          <CalendarChips cals={cals} value={def} onChange={(id) => db.meta.put({ key: 'calDefault', value: id })} />
        </div>
        {cals.length > 1 && (
          <div>
            <p className="mb-1.5 text-[14px] text-ink-2">Partagé avec Inoushka</p>
            <CalendarChips cals={cals} value={meta.shared} onChange={(id) => db.meta.put({ key: 'calShared', value: id === meta.shared ? '' : id })} />
            <p className="mt-1.5 text-[12.5px] text-ink-3">Quand on parle d’Inoushka ou de « nous ».</p>
          </div>
        )}
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Me demander avant d’ajouter</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.ask} onChange={(e) => db.meta.put({ key: 'calAsk', value: e.target.checked })} />
        </label>
        {tasksCal && (
          <div className="space-y-2 border-t border-line pt-3">
            <label className="flex items-center justify-between gap-3">
              <span className="text-[14px] font-semibold">Mettre mes tâches à heure fixe dans le Calendrier</span>
              <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={tasksCal.on} onChange={(e) => void setTaskCal({ on: e.target.checked })} />
            </label>
            {tasksCal.on && (
              <>
                <p className="text-[12.5px] text-ink-3">Chaque tâche avec une heure devient un vrai événement, qui s’ouvre comme les autres. Il suit la tâche (reportée, renommée, supprimée) et part si tu la coches avant l’heure.</p>
                <CalendarChips cals={cals} value={tasksCal.calendar?.id} onChange={(id) => void setTaskCal({ calendarId: id })} />
                <div className="flex items-center gap-2">
                  <span className="text-[14px] text-ink-2">Durée</span>
                  {[30, 60, 90].map((m) => (
                    <button key={m} aria-pressed={tasksCal.minutes === m} onClick={() => void setTaskCal({ minutes: m })} className={`tap rounded-lg px-3 py-1.5 text-[13.5px] num ${tasksCal.minutes === m ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-3'}`}>{m === 60 ? '1 h' : m === 90 ? '1 h 30' : '30 min'}</button>
                  ))}
                </div>
                <p className="text-[12.5px] text-ink-3">Les pastilles grises du Calendrier sont tes Rappels (ils gardent les notifications). Pour ne voir que les événements : app Calendrier › Calendriers › décoche « Rappels planifiés ».</p>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}
